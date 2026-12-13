import { type Board, type BoardPin, getBoard, getPart, type Part } from '@rootwire/catalog'
import type { Failsafe, PartInstance, Project, Rule, Signal, Wire } from '@rootwire/ir'

/**
 * Deterministic electrical design. Given a project whose parts are chosen (sensors, actuators,
 * optional drivers) this produces every wire, picks pins, adds drivers, power supplies,
 * pull-ups, flyback diodes, gate resistors and the full mains protection chain.
 *
 * The AI never picks pins or draws wires: it chooses parts and rules, and this does the rest
 * the same way every time.
 */

export interface AutowireOptions {
  /** keep existing wires instead of rewiring from scratch (default false) */
  keepWires?: boolean
  /** actuator ids that should be driven with PWM (dimmed / speed controlled) */
  pwm?: string[]
}

export interface AutowireResult {
  project: Project
  /** actuator part id → the signal that switches it (driver channel) */
  control: Record<string, Signal>
  /** human-readable notes about what was added */
  notes: string[]
  /** things that could not be wired; the design needs a different part or board */
  problems: string[]
}

const C = {
  red: '#D7263D',
  black: '#14110F',
  blue: '#1A8CFF',
  green: '#1FBF5B',
  yellow: '#FFC21A',
  orange: '#D9822B',
  purple: '#8E5CF7',
  white: '#F2EFE6',
  mainsL: '#8B5A2B',
  mainsN: '#1A8CFF',
  pe: '#1FBF5B',
}

/** Companion parts that autowire owns and regenerates. */
const GENERATED = new Set([
  'resistor-4k7',
  'resistor-10k',
  'resistor-220',
  'diode-1n4007',
  'fuse-holder-inline',
  'rcd-30ma',
  'mains-inlet',
  'meanwell-lrs-50-12',
  'meanwell-lrs-100-24',
])

const PSUS = [
  { id: 'meanwell-lrs-50-12', volts: 12 },
  { id: 'meanwell-lrs-100-24', volts: 24 },
]

const FUSES = [1, 2, 3.15, 4, 5, 6.3, 8, 10, 12.5, 16]

export function autowire(input: Project, opts: AutowireOptions = {}): AutowireResult {
  const p = structuredClone(input)
  const notes: string[] = []
  const problems: string[] = []
  const control: Record<string, Signal> = {}
  const pwmWanted = new Set(opts.pwm ?? [])

  const ctl = p.hardware.controllers[0]
  const board = ctl ? getBoard(ctl.boardId) : undefined
  if (!ctl || !board) {
    problems.push('Add a controller board first.')
    return { project: p, control, notes, problems }
  }
  const M = ctl.id

  // ---- reset ----
  p.hardware.parts = p.hardware.parts.filter((pi) => !GENERATED.has(pi.partId))
  if (!opts.keepWires) p.hardware.wires = []
  const ids = new Set([...p.hardware.controllers.map((c) => c.id), ...p.hardware.parts.map((x) => x.id)])
  const uid = (base: string) => {
    let n = 1
    let id = base
    while (ids.has(id)) id = `${base}${++n}`
    ids.add(id)
    return id
  }
  let wseq = 0
  const wire = (a: string, pa: string, b: string, pb: string, color: string) => {
    const w: Wire = {
      id: `aw${++wseq}`,
      from: { node: a, pin: pa },
      to: { node: b, pin: pb },
      color,
      waypoints: [],
    }
    p.hardware.wires.push(w)
  }
  const addPart = (partId: string, base: string, label: string, extra: Partial<PartInstance> = {}) => {
    const pi: PartInstance = {
      id: uid(base),
      partId,
      label,
      position: { x: 0, y: 0 },
      rotation: 0,
      binding: {},
      params: {},
      ...extra,
    }
    p.hardware.parts.push(pi)
    return pi
  }

  // ---- board rails ----
  const rail = (v: number) =>
    board.pins
      .filter((x) => x.kind === 'power' && x.supplyV === v)
      .sort((a, b) => (b.maxMa ?? 1000) - (a.maxMa ?? 1000))[0]?.name
  const R3 = rail(3.3)
  const R5 = rail(5)
  const GND = board.pins.find((x) => x.kind === 'ground')?.name ?? 'GND'

  // ---- pin allocator ----
  const used = new Set<string>([board.i2c.sda, board.i2c.scl])
  type Need = 'analog' | 'input' | 'output' | 'pwm'
  const usable = (bp: BoardPin) =>
    bp.kind === 'gpio' && !bp.caps.includes('reserved') && !bp.caps.includes('usb') && !used.has(bp.name)
  const fits = (bp: BoardPin, need: Need) => {
    if (need === 'analog') return bp.caps.includes('analog') && !(bp.caps.includes('adc2') && board.wifi)
    if (need === 'input') return true
    if (bp.caps.includes('input-only')) return false
    if (need === 'pwm') return bp.caps.includes('pwm')
    return true
  }
  // cost: keep scarce capabilities free, avoid strapping and serial pins
  const cost = (bp: BoardPin, need: Need) => {
    let c = 0
    if (bp.caps.includes('strapping')) c += 100
    if (bp.caps.includes('uart')) c += 50
    if (bp.caps.includes('i2c-sda') || bp.caps.includes('i2c-scl')) c += 30
    if (bp.caps.includes('spi')) c += 3
    if (need !== 'analog' && bp.caps.includes('analog') && !bp.caps.includes('adc2')) c += 10
    if (need !== 'pwm' && bp.caps.includes('pwm')) c += 1
    if (need === 'input' && bp.caps.includes('input-only')) c -= 5
    if (bp.caps.includes('dac')) c += 2
    return c
  }
  const take = (need: Need, what: string): string | undefined => {
    const cands = board.pins
      .filter((bp) => usable(bp) && fits(bp, need))
      .map((bp, i) => ({ bp, c: cost(bp, need) * 1000 + i }))
      .sort((a, b) => a.c - b.c)
    const pick = cands[0]?.bp
    if (!pick) {
      const anyAnalog = board.pins.some((bp) => bp.caps.includes('analog'))
      problems.push(
        need === 'analog' && !anyAnalog
          ? `${board.name} has no analog inputs, so ${what} cannot be read. Use an I2C sensor instead (soil: adafruit-4026; pH/EC: atlas-ezo-ph / atlas-ezo-ec) or an ESP32/Arduino board.`
          : `${board.name} has no free ${need} pin left for ${what}. Use a bigger board or I2C sensors.`,
      )
      return undefined
    }
    used.add(pick.name)
    return pick.name
  }

  /** choose a rail for a part's VCC pin: 3.3 V when the signal goes into a 3.3 V board, else 5 V */
  const pickRail = (part: Part, minV: number, maxV: number, feedsMcu: boolean) => {
    const ok = (v: number) => v >= minV - 0.05 && v <= maxV + 0.05
    const prefer3 = feedsMcu && board.logicV === 3.3
    const order = prefer3 ? [3.3, 5] : part.category === 'driver' ? [5, 3.3] : [5, 3.3]
    // 5 V boards: the 3.3 V pin is weak (≈50 mA); use it only when the part needs it
    for (const v of order) {
      const name = v === 3.3 ? R3 : R5
      if (name && ok(v)) {
        if (v === 5 && feedsMcu && board.logicV === 3.3 && part.channels.some((c) => c.pin))
          problems.push(
            `${part.model} needs ${minV}–${maxV} V, so its signal would exceed ${board.name}'s 3.3 V logic. Choose a 3.3 V-capable part.`,
          )
        return name
      }
    }
    return undefined
  }

  // ---- addresses on the I2C bus ----
  const addrs = new Map<number, string>()

  // ---- sensors, displays, comms (low-voltage parts with a VCC pin) ----
  const signalParts = p.hardware.parts.filter((pi) => {
    const part = getPart(pi.partId)
    return part && ['sensor', 'display', 'comms'].includes(part.category)
  })
  for (const pi of signalParts) {
    const part = getPart(pi.partId) as Part
    const name = pi.label || part.model
    const vcc = part.pins.find((x) => x.role === 'vcc')
    const feeds = part.channels.some((c) => c.direction === 'out')
    let vccRail: string | undefined
    if (vcc) {
      const minV = vcc.minV ?? part.supply?.minV ?? 3.3
      const maxV = vcc.maxV ?? part.supply?.maxV ?? 5
      vccRail = pickRail(part, minV, maxV, feeds)
      if (vccRail) wire(M, vccRail, pi.id, vcc.name, C.red)
      else problems.push(`${name} needs ${minV}–${maxV} V; ${board.name} has no such rail.`)
    }
    for (const g of part.pins.filter((x) => x.role === 'gnd')) wire(M, GND, pi.id, g.name, C.black)

    const sda = part.pins.find((x) => x.role === 'i2c-sda')
    const scl = part.pins.find((x) => x.role === 'i2c-scl')
    if (sda && scl) {
      if (board.i2c.sda === 'NC') problems.push(`${board.name} has no I2C header for ${name}.`)
      else {
        wire(M, board.i2c.sda, pi.id, sda.name, C.green)
        wire(M, board.i2c.scl, pi.id, scl.name, C.yellow)
        const choices =
          typeof pi.params.i2cAddress === 'number'
            ? [pi.params.i2cAddress, ...part.i2cAddresses]
            : part.i2cAddresses
        const free = choices.find((a) => !addrs.has(a))
        if (free === undefined && choices.length)
          problems.push(
            `${name} and ${addrs.get(choices[0] as number)} share I2C address 0x${choices[0]?.toString(16)}. Use a TCA9548A multiplexer or another sensor.`,
          )
        else if (free !== undefined) {
          addrs.set(free, name)
          if (free !== part.i2cAddresses[0]) {
            pi.params.i2cAddress = free
            notes.push(`${name} set to I2C address 0x${free.toString(16)}.`)
          } else if (pi.params.i2cAddress !== undefined) delete pi.params.i2cAddress
        }
      }
    }

    for (const ch of part.channels) {
      if (!ch.pin || ch.direction !== 'out') continue
      const pin = part.pins.find((x) => x.name === ch.pin)
      if (!pin) continue
      const g = take(ch.kind === 'analog' ? 'analog' : ch.kind === 'onewire' ? 'output' : 'input', name)
      if (!g) continue
      wire(M, g, pi.id, pin.name, ch.kind === 'analog' ? C.yellow : C.blue)
      if (ch.kind === 'onewire' && vccRail) {
        const r = addPart('resistor-4k7', `${pi.id}Pullup`, '4.7k pull-up')
        wire(r.id, '1', pi.id, pin.name, C.white)
        wire(r.id, '2', M, vccRail, C.red)
        notes.push(`4.7 kΩ pull-up added for ${name}.`)
      }
      // two-terminal switches: other leg to ground, MCU internal pull-up does the rest
      if (pin.role === 'passive')
        for (const other of part.pins.filter((x) => x.role === 'passive' && x.name !== pin.name))
          wire(M, GND, pi.id, other.name, C.black)
    }

    // control inputs that have no channel (address select, trigger, RS485 direction)
    for (const pin of part.pins.filter((x) => x.role === 'signal-in')) {
      if (part.channels.some((c) => c.pin === pin.name)) continue
      if (pin.name === 'ADDR') {
        wire(M, GND, pi.id, pin.name, C.black)
        continue
      }
      if (pin.name === 'RE') continue
      const g = take('output', `${name} ${pin.name}`)
      if (!g) continue
      wire(M, g, pi.id, pin.name, C.blue)
      if (pin.name === 'DE' && part.pins.some((x) => x.name === 'RE')) wire(pi.id, 'DE', pi.id, 'RE', C.blue)
    }
    if (part.pins.some((x) => x.role === 'uart-tx'))
      problems.push(`${name}: UART wiring is not automatic yet. Wire TX/RX by hand.`)
  }

  // ---- actuators and their drivers ----
  const actuators = p.hardware.parts.filter((pi) => getPart(pi.partId)?.category === 'actuator')
  const drivers = p.hardware.parts.filter((pi) => getPart(pi.partId)?.category === 'driver')
  const claimed = new Set<string>()
  const driverFor = (act: PartInstance, ok: (d: Part) => boolean) => {
    const explicit = drivers.find((d) => d.params.drives === act.id && !claimed.has(d.id))
    if (explicit) return explicit
    const free = drivers.find((d) => {
      const dp = getPart(d.partId)
      return !claimed.has(d.id) && typeof d.params.drives !== 'string' && dp && ok(dp)
    })
    return free
  }

  // DC loads grouped per supply voltage
  type DcLoad = { act: PartInstance; part: Part; via: 'relay' | 'mosfet' | 'direct'; driver?: PartInstance }
  const dc = new Map<number, DcLoad[]>()
  const needsLvSupply = new Map<number, PartInstance[]>() // drivers that need e.g. 12 V for VCC
  const ac: { act: PartInstance; part: Part; ssr: PartInstance }[] = []

  for (const act of actuators) {
    const part = getPart(act.partId) as Part
    const name = act.label || part.model
    const load = part.load
    if (!load) continue

    // Dimmable mains LED driver: 0-10 V dimming module, mains is wired by the installer
    if (part.pins.some((x) => x.name === 'DIM+')) {
      let mod = driverFor(act, (d) => d.id === 'pwm-to-0-10v')
      if (!mod) {
        mod = addPart('pwm-to-0-10v', `${act.id}Dim`, `${name} dimmer`)
        drivers.push(mod)
        notes.push(`PWM to 0-10 V module added to dim ${name}.`)
      }
      mod.params.drives = act.id
      claimed.add(mod.id)
      wire(mod.id, 'VOUT', act.id, 'DIM+', C.purple)
      wire(mod.id, 'AGND', act.id, 'DIM-', C.black)
      const g = take('pwm', `${name} dimming`)
      if (g) wire(M, g, mod.id, 'PWM', C.purple)
      const list = needsLvSupply.get(12) ?? []
      list.push(mod)
      needsLvSupply.set(12, list)
      control[act.id] = { partId: mod.id, channel: 'pwm' }
      continue
    }

    if (load.ac) {
      let ssr = driverFor(act, (d) => !!d.switching?.ac && !d.switching.dc && d.switching.maxA >= load.amps)
      if (!ssr) {
        ssr = addPart('crydom-d2425', `${act.id}Ssr`, `${name} SSR`)
        drivers.push(ssr)
        notes.push(`Crydom D2425 SSR added for ${name}.`)
      }
      ssr.params.drives = act.id
      claimed.add(ssr.id)
      const g = take('output', `${name} SSR`)
      if (g) wire(M, g, ssr.id, 'IN+', C.blue)
      wire(M, GND, ssr.id, 'IN-', C.black)
      ac.push({ act, part, ssr })
      control[act.id] = { partId: ssr.id, channel: 'switch' }
      continue
    }

    const wantPwm = pwmWanted.has(act.id)
    const existing = driverFor(act, (d) => {
      const s = d.switching
      if (!s?.dc || s.maxV < load.volts || s.maxA < load.amps) return false
      return wantPwm ? d.id === 'irlz44n' : true
    })
    let drv = existing
    let via: DcLoad['via']
    if (drv) via = drv.partId === 'irlz44n' ? 'mosfet' : 'relay'
    else if (wantPwm && load.amps <= 3) {
      drv = addPart('irlz44n', `${act.id}Fet`, `${name} MOSFET`)
      via = 'mosfet'
      notes.push(`IRLZ44N MOSFET added to drive ${name} with PWM.`)
    } else {
      if (wantPwm)
        problems.push(`${name} draws ${load.amps} A: too much for PWM from a 3.3 V MOSFET; using a relay.`)
      drv = addPart('relay-module-1ch-5v', `${act.id}Relay`, `${name} relay`)
      via = 'relay'
      notes.push(`Relay module added for ${name}.`)
    }
    drivers.push(drv)
    drv.params.drives = act.id
    claimed.add(drv.id)
    const list = dc.get(load.volts) ?? []
    list.push({ act, part, via, driver: drv })
    dc.set(load.volts, list)
    if (via === 'relay') {
      if (!R5) problems.push(`${board.name} has no 5 V pin for the relay coil.`)
      else wire(M, R5, drv.id, 'VCC', C.red)
      wire(M, GND, drv.id, 'GND', C.black)
      const g = take('output', `${name} relay`)
      if (g) wire(M, g, drv.id, 'IN', C.blue)
      control[act.id] = { partId: drv.id, channel: 'switch' }
    } else {
      const g = take('pwm', `${name} MOSFET`)
      if (g) wire(M, g, drv.id, 'G', C.purple)
      const r = addPart('resistor-10k', `${drv.id}Pulldown`, 'Gate pull-down')
      wire(r.id, '1', drv.id, 'G', C.white)
      wire(r.id, '2', drv.id, 'S', C.black)
      control[act.id] = { partId: drv.id, channel: 'pwm' }
    }
  }

  // Drivers nobody claimed: still give them power and a pin so they validate
  for (const d of drivers) {
    if (claimed.has(d.id)) continue
    const part = getPart(d.partId) as Part
    problems.push(`${d.label || part.model} does not switch anything. Remove it or bind it to an actuator.`)
  }

  // ---- DC supplies (bin-pack loads at 80 % of each supply's rating) ----
  const volts = new Set([...dc.keys(), ...needsLvSupply.keys()])
  for (const v of volts) {
    const spec = PSUS.find((s) => s.volts === v)
    const loads = dc.get(v) ?? []
    if (!spec) {
      for (const l of loads)
        problems.push(`${l.act.label || l.part.model} runs at ${v} V; no ${v} V supply in the catalog.`)
      continue
    }
    const out = getPart(spec.id)?.output
    const cap = (out?.amps ?? 1) * 0.8
    const bins: { psu: PartInstance; amps: number }[] = []
    const newPsu = () => {
      const psu = addPart(spec.id, bins.length ? `psu${v}v${bins.length + 1}` : `psu${v}v`, `${v} V supply`)
      bins.push({ psu, amps: 0 })
      notes.push(`MEAN WELL ${spec.id.replace('meanwell-', '').toUpperCase()} supply added.`)
      return bins[bins.length - 1] as { psu: PartInstance; amps: number }
    }
    const sorted = [...loads].sort((a, b) => (b.part.load?.amps ?? 0) - (a.part.load?.amps ?? 0))
    for (const l of sorted) {
      const amps = l.part.load?.amps ?? 0
      if (amps > (out?.amps ?? 0)) {
        problems.push(`${l.act.label || l.part.model} draws ${amps} A, more than one ${v} V supply gives.`)
        continue
      }
      const bin = bins.find((b) => b.amps + amps <= cap) ?? newPsu()
      bin.amps += amps
      const S = bin.psu.id
      const plus = l.part.pins.find((x) => x.role === 'load+')?.name ?? '+'
      const minus = l.part.pins.find((x) => x.role === 'load-')?.name ?? '-'
      const d = l.driver as PartInstance
      if (l.via === 'relay') {
        wire(S, 'V+', d.id, 'COM', C.red)
        wire(d.id, 'NO', l.act.id, plus, C.orange)
        wire(l.act.id, minus, S, 'V-', C.black)
      } else {
        wire(S, 'V+', l.act.id, plus, C.red)
        wire(l.act.id, minus, d.id, 'D', C.orange)
        wire(d.id, 'S', S, 'V-', C.black)
        wire(S, 'V-', M, GND, C.black)
      }
      if (l.part.load?.inductive) {
        const di = addPart('diode-1n4007', `${l.act.id}Diode`, `${l.act.label || l.part.model} flyback`)
        wire(di.id, 'K', l.act.id, plus, C.white)
        wire(di.id, 'A', l.act.id, minus, C.white)
      }
    }
    for (const mod of needsLvSupply.get(v) ?? []) {
      const bin = bins[0] ?? newPsu()
      wire(bin.psu.id, 'V+', mod.id, 'VCC', C.red)
      wire(bin.psu.id, 'V-', mod.id, 'GND', C.black)
      wire(bin.psu.id, 'V-', mod.id, 'AGND', C.black)
      wire(bin.psu.id, 'V-', M, GND, C.black)
    }
  }

  // ---- mains chain: inlet → 30 mA RCD → fuse per load → SSR → load ----
  if (ac.length) {
    const inlet = addPart('mains-inlet', 'mains', 'Mains in')
    const rcd = addPart('rcd-30ma', 'rcd', '30 mA RCD')
    wire(inlet.id, 'L', rcd.id, 'L_IN', C.mainsL)
    wire(inlet.id, 'N', rcd.id, 'N_IN', C.mainsN)
    for (const { act, part, ssr } of ac) {
      const amps = part.load?.amps ?? 1
      const rating = FUSES.find((f) => f >= amps * 1.25) ?? 16
      const fuse = addPart('fuse-holder-inline', `${act.id}Fuse`, `${rating} A fuse`, {
        params: { ratingA: rating },
      })
      const L = part.pins.find((x) => x.role === 'ac-l')?.name ?? 'L'
      const N = part.pins.find((x) => x.role === 'ac-n')?.name ?? 'N'
      const PE = part.pins.find((x) => x.role === 'ac-pe')?.name
      wire(rcd.id, 'L_OUT', fuse.id, '1', C.mainsL)
      wire(fuse.id, '2', ssr.id, 'L1', C.mainsL)
      wire(ssr.id, 'T2', act.id, L, C.mainsL)
      wire(act.id, N, rcd.id, 'N_OUT', C.mainsN)
      if (PE) wire(act.id, PE, inlet.id, 'PE', C.pe)
    }
    notes.push('Mains loads wired through a 30 mA RCD and individual fuses. Have an electrician install it.')
  }

  layout(p, M)
  return { project: p, control, notes, problems }
}

/** Simple readable placement: sensors left, drivers middle, loads right, power bottom. */
function layout(p: Project, controllerId: string) {
  const cols: Record<string, number> = {
    sensor: -320,
    display: -320,
    comms: -320,
    camera: -320,
    driver: 260,
    actuator: 520,
    protection: 520,
    power: 260,
    passive: 0,
  }
  const rows = new Map<number, number>()
  const ctl = p.hardware.controllers.find((c) => c.id === controllerId)
  if (ctl) ctl.position = { x: 0, y: 0 }
  for (const pi of p.hardware.parts) {
    const part = getPart(pi.partId)
    if (!part) continue
    if (pi.position.x !== 0 || pi.position.y !== 0) continue
    const x = cols[part.category] ?? 0
    const y = (rows.get(x) ?? -200) + (part.category === 'power' ? 400 : 0)
    pi.position = { x, y }
    rows.set(x, (rows.get(x) ?? -200) + 110)
  }
}

// ---------------------------------------------------------------------------
// Failsafes

export interface AutoSafetyResult {
  project: Project
  added: Failsafe[]
}

const isWaterMover = (part?: Part) =>
  part?.physics.flowLpm !== undefined || part?.physics.flowMlPerS !== undefined

/** Longest normal run a rule can ask for, in seconds (undefined = unbounded, e.g. band/pid). */
function normalRunS(r: Rule): number | undefined {
  if (r.kind === 'interval' || r.kind === 'threshold') return r.runS
  if (r.kind === 'dose') return r.doseS
  return undefined
}

/**
 * Add the failsafes a design must have: max-run on anything that moves water, an
 * over-temperature cut-out (or max-run) on heaters, sensor-fault on every sensor a rule
 * reads, and the hardware watchdog. Never removes or weakens failsafes already present.
 */
export function autoSafety(input: Project, control: Record<string, Signal> = {}): AutoSafetyResult {
  const p = structuredClone(input)
  const added: Failsafe[] = []
  const fs = p.program.failsafes
  const ids = new Set(fs.map((f) => f.id))
  const fid = (base: string) => {
    let n = 1
    let id = `${base}${n}`
    while (ids.has(id)) id = `${base}${++n}`
    ids.add(id)
    return id
  }
  const key = (s: Signal) => `${s.partId}.${s.channel}`
  const partOf = (id: string) => p.hardware.parts.find((x) => x.id === id)
  const catalogOf = (id: string) => getPart(partOf(id)?.partId ?? '')

  // which actuators each driver switches: from autowire's control map, else params.drives
  const loadsOf = (driverId: string): Part[] => {
    const out: Part[] = []
    for (const [act, sig] of Object.entries(control))
      if (sig.partId === driverId) {
        const part = catalogOf(act)
        if (part) out.push(part)
      }
    const drives = partOf(driverId)?.params.drives
    if (!out.length && typeof drives === 'string') {
      const part = catalogOf(drives)
      if (part) out.push(part)
    }
    return out
  }

  const rules = p.program.rules.filter((r) => r.enabled)
  const byActuator = new Map<string, { sig: Signal; rules: Rule[] }>()
  for (const r of rules) {
    const k = key(r.actuator)
    const e = byActuator.get(k) ?? { sig: r.actuator, rules: [] }
    e.rules.push(r)
    byActuator.set(k, e)
  }

  for (const [k, { sig, rules: rs }] of byActuator) {
    const loads = loadsOf(sig.partId)
    const hasMaxRun = fs.some((f) => f.kind === 'max-run' && key(f.actuator) === k)
    if (loads.some(isWaterMover) && !hasMaxRun) {
      const runs = rs.map(normalRunS)
      const dosing = loads.some((l) => l.physics.flowMlPerS !== undefined)
      const longest = runs.every((x) => x !== undefined) ? Math.max(...(runs as number[])) : undefined
      const maxS = Math.round(longest !== undefined ? Math.max(longest * 2, 5) : dosing ? 30 : 900)
      const f: Failsafe = { id: fid('auto_maxrun'), kind: 'max-run', actuator: sig, maxS }
      fs.push(f)
      added.push(f)
    }
    if (loads.some((l) => l.id.includes('heater'))) {
      const cut = fs.some((f) => f.kind === 'interlock' && f.forceOff.some((s) => key(s) === k))
      if (!cut && !hasMaxRun) {
        const temp = rs.find((r) => 'sensor' in r && r.sensor.channel === 'temperature')
        if (temp && 'sensor' in temp) {
          const f: Failsafe = {
            id: fid('auto_overheat'),
            kind: 'interlock',
            when: { signal: temp.sensor, op: '>', value: 35 },
            forceOff: [sig],
          }
          fs.push(f)
          added.push(f)
        } else {
          const f: Failsafe = { id: fid('auto_maxrun'), kind: 'max-run', actuator: sig, maxS: 3600 }
          fs.push(f)
          added.push(f)
        }
      }
    }
  }

  // sensor-fault on every sensor a rule reads
  const sensors = new Map<string, { sig: Signal; actuators: Signal[] }>()
  for (const r of rules) {
    if (!('sensor' in r)) continue
    const k = key(r.sensor)
    const e = sensors.get(k) ?? { sig: r.sensor, actuators: [] }
    if (!e.actuators.some((a) => key(a) === key(r.actuator))) e.actuators.push(r.actuator)
    sensors.set(k, e)
  }
  for (const [k, { sig, actuators }] of sensors) {
    if (fs.some((f) => f.kind === 'sensor-fault' && key(f.sensor) === k)) continue
    const ch = catalogOf(sig.partId)?.channels.find((c) => c.name === sig.channel)
    // on/off switches cannot report a fault value
    if (!ch || ch.kind === 'digital') continue
    const span = ch.max - ch.min
    const f: Failsafe = {
      id: fid('auto_sensor'),
      kind: 'sensor-fault',
      sensor: sig,
      validMin: round(ch.min + span * 0.01),
      validMax: round(ch.max - span * 0.01),
      forceOff: actuators,
    }
    fs.push(f)
    added.push(f)
  }

  if (rules.length)
    for (const c of p.hardware.controllers)
      if (!fs.some((f) => f.kind === 'watchdog' && f.controllerId === c.id)) {
        const f: Failsafe = { id: fid('auto_watchdog'), kind: 'watchdog', controllerId: c.id, timeoutS: 8 }
        fs.push(f)
        added.push(f)
      }

  return { project: p, added }
}

const round = (x: number) => Math.round(x * 1000) / 1000

/** Which board pins remain free after wiring (for UI hints). */
export function freePins(p: Project, board: Board, controllerId: string): string[] {
  const usedPins = new Set<string>()
  for (const w of p.hardware.wires)
    for (const e of [w.from, w.to]) if (e.node === controllerId) usedPins.add(e.pin)
  return board.pins
    .filter((x) => x.kind === 'gpio' && !x.caps.includes('reserved') && !usedPins.has(x.name))
    .map((x) => x.name)
}
