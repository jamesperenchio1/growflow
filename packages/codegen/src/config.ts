import type { Comparator, Project, Signal } from '@rootwire/ir'
import {
  buildNetlist,
  mcuPinFor,
  parseHHMM,
  pinKey,
  type ResolvedSignal,
  resolveSignals,
  signalKey,
  supplyVoltsAt,
} from '@rootwire/sim'

/**
 * A program compiled to flat, index-based tables. Every firmware runtime (C++, MicroPython, Python)
 * executes this exact shape with the same semantics as @rootwire/sim's controller.
 */
export interface CompiledSignal {
  idx: number
  key: string
  partId: string
  channel: string
  dir: 'in' | 'out'
  kind: string
  unit: string
  min: number
  max: number
  catalogId: string
  /** MCU pin for single-pin channels */
  pin?: string
  gpio?: number
  sda?: string
  scl?: string
  address?: number
  activeLow: boolean
  params: Record<string, string | number | boolean>
}

export type CompiledGuard = [sig: number, op: number, value: number]

export type CompiledRule =
  | {
      k: 'schedule'
      id: string
      en: boolean
      g: CompiledGuard[]
      act: number
      win: [number, number][]
      level: number
    }
  | { k: 'interval'; id: string; en: boolean; g: CompiledGuard[]; act: number; period: number; runS: number }
  | {
      k: 'threshold'
      id: string
      en: boolean
      g: CompiledGuard[]
      act: number
      sensor: number
      op: number
      value: number
      runS: number
      coolS: number
    }
  | {
      k: 'band'
      id: string
      en: boolean
      g: CompiledGuard[]
      act: number
      sensor: number
      low: number
      high: number
      raise: boolean
    }
  | {
      k: 'dose'
      id: string
      en: boolean
      g: CompiledGuard[]
      act: number
      sensor: number
      target: number
      tol: number
      raise: boolean
      doseS: number
      mixS: number
    }
  | {
      k: 'pid'
      id: string
      en: boolean
      g: CompiledGuard[]
      act: number
      sensor: number
      sp: number
      kp: number
      ki: number
      kd: number
      reverse: boolean
    }

export type CompiledFailsafe =
  | { k: 'sensor-fault'; id: string; sensor: number; min: number; max: number; off: number[] }
  | { k: 'interlock'; id: string; sig: number; op: number; value: number; off: number[] }
  | { k: 'max-run'; id: string; act: number; maxS: number }
  | { k: 'watchdog'; id: string; timeoutS: number }

/** A part wired to this controller, with every part pin that lands on an MCU pin. */
export interface CompiledPart {
  partId: string
  catalogId: string
  label: string
  address?: number
  /** part pin name → MCU pin name / gpio number */
  pins: Record<string, { name: string; gpio?: number }>
  params: Record<string, string | number | boolean>
  /** channel name → signal index */
  signals: Record<string, number>
  /** supply voltage at the part's VCC pin, if known */
  supplyV?: number
}

export interface CompiledProgram {
  controllerId: string
  boardId: string
  parts: CompiledPart[]
  signals: CompiledSignal[]
  rules: CompiledRule[]
  failsafes: CompiledFailsafe[]
}

export const OPS: Record<Comparator, number> = { '<': 0, '<=': 1, '>': 2, '>=': 3 }
export const KINDS = { schedule: 0, interval: 1, threshold: 2, band: 3, dose: 4, pid: 5 } as const
export const FS_KINDS = { 'sensor-fault': 0, interlock: 1, 'max-run': 2, watchdog: 3 } as const

/** Compile the part of a project's program that runs on one controller. */
export function compileProgram(p: Project, controllerId?: string): CompiledProgram {
  const nl = buildNetlist(p)
  const resolved = resolveSignals(p, nl)
  const cid = controllerId ?? p.hardware.controllers[0]?.id ?? 'mcu'
  const board = nl.nodes.get(cid)?.board

  const signals: CompiledSignal[] = []
  const index = new Map<string, number>()
  const add = (r: ResolvedSignal) => {
    const existing = index.get(r.key)
    if (existing !== undefined) return existing
    const inst = p.hardware.parts.find((x) => x.id === r.partId)
    const bp = board?.pins.find((x) => x.name === r.mcuPin)
    const s: CompiledSignal = {
      idx: signals.length,
      key: r.key,
      partId: r.partId,
      channel: r.channel.name,
      dir: r.channel.direction,
      kind: r.channel.kind,
      unit: r.channel.unit,
      min: r.channel.min,
      max: r.channel.max,
      catalogId: r.part.id,
      pin: r.mcuPin,
      gpio: bp?.gpio,
      sda: r.sda,
      scl: r.scl,
      address: r.address,
      activeLow: r.activeLow,
      params: inst?.params ?? {},
    }
    signals.push(s)
    index.set(r.key, s.idx)
    return s.idx
  }
  // every signal wired to this controller, sensors first (stable order for codegen)
  const mine = [...resolved.values()].filter((r) => r.controllerId === cid)
  for (const r of mine.filter((x) => x.channel.direction === 'out')) add(r)
  for (const r of mine.filter((x) => x.channel.direction === 'in')) add(r)

  const sig = (s: Signal) => {
    const r = resolved.get(signalKey(s))
    if (!r) throw new Error(`unknown signal ${signalKey(s)}`)
    return add(r)
  }
  const guards = (gs: { signal: Signal; op: Comparator; value: number }[]): CompiledGuard[] =>
    gs.map((g) => [sig(g.signal), OPS[g.op], g.value])

  const onThis = (s: Signal) => resolved.get(signalKey(s))?.controllerId === cid
  const rules: CompiledRule[] = []
  for (const r of p.program.rules) {
    if (!onThis(r.actuator)) continue
    const base = { id: r.id, en: r.enabled, g: guards(r.guards), act: sig(r.actuator) }
    switch (r.kind) {
      case 'schedule':
        rules.push({
          ...base,
          k: 'schedule',
          win: r.windows.map((w) => [parseHHMM(w.on), parseHHMM(w.off)]),
          level: r.level,
        })
        break
      case 'interval':
        rules.push({ ...base, k: 'interval', period: r.everyMin * 60, runS: r.runS })
        break
      case 'threshold':
        rules.push({
          ...base,
          k: 'threshold',
          sensor: sig(r.sensor),
          op: OPS[r.op],
          value: r.value,
          runS: r.runS,
          coolS: r.cooldownMin * 60,
        })
        break
      case 'band':
        rules.push({
          ...base,
          k: 'band',
          sensor: sig(r.sensor),
          low: r.low,
          high: r.high,
          raise: r.mode === 'raise',
        })
        break
      case 'dose':
        rules.push({
          ...base,
          k: 'dose',
          sensor: sig(r.sensor),
          target: r.target,
          tol: r.tolerance,
          raise: r.direction === 'raise',
          doseS: r.doseS,
          mixS: r.mixMin * 60,
        })
        break
      case 'pid':
        rules.push({
          ...base,
          k: 'pid',
          sensor: sig(r.sensor),
          sp: r.setpoint,
          kp: r.kp,
          ki: r.ki,
          kd: r.kd,
          reverse: r.reverse,
        })
        break
    }
  }
  const failsafes: CompiledFailsafe[] = []
  for (const f of p.program.failsafes) {
    if (f.kind === 'sensor-fault')
      failsafes.push({
        k: f.kind,
        id: f.id,
        sensor: sig(f.sensor),
        min: f.validMin,
        max: f.validMax,
        off: f.forceOff.filter(onThis).map(sig),
      })
    else if (f.kind === 'interlock')
      failsafes.push({
        k: f.kind,
        id: f.id,
        sig: sig(f.when.signal),
        op: OPS[f.when.op],
        value: f.when.value,
        off: f.forceOff.filter(onThis).map(sig),
      })
    else if (f.kind === 'max-run') {
      if (onThis(f.actuator)) failsafes.push({ k: f.kind, id: f.id, act: sig(f.actuator), maxS: f.maxS })
    } else if (f.controllerId === cid) failsafes.push({ k: f.kind, id: f.id, timeoutS: f.timeoutS })
  }
  const parts: CompiledPart[] = []
  for (const inst of p.hardware.parts) {
    const node = nl.nodes.get(inst.id)
    const part = node?.part
    if (!part) continue
    const pins: CompiledPart['pins'] = {}
    for (const pp of part.pins) {
      const m = mcuPinFor(nl, pinKey(inst.id, pp.name))
      if (m && m.controllerId === cid)
        pins[pp.name] = { name: m.pin, gpio: board?.pins.find((x) => x.name === m.pin)?.gpio }
    }
    const sigs: Record<string, number> = {}
    for (const s of signals) if (s.partId === inst.id) sigs[s.channel] = s.idx
    if (!Object.keys(pins).length && !Object.keys(sigs).length) continue
    const vcc = part.pins.find((x) => x.role === 'vcc')
    parts.push({
      partId: inst.id,
      catalogId: part.id,
      label: inst.label || part.name,
      address: typeof inst.params.i2cAddress === 'number' ? inst.params.i2cAddress : part.i2cAddresses[0],
      pins,
      params: inst.params,
      signals: sigs,
      supplyV: vcc ? supplyVoltsAt(nl, pinKey(inst.id, vcc.name)) : undefined,
    })
  }
  return { controllerId: cid, boardId: board?.id ?? '', parts, signals, rules, failsafes }
}
