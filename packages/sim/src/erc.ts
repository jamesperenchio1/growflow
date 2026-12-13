import type { Project } from '@rootwire/ir'
import {
  buildNetlist,
  classifyNet,
  type Netlist,
  type PinKey,
  peers,
  pinDef,
  pinKey,
  splitKey,
} from './netlist'
import { loadsOf, mcuPinFor, supplyVoltsAt } from './signals'

export type Severity = 'error' | 'warning' | 'info'

export interface Issue {
  severity: Severity
  code: string
  message: string
  /** node ids and pin keys involved, for highlighting */
  refs: string[]
  fix?: string
  /** blocks export for safety reasons */
  safety?: boolean
}

const REQUIRED_ROLES = new Set([
  'vcc',
  'gnd',
  'signal-in',
  'i2c-sda',
  'i2c-scl',
  'onewire',
  'load+',
  'load-',
  'gate',
  'drain',
  'source',
  'supply+',
  'supply-',
])

/** Electrical rule check: wiring correctness, voltage domains, drivers, power budget and mains safety. */
export function runErc(p: Project, nl: Netlist = buildNetlist(p)): Issue[] {
  const issues: Issue[] = []
  const add = (i: Issue) => issues.push(i)

  for (const d of nl.dangling)
    add({
      severity: 'error',
      code: 'bad-wire',
      message: `Wire ${d.wireId} (${d.end}): ${d.reason}.`,
      refs: [d.wireId],
    })

  for (const n of nl.nodes.values()) {
    if (!n.board && !n.part)
      add({
        severity: 'error',
        code: 'unknown-catalog',
        message: `"${n.label}" uses unknown catalog id "${n.catalogId}".`,
        refs: [n.id],
      })
  }

  const controllers = p.hardware.controllers
  if (controllers.length === 0 && p.hardware.parts.length > 0)
    add({
      severity: 'error',
      code: 'no-controller',
      message: 'Add a controller board to run the parts.',
      refs: [],
    })

  // ---- Net-level: shorts, mains mixing ----
  for (const net of nl.nets) {
    const cls = classifyNet(nl, net)
    const supplies = cls.filter((c) => c.kind === 'supply') as {
      kind: 'supply'
      volts: number
      source: PinKey
    }[]
    const hasGround = cls.some((c) => c.kind === 'ground')
    const volts = new Set(supplies.map((s) => s.volts))
    if (supplies.length && hasGround)
      add({
        severity: 'error',
        code: 'short',
        message: `Short circuit: ${supplies[0]?.source} (${supplies[0]?.volts} V) is wired straight to ground.`,
        refs: net.pins,
        fix: 'Remove the wire joining the supply and ground.',
        safety: true,
      })
    if (volts.size > 1)
      add({
        severity: 'error',
        code: 'supply-conflict',
        message: `Different supplies tied together (${[...volts].join(' V and ')} V).`,
        refs: net.pins,
        fix: 'Each supply rail must be on its own net.',
        safety: true,
      })
    const mainsPins = net.pins.filter((k) => pinDef(nl, k)?.partPin?.mains)
    if (mainsPins.length && mainsPins.length < net.pins.length)
      add({
        severity: 'error',
        code: 'mains-lv-mix',
        message: 'Mains-voltage terminal is connected to low-voltage wiring.',
        refs: net.pins,
        fix: 'Mains (L/N/PE) may only connect to mains-rated terminals: SSR load side, fuses, RCDs, mains loads.',
        safety: true,
      })
  }

  // ---- Per part ----
  const busAddrs = new Map<string, Map<number, string>>()
  const railLoad = new Map<PinKey, { maxMa: number; ma: number; label: string }>()

  for (const pi of p.hardware.parts) {
    const node = nl.nodes.get(pi.id)
    const part = node?.part
    if (!part) continue
    const k = (pin: string) => pinKey(pi.id, pin)

    // Unconnected required pins
    for (const pin of part.pins) {
      if (pin.external || !REQUIRED_ROLES.has(pin.role)) continue
      if (part.category === 'power' && (pin.role === 'supply+' || pin.role === 'supply-')) {
        if (!nl.wired.has(k(pin.name)))
          add({
            severity: 'info',
            code: 'unused-supply',
            message: `${node.label}: output ${pin.name} is not used.`,
            refs: [k(pin.name)],
          })
        continue
      }
      if (!nl.wired.has(k(pin.name)))
        add({
          severity: part.category === 'sensor' || part.category === 'driver' ? 'error' : 'warning',
          code: 'unconnected',
          message: `${node.label}: pin ${pin.name} (${pin.role}) is not connected.`,
          refs: [k(pin.name)],
        })
    }

    // Supply voltage range
    for (const pin of part.pins.filter((x) => x.role === 'vcc')) {
      const v = supplyVoltsAt(nl, k(pin.name))
      if (v === undefined) {
        if (nl.wired.has(k(pin.name)))
          add({
            severity: 'error',
            code: 'unpowered',
            message: `${node.label}: ${pin.name} is not connected to a supply.`,
            refs: [k(pin.name)],
          })
        continue
      }
      const min = pin.minV ?? part.supply?.minV
      const max = pin.maxV ?? part.supply?.maxV
      if (max !== undefined && v > max + 0.05)
        add({
          severity: 'error',
          code: 'overvoltage',
          message: `${node.label}: ${v} V on ${pin.name} exceeds its ${max} V maximum. It will be damaged.`,
          refs: [k(pin.name)],
          fix: `Power it from a ${max >= 3.3 ? '3.3 V' : 'lower'} rail.`,
        })
      if (min !== undefined && v < min - 0.05)
        add({
          severity: 'warning',
          code: 'undervoltage',
          message: `${node.label}: ${v} V on ${pin.name} is below its ${min} V minimum and may not work reliably.`,
          refs: [k(pin.name)],
        })
      // budget the board rail it hangs off
      for (const pk of peers(nl, k(pin.name))) {
        const d = pinDef(nl, pk)
        if (d?.boardPin?.kind === 'power' && d.boardPin.maxMa) {
          const r = railLoad.get(pk) ?? {
            maxMa: d.boardPin.maxMa,
            ma: 0,
            label: `${d.node.label} ${d.boardPin.name}`,
          }
          r.ma += part.supply?.typMa ?? 10
          railLoad.set(pk, r)
        }
      }
    }

    // Ground
    for (const pin of part.pins.filter((x) => x.role === 'gnd')) {
      if (!nl.wired.has(k(pin.name))) continue
      const grounded = peers(nl, k(pin.name)).some((pk) => {
        const d = pinDef(nl, pk)
        return d?.boardPin?.kind === 'ground' || d?.partPin?.role === 'supply-'
      })
      if (!grounded)
        add({
          severity: 'error',
          code: 'no-ground',
          message: `${node.label}: ${pin.name} is not connected to ground.`,
          refs: [k(pin.name)],
        })
    }

    // Signals into the MCU: capability + logic level
    for (const ch of part.channels) {
      if (!ch.pin) continue
      const m = mcuPinFor(nl, k(ch.pin))
      if (!m) {
        if (nl.wired.has(k(ch.pin)) && ch.kind !== 'i2c')
          add({
            severity: 'warning',
            code: 'no-mcu-pin',
            message: `${node.label}: ${ch.pin} is not wired to a controller pin.`,
            refs: [k(ch.pin)],
          })
        continue
      }
      const board = nl.nodes.get(m.controllerId)?.board
      const bp = board?.pins.find((x) => x.name === m.pin)
      if (!board || !bp) continue
      const ref = [k(ch.pin), pinKey(m.controllerId, m.pin)]
      if (bp.kind !== 'gpio') {
        add({
          severity: 'error',
          code: 'not-gpio',
          message: `${node.label}: ${ch.pin} is wired to ${m.pin}, which is not a GPIO.`,
          refs: ref,
          safety: bp.kind === 'power',
        })
        continue
      }
      if (bp.caps.includes('reserved'))
        add({
          severity: 'error',
          code: 'reserved-pin',
          message: `${m.pin} on ${board.name} is reserved (flash/PSRAM/boot). Use another pin.`,
          refs: ref,
        })
      if (ch.direction === 'out' && ch.kind === 'analog') {
        if (!bp.caps.includes('analog'))
          add({
            severity: 'error',
            code: 'needs-analog',
            message: `${node.label} is analog, but ${m.pin} cannot read analog.`,
            refs: ref,
            fix: suggestPin(board, 'analog'),
          })
        else if (bp.caps.includes('adc2') && board.wifi)
          add({
            severity: 'error',
            code: 'adc2-wifi',
            message: `${m.pin} is an ADC2 pin: it cannot read analog while Wi-Fi is on.`,
            refs: ref,
            fix: suggestPin(board, 'analog', ['adc2']),
          })
      }
      if (ch.direction === 'in') {
        if (bp.caps.includes('input-only'))
          add({
            severity: 'error',
            code: 'input-only',
            message: `${m.pin} is input-only and cannot drive ${node.label}.`,
            refs: ref,
            fix: suggestPin(board, 'digital', ['input-only']),
          })
        if (ch.kind === 'pwm' && !bp.caps.includes('pwm'))
          add({
            severity: 'error',
            code: 'needs-pwm',
            message: `${node.label} needs PWM but ${m.pin} has none.`,
            refs: ref,
            fix: suggestPin(board, 'pwm'),
          })
        const minCtl = part.switching?.minControlV
        if (minCtl !== undefined && board.logicV < minCtl - 0.05)
          add({
            severity: 'error',
            code: 'drive-level',
            message: `${node.label} needs ${minCtl} V to switch; ${board.name} outputs ${board.logicV} V.`,
            refs: ref,
          })
      }
      if (bp.caps.includes('strapping'))
        add({
          severity: 'warning',
          code: 'strapping',
          message: `${m.pin} is a boot strapping pin; ${node.label} may stop the board from booting.`,
          refs: ref,
        })
      // output voltage of a sensor = its supply voltage
      if (ch.direction === 'out' && (ch.kind === 'analog' || ch.kind === 'digital')) {
        const vccPin = part.pins.find((x) => x.role === 'vcc')
        const sv = vccPin ? supplyVoltsAt(nl, k(vccPin.name)) : undefined
        if (sv !== undefined && sv > board.logicV + 0.3)
          add({
            severity: 'error',
            code: 'logic-level',
            message: `${node.label} is powered at ${sv} V, so its ${ch.pin} signal can reach ${sv} V. ${m.pin} on ${board.name} tolerates only ${board.logicV} V.`,
            refs: ref,
            fix: `Power ${node.label} from 3.3 V or add a voltage divider / level shifter.`,
          })
      }
    }

    // I2C wiring + address clashes
    const sda = part.pins.find((x) => x.role === 'i2c-sda')
    const scl = part.pins.find((x) => x.role === 'i2c-scl')
    if (sda && scl) {
      const a = mcuPinFor(nl, k(sda.name))
      const b = mcuPinFor(nl, k(scl.name))
      if (a && b) {
        const board = nl.nodes.get(a.controllerId)?.board
        if (board) {
          const flexible = /ESP32|RP2350/.test(board.mcu)
          const pa = board.pins.find((x) => x.name === a.pin)
          const pb = board.pins.find((x) => x.name === b.pin)
          const okA = flexible
            ? pa?.kind === 'gpio' && !pa.caps.includes('input-only')
            : pa?.caps.includes('i2c-sda')
          const okB = flexible
            ? pb?.kind === 'gpio' && !pb.caps.includes('input-only')
            : pb?.caps.includes('i2c-scl')
          if (!okA || !okB)
            add({
              severity: 'error',
              code: 'i2c-pins',
              message: `${node.label}: I2C must use ${board.i2c.sda}/${board.i2c.scl} on ${board.name} (got ${a.pin}/${b.pin}).`,
              refs: [k(sda.name), k(scl.name)],
            })
          if (
            !flexible &&
            board.mcu.startsWith('RP2350') === false &&
            (pa?.caps.includes('i2c-scl') || pb?.caps.includes('i2c-sda'))
          )
            add({
              severity: 'error',
              code: 'i2c-swapped',
              message: `${node.label}: SDA and SCL look swapped.`,
              refs: [k(sda.name), k(scl.name)],
            })
          const bus = `${a.controllerId}:${a.pin}`
          const addr = typeof pi.params.i2cAddress === 'number' ? pi.params.i2cAddress : part.i2cAddresses[0]
          if (addr !== undefined) {
            const m = busAddrs.get(bus) ?? new Map<number, string>()
            const clash = m.get(addr)
            if (clash)
              add({
                severity: 'error',
                code: 'i2c-address',
                message: `I2C address 0x${addr.toString(16)} is used by both ${clash} and ${node.label}.`,
                refs: [pi.id],
                fix:
                  part.i2cAddresses.length > 1
                    ? `Set ${node.label} to 0x${part.i2cAddresses[1]?.toString(16)}.`
                    : 'Move one device to a second I2C bus or use a multiplexer (TCA9548A).',
              })
            m.set(addr, node.label)
            busAddrs.set(bus, m)
          }
        }
      }
    }

    // Pull-ups that the part needs (1-Wire etc.)
    for (const need of part.needs.filter((n) => n.kind === 'pullup' && n.pin)) {
      const pin = need.pin as string
      if (!nl.wired.has(k(pin))) continue
      if (part.pins.find((x) => x.name === pin)?.role === 'passive') continue // MCU internal pull-up is fine
      if (part.id === 'yf-s201') continue // covered by codegen INPUT_PULLUP on 3.3 V boards
      const hasPullup = peers(nl, k(pin)).some((pk) => {
        const { node: n, pin: rp } = splitKey(pk)
        const info = nl.nodes.get(n)
        if (info?.part?.category !== 'passive' || !info.part.physics.ohms) return false
        const other = info.part.pins.find((x) => x.name !== rp)
        return other ? supplyVoltsAt(nl, pinKey(n, other.name)) !== undefined : false
      })
      if (!hasPullup)
        add({
          severity: 'error',
          code: 'missing-pullup',
          message: `${node.label}: needs ${need.note}.`,
          refs: [k(pin)],
          fix: `Add a resistor: ${need.note}.`,
        })
    }

    // Drivers: what they switch
    if (part.category === 'driver' && part.switching) {
      const loads = loadsOf(nl, pi.id)
      for (const lid of loads) {
        const ln = nl.nodes.get(lid)
        const lp = ln?.part
        if (!ln || !lp?.load) continue
        const sw = part.switching
        const refs = [pi.id, lid]
        if (lp.load.ac && !sw.ac)
          add({
            severity: 'error',
            code: 'driver-ac',
            message: `${node.label} cannot switch AC, but ${ln.label} is an AC load.`,
            refs,
            safety: true,
          })
        if (!lp.load.ac && !sw.dc)
          add({
            severity: 'error',
            code: 'driver-dc',
            message: `${node.label} is AC-only and cannot switch DC ${ln.label}.`,
            refs,
          })
        if (lp.load.volts > sw.maxV)
          add({
            severity: 'error',
            code: 'driver-voltage',
            message: `${ln.label} runs at ${lp.load.volts} V, above the ${sw.maxV} V that ${node.label} can safely switch.`,
            refs,
            safety: true,
            fix: lp.load.ac
              ? 'Use an enclosed, certified SSR (e.g. Crydom D2425) with fuse and RCD.'
              : undefined,
          })
        if (lp.load.amps > sw.maxA)
          add({
            severity: 'error',
            code: 'driver-current',
            message: `${ln.label} draws ${lp.load.amps} A; ${node.label} is rated ${sw.maxA} A.`,
            refs,
            safety: true,
          })
        if (part.id === 'irlz44n' && lp.load.amps > 3)
          add({
            severity: 'warning',
            code: 'mosfet-3v3',
            message: `${node.label} at 3.3 V gate drive is marginal above 3 A (${ln.label} draws ${lp.load.amps} A).`,
            refs,
          })
        if (lp.load.inductive) {
          const plus = lp.pins.find((x) => x.role === 'load+')
          const minus = lp.pins.find((x) => x.role === 'load-')
          const diode =
            plus &&
            minus &&
            peers(nl, pinKey(lid, plus.name)).some((pk) => {
              const { node: n, pin: dp } = splitKey(pk)
              const dn = nl.nodes.get(n)
              if (dn?.part?.id !== 'diode-1n4007' || dp !== 'K') return false
              return peers(nl, pinKey(n, 'A')).includes(pinKey(lid, minus.name))
            })
          if (!diode)
            add({
              severity: part.id === 'irlz44n' ? 'error' : 'warning',
              code: 'flyback',
              message: `${ln.label} is inductive: add a flyback diode (1N4007, cathode to +) across it.`,
              refs,
              fix: 'Place a 1N4007 across the load terminals.',
            })
        }
        if (part.id === 'relay-module-1ch-5v' && lp.load.ac)
          add({
            severity: 'error',
            code: 'hobby-relay-mains',
            message: `Hobby relay modules are not safe for mains loads (${ln.label}).`,
            refs,
            safety: true,
            fix: 'Use a Crydom D2425 SSR in an earthed enclosure with fuse and 30 mA RCD.',
          })
      }
      if (part.id === 'irlz44n') {
        const hasPulldown = peers(nl, pinKey(pi.id, 'G')).some((pk) => {
          const { node: n } = splitKey(pk)
          const info = nl.nodes.get(n)
          if (!info?.part?.physics.ohms) return false
          return info.part.pins.some((x) => peers(nl, pinKey(n, x.name)).includes(pinKey(pi.id, 'S')))
        })
        if (!hasPulldown)
          add({
            severity: 'warning',
            code: 'gate-pulldown',
            message: `${node.label}: add a 10 kΩ gate-to-source resistor so the load stays off during boot.`,
            refs: [pi.id],
          })
      }
    }

    // Loads wired straight to a GPIO
    if (part.category === 'actuator' && part.load) {
      for (const pin of part.pins.filter((x) => x.role === 'load+')) {
        const m = mcuPinFor(nl, k(pin.name))
        if (m) {
          const bp = nl.nodes.get(m.controllerId)?.board?.pins.find((x) => x.name === m.pin)
          if (bp?.kind === 'gpio')
            add({
              severity: 'error',
              code: 'gpio-overcurrent',
              message: `${node.label} is wired straight to ${m.pin}. A GPIO cannot power a ${part.load.amps} A load.`,
              refs: [k(pin.name)],
              fix: 'Drive it through a relay module or logic-level MOSFET.',
              safety: true,
            })
        }
      }
      // load voltage vs its supply
      if (!part.load.ac) {
        const plus = part.pins.find((x) => x.role === 'load+')
        const minus = part.pins.find((x) => x.role === 'load-')
        let v: number | undefined
        if (plus) v = supplyVoltsAt(nl, k(plus.name))
        if (v === undefined && plus) {
          // through a relay: COM side carries the supply
          for (const pk of peers(nl, k(plus.name))) {
            const { node: n } = splitKey(pk)
            const info = nl.nodes.get(n)
            if (info?.part?.id === 'relay-module-1ch-5v') v = supplyVoltsAt(nl, pinKey(n, 'COM'))
          }
        }
        if (v === undefined && minus && plus) {
          const mv = supplyVoltsAt(nl, k(plus.name))
          v = mv
        }
        if (v !== undefined && Math.abs(v - part.load.volts) > part.load.volts * 0.15)
          add({
            severity: v > part.load.volts ? 'error' : 'warning',
            code: 'load-voltage',
            message: `${node.label} is rated ${part.load.volts} V but is fed ${v} V.`,
            refs: [pi.id],
            safety: v > part.load.volts,
          })
      }
      if (part.load.ac) {
        const pe = part.pins.find((x) => x.role === 'ac-pe')
        if (
          pe &&
          !peers(nl, k(pe.name)).some(
            (pk) => splitKey(pk).node !== pi.id && pinDef(nl, pk)?.partPin?.role === 'ac-pe',
          )
        )
          add({
            severity: 'error',
            code: 'no-earth',
            message: `${node.label} must be earthed (PE).`,
            refs: [k(pe.name)],
            safety: true,
          })
      }
    }
  }

  // Indoor zones with plants need a light source
  for (const st of p.site.structures)
    for (const z of st.zones) {
      if (z.environment !== 'indoor' || !z.beds.some((b) => b.slots.some((s) => s.plant))) continue
      const lit = p.hardware.parts.some((pi) => {
        const part = nl.nodes.get(pi.id)?.part
        const zid = pi.binding.zoneId ?? z.beds.find((b) => b.id === pi.binding.bedId)?.id
        return !!part?.physics.ppfUmolPerS && (zid === z.id || z.beds.some((b) => b.id === pi.binding.bedId))
      })
      if (!lit)
        add({
          severity: 'warning',
          code: 'no-light',
          message: `${z.name} is indoors with plants but has no grow light bound to it.`,
          refs: [z.id],
          fix: 'Add a grow light (e.g. Mean Well HLG driver + LED board) and bind it to this zone.',
        })
    }

  // Board rail budgets
  for (const r of railLoad.values())
    if (r.ma > r.maxMa)
      add({
        severity: 'warning',
        code: 'rail-budget',
        message: `${r.label} supplies about ${Math.round(r.ma)} mA but is rated ${r.maxMa} mA.`,
        refs: [],
        fix: 'Power heavy modules (relays, sensors with heaters) from a separate 5 V supply with a shared ground.',
      })

  // PSU budgets
  for (const pi of p.hardware.parts) {
    const part = nl.nodes.get(pi.id)?.part
    if (!part?.output) continue
    const plus = part.pins.find((x) => x.role === 'supply+')
    if (!plus) continue
    let amps = 0
    const counted = new Set<string>()
    for (const pk of peers(nl, pinKey(pi.id, plus.name))) {
      const { node: n } = splitKey(pk)
      const info = nl.nodes.get(n)
      if (!info?.part) continue
      if (info.part.load && !counted.has(n)) {
        counted.add(n)
        amps += info.part.load.amps
      }
      if (info.part.category === 'driver')
        for (const l of loadsOf(nl, n)) {
          const lp = nl.nodes.get(l)?.part
          if (lp?.load && !lp.load.ac && !counted.has(l)) {
            counted.add(l)
            amps += lp.load.amps
          }
        }
    }
    if (amps > part.output.amps)
      add({
        severity: 'error',
        code: 'psu-overload',
        message: `${pi.label || part.name} can deliver ${part.output.amps} A but its loads draw up to ${amps.toFixed(1)} A.`,
        refs: [pi.id],
        fix: 'Use a bigger supply or stagger loads with interlocks.',
        safety: true,
      })
    else if (amps > part.output.amps * 0.8)
      add({
        severity: 'warning',
        code: 'psu-headroom',
        message: `${pi.label || part.name} runs above 80 % of its rating (${amps.toFixed(1)} A of ${part.output.amps} A).`,
        refs: [pi.id],
      })
  }

  // Mains protection: every mains load must sit behind a fuse and an RCD.
  const hasMainsLoad = p.hardware.parts.some(
    (pi) =>
      nl.nodes.get(pi.id)?.part?.load?.ac &&
      nl.nodes.get(pi.id)?.part?.category === 'actuator' &&
      pi.partId !== 'meanwell-hlg-240h-c-b',
  )
  if (hasMainsLoad) {
    const ids = p.hardware.parts.map((x) => x.partId)
    if (!ids.includes('fuse-holder-inline'))
      add({
        severity: 'error',
        code: 'mains-fuse',
        message: 'Mains loads need a fuse in the line conductor.',
        refs: [],
        safety: true,
        fix: 'Add an inline fuse holder sized to the load.',
      })
    if (!ids.includes('rcd-30ma'))
      add({
        severity: 'error',
        code: 'mains-rcd',
        message: 'Mains loads need 30 mA RCD/GFCI protection.',
        refs: [],
        safety: true,
        fix: 'Add a 30 mA RCD or GFCI.',
      })
    add({
      severity: 'info',
      code: 'electrician',
      message: 'This design includes mains wiring. Have a licensed electrician install and test it.',
      refs: [],
    })
  }

  return issues
}

function suggestPin(
  board: NonNullable<ReturnType<typeof pinDef>>['node']['board'],
  cap: string,
  avoid: string[] = [],
): string | undefined {
  if (!board) return undefined
  const ok = board.pins.find(
    (x) =>
      x.kind === 'gpio' &&
      x.caps.includes(cap as never) &&
      !x.caps.includes('reserved') &&
      !x.caps.includes('strapping') &&
      !avoid.some((a) => x.caps.includes(a as never)),
  )
  return ok ? `Try ${ok.name}.` : undefined
}
