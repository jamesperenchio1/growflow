import type { Channel, Part } from '@rootwire/catalog'
import type { Project, Signal } from '@rootwire/ir'
import { type Netlist, type PinKey, peers, pinDef, pinKey, splitKey } from './netlist'

export const signalKey = (s: Signal) => `${s.partId}.${s.channel}`

export interface ResolvedSignal {
  key: string
  partId: string
  channel: Channel
  part: Part
  controllerId?: string
  /** MCU pin for analog/digital/pwm/onewire channels */
  mcuPin?: string
  /** I2C bus pins on the MCU */
  sda?: string
  scl?: string
  address?: number
  /** for actuator channels: the loads this driver switches */
  loads: string[]
  activeLow: boolean
}

/** The controller pin wired to a part pin, if any. */
export function mcuPinFor(nl: Netlist, k: PinKey): { controllerId: string; pin: string } | undefined {
  for (const pk of peers(nl, k)) {
    const { node, pin } = splitKey(pk)
    if (nl.nodes.get(node)?.kind === 'controller') return { controllerId: node, pin }
  }
  return undefined
}

/** Follow driver outputs to the actuator loads they switch (through fuses and other pass-through parts). */
export function loadsOf(nl: Netlist, driverId: string): string[] {
  const node = nl.nodes.get(driverId)
  const part = node?.part
  if (!part) return []
  const outPins = part.pins
    .filter((p) => ['contact-no', 'contact-com', 'ac-out-l', 'drain', 'signal-out'].includes(p.role))
    .map((p) => pinKey(driverId, p.name))
  const found = new Set<string>()
  const seen = new Set<PinKey>()
  const queue = [...outPins]
  let hops = 0
  while (queue.length && hops < 200) {
    hops++
    const k = queue.shift() as PinKey
    if (seen.has(k)) continue
    seen.add(k)
    for (const pk of peers(nl, k)) {
      const { node: n } = splitKey(pk)
      if (n === driverId) continue
      const info = nl.nodes.get(n)
      if (!info?.part) continue
      if (info.part.category === 'actuator') found.add(n)
      // pass through fuses (two-terminal protection) to reach the load
      if (info.part.category === 'protection' && info.part.pins.length === 2)
        for (const other of info.part.pins) queue.push(pinKey(n, other.name))
    }
  }
  return [...found]
}

export function resolveSignals(p: Project, nl: Netlist): Map<string, ResolvedSignal> {
  const out = new Map<string, ResolvedSignal>()
  for (const pi of p.hardware.parts) {
    const node = nl.nodes.get(pi.id)
    const part = node?.part
    if (!part) continue
    for (const ch of part.channels) {
      const key = `${pi.id}.${ch.name}`
      const r: ResolvedSignal = {
        key,
        partId: pi.id,
        channel: ch,
        part,
        loads: ch.direction === 'in' ? loadsOf(nl, pi.id) : [],
        activeLow: part.switching?.activeLow ?? false,
      }
      if (ch.kind === 'i2c') {
        const sda = part.pins.find((x) => x.role === 'i2c-sda')
        const scl = part.pins.find((x) => x.role === 'i2c-scl')
        const a = sda && mcuPinFor(nl, pinKey(pi.id, sda.name))
        const b = scl && mcuPinFor(nl, pinKey(pi.id, scl.name))
        if (a) {
          r.controllerId = a.controllerId
          r.sda = a.pin
        }
        if (b) r.scl = b.pin
        const override = pi.params.i2cAddress
        r.address = typeof override === 'number' ? override : part.i2cAddresses[0]
      } else if (ch.pin) {
        const m = mcuPinFor(nl, pinKey(pi.id, ch.pin))
        if (m) {
          r.controllerId = m.controllerId
          r.mcuPin = m.pin
        }
      }
      out.set(key, r)
    }
  }
  return out
}

/** Supply voltage seen by a part's VCC-type pin, from the net sources. */
export function supplyVoltsAt(nl: Netlist, k: PinKey): number | undefined {
  for (const pk of peers(nl, k)) {
    const d = pinDef(nl, pk)
    if (d?.boardPin?.kind === 'power' && d.boardPin.supplyV !== undefined) return d.boardPin.supplyV
    if (d?.partPin?.role === 'supply+' && d.node.part?.output) return d.node.part.output.volts
  }
  return undefined
}
