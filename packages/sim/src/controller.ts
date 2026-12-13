import type { Failsafe, Guard, Program, Rule, Signal } from '@rootwire/ir'
import { signalKey } from './signals'

/**
 * The rule engine. This is the reference semantics: firmware runtimes (C++, MicroPython, Python)
 * implement exactly this, and conformance tests compare their actuator timelines to this one.
 *
 * - Time is seconds since local midnight of day 0 (`t`); `secOfDay = t mod 86400`.
 * - Readings are keyed `${partId}.${channel}`; NaN means "no reading".
 * - Each rule proposes a level 0..1 for its actuator; multiple rules on one actuator combine by max.
 * - A rule whose guards are not all true proposes 0. A rule whose sensor is faulted proposes 0.
 * - Failsafes then apply in order: sensor-fault forceOff, interlock forceOff, max-run latch.
 * - Timed runs (threshold, dose) are reported as duty over the step so coarse steps keep volumes right.
 */

export type Readings = Record<string, number>
export type Outputs = Record<string, number>

interface ThresholdState {
  runLeft: number
  cooldownLeft: number
}
interface BandState {
  on: boolean
}
interface DoseState {
  runLeft: number
  waitLeft: number
}
interface PidState {
  integral: number
  last: number | undefined
}

export interface ControllerState {
  rules: Record<string, ThresholdState | BandState | DoseState | PidState>
  /** continuous on-time per actuator (s) */
  onFor: Record<string, number>
  /** max-run latched actuators: stay off until rules stop requesting them */
  latched: Record<string, boolean>
  /** count of failsafe trips by id */
  trips: Record<string, number>
}

export interface TickResult {
  outputs: Outputs
  /** ids of failsafes that are active this tick */
  active: string[]
  /** which rule drove each actuator (for explanations) */
  why: Record<string, string>
}

export const newControllerState = (): ControllerState => ({ rules: {}, onFor: {}, latched: {}, trips: {} })

export const parseHHMM = (s: string) => {
  const [h, m] = s.split(':').map(Number)
  return ((h ?? 0) * 60 + (m ?? 0)) * 60
}

export function inWindow(secOfDay: number, on: string, off: string): boolean {
  const a = parseHHMM(on)
  const b = parseHHMM(off)
  if (a === b) return false
  return a < b ? secOfDay >= a && secOfDay < b : secOfDay >= a || secOfDay < b
}

export function compare(v: number, op: Guard['op'], x: number): boolean {
  if (Number.isNaN(v)) return false
  switch (op) {
    case '<':
      return v < x
    case '<=':
      return v <= x
    case '>':
      return v > x
    case '>=':
      return v >= x
  }
}

function ruleState<T extends ControllerState['rules'][string]>(
  state: ControllerState,
  id: string,
  init: () => T,
): T {
  const cur = state.rules[id]
  if (cur) return cur as T
  const v = init()
  state.rules[id] = v
  return v
}

const read = (r: Readings, s: Signal) => r[signalKey(s)] ?? Number.NaN

function faultedSensors(program: Program, r: Readings): Set<string> {
  const out = new Set<string>()
  for (const f of program.failsafes) {
    if (f.kind !== 'sensor-fault') continue
    const v = read(r, f.sensor)
    if (Number.isNaN(v) || v < f.validMin || v > f.validMax) out.add(signalKey(f.sensor))
  }
  return out
}

function ruleSensor(rule: Rule): Signal | undefined {
  return 'sensor' in rule ? rule.sensor : undefined
}

/** Advance the controller by `dt` seconds ending at time `t`. Mutates `state`. */
export function tick(
  program: Program,
  state: ControllerState,
  r: Readings,
  t: number,
  dt: number,
): TickResult {
  const secOfDay = ((t % 86400) + 86400) % 86400
  const outputs: Outputs = {}
  const why: Record<string, string> = {}
  const active: string[] = []
  const faulted = faultedSensors(program, r)

  const propose = (s: Signal, level: number, ruleId: string) => {
    const k = signalKey(s)
    const lv = Math.max(0, Math.min(1, level))
    if (!(k in outputs)) outputs[k] = 0
    if (lv > (outputs[k] ?? 0)) {
      outputs[k] = lv
      why[k] = ruleId
    }
  }

  for (const rule of program.rules) {
    // make sure every actuator appears in the outputs, even if off
    if (!(signalKey(rule.actuator) in outputs)) outputs[signalKey(rule.actuator)] = 0
    if (!rule.enabled) continue
    const guardsOk = rule.guards.every((g) => compare(read(r, g.signal), g.op, g.value))
    const sensor = ruleSensor(rule)
    const sensorBad = sensor ? faulted.has(signalKey(sensor)) || Number.isNaN(read(r, sensor)) : false

    switch (rule.kind) {
      case 'schedule': {
        const on = rule.windows.some((w) => inWindow(secOfDay, w.on, w.off))
        if (on && guardsOk) propose(rule.actuator, rule.level, rule.id)
        break
      }
      case 'interval': {
        const period = rule.everyMin * 60
        const phase = secOfDay % period
        // duty over the step: overlap of [t-dt, t) with the on-part of each period
        let onS = 0
        const start = secOfDay - dt
        for (let p = Math.floor(start / period) * period; p < secOfDay; p += period) {
          const a = Math.max(p, start)
          const b = Math.min(p + Math.min(rule.runS, period), secOfDay)
          if (b > a) onS += b - a
        }
        const level = dt > 0 ? onS / dt : phase < rule.runS ? 1 : 0
        if (guardsOk && level > 0) propose(rule.actuator, level, rule.id)
        break
      }
      case 'threshold': {
        const st = ruleState<ThresholdState>(state, rule.id, () => ({ runLeft: 0, cooldownLeft: 0 }))
        let onS = 0
        let left = dt
        // run → cooldown → idle, all within this step
        if (st.runLeft > 0) {
          const run = Math.min(st.runLeft, left)
          st.runLeft -= run
          onS += run
          left -= run
          if (st.runLeft <= 0) st.cooldownLeft = rule.cooldownMin * 60
        }
        if (st.cooldownLeft > 0 && left > 0) {
          const c = Math.min(st.cooldownLeft, left)
          st.cooldownLeft -= c
          left -= c
        }
        if (st.runLeft <= 0 && st.cooldownLeft <= 0 && left > 0 && guardsOk && !sensorBad) {
          if (compare(read(r, rule.sensor), rule.op, rule.value)) {
            const run = Math.min(rule.runS, left)
            st.runLeft = rule.runS - run
            onS += run
            if (st.runLeft <= 0) st.cooldownLeft = Math.max(0, rule.cooldownMin * 60 - (left - run))
          }
        }
        if (!guardsOk || sensorBad) {
          // abort a run when conditions become unsafe
          if (st.runLeft > 0) st.cooldownLeft = rule.cooldownMin * 60
          st.runLeft = 0
          onS = 0
        }
        if (onS > 0) propose(rule.actuator, dt > 0 ? onS / dt : 1, rule.id)
        break
      }
      case 'band': {
        const st = ruleState<BandState>(state, rule.id, () => ({ on: false }))
        if (sensorBad || !guardsOk) {
          st.on = false
          break
        }
        const v = read(r, rule.sensor)
        if (rule.mode === 'raise') {
          if (v < rule.low) st.on = true
          else if (v >= rule.high) st.on = false
        } else {
          if (v > rule.high) st.on = true
          else if (v <= rule.low) st.on = false
        }
        if (st.on) propose(rule.actuator, 1, rule.id)
        break
      }
      case 'dose': {
        const st = ruleState<DoseState>(state, rule.id, () => ({ runLeft: 0, waitLeft: 0 }))
        let onS = 0
        let left = dt
        if (st.runLeft > 0) {
          const run = Math.min(st.runLeft, left)
          st.runLeft -= run
          onS += run
          left -= run
          if (st.runLeft <= 0) st.waitLeft = rule.mixMin * 60
        }
        if (st.waitLeft > 0 && left > 0) {
          const w = Math.min(st.waitLeft, left)
          st.waitLeft -= w
          left -= w
        }
        if (st.runLeft <= 0 && st.waitLeft <= 0 && left > 0 && guardsOk && !sensorBad) {
          const v = read(r, rule.sensor)
          const need =
            rule.direction === 'raise' ? v < rule.target - rule.tolerance : v > rule.target + rule.tolerance
          if (need) {
            const run = Math.min(rule.doseS, left)
            st.runLeft = rule.doseS - run
            onS += run
            if (st.runLeft <= 0) st.waitLeft = Math.max(0, rule.mixMin * 60 - (left - run))
          }
        }
        if (!guardsOk || sensorBad) {
          st.runLeft = 0
          onS = 0
        }
        if (onS > 0) propose(rule.actuator, dt > 0 ? onS / dt : 1, rule.id)
        break
      }
      case 'pid': {
        const st = ruleState<PidState>(state, rule.id, () => ({ integral: 0, last: undefined }))
        if (sensorBad || !guardsOk) {
          st.integral = 0
          st.last = undefined
          break
        }
        const v = read(r, rule.sensor)
        const err = rule.reverse ? v - rule.setpoint : rule.setpoint - v
        const deriv = st.last === undefined || dt <= 0 ? 0 : -((rule.reverse ? -1 : 1) * (v - st.last)) / dt
        const unclamped = rule.kp * err + rule.ki * (st.integral + err * dt) + rule.kd * deriv
        // anti-windup: only integrate while the output is not saturated in the error's direction
        if ((unclamped < 1 || err < 0) && (unclamped > 0 || err > 0)) st.integral += err * dt
        st.last = v
        const out = rule.kp * err + rule.ki * st.integral + rule.kd * deriv
        propose(rule.actuator, out, rule.id)
        break
      }
    }
  }

  applyFailsafes(program.failsafes, state, r, faulted, outputs, why, active, dt)
  return { outputs, active, why }
}

function applyFailsafes(
  failsafes: Failsafe[],
  state: ControllerState,
  r: Readings,
  faulted: Set<string>,
  outputs: Outputs,
  why: Record<string, string>,
  active: string[],
  dt: number,
) {
  const force = (s: Signal, id: string) => {
    const k = signalKey(s)
    if ((outputs[k] ?? 0) > 0) why[k] = id
    outputs[k] = 0
  }
  for (const f of failsafes) {
    if (f.kind === 'sensor-fault' && faulted.has(signalKey(f.sensor))) {
      active.push(f.id)
      for (const s of f.forceOff) force(s, f.id)
    }
    if (f.kind === 'interlock' && compare(read(r, f.when.signal), f.when.op, f.when.value)) {
      active.push(f.id)
      for (const s of f.forceOff) force(s, f.id)
    }
  }
  for (const f of failsafes) {
    if (f.kind !== 'max-run') continue
    const k = signalKey(f.actuator)
    const lv = outputs[k] ?? 0
    if (lv <= 0) {
      state.onFor[k] = 0
      state.latched[k] = false
      continue
    }
    if (state.latched[k]) {
      outputs[k] = 0
      why[k] = f.id
      active.push(f.id)
      continue
    }
    const before = state.onFor[k] ?? 0
    // continuous on-time: a full-duty step adds dt, a partial-duty step means it switched off inside it
    const after = lv >= 0.999 ? before + dt : lv * dt
    if (after > f.maxS) {
      const allowed = Math.max(0, f.maxS - (lv >= 0.999 ? before : 0))
      outputs[k] = dt > 0 ? Math.min(lv, allowed / dt) : 0
      state.latched[k] = true
      state.trips[f.id] = (state.trips[f.id] ?? 0) + 1
      why[k] = f.id
      active.push(f.id)
      state.onFor[k] = 0
    } else state.onFor[k] = lv >= 0.999 ? after : 0
  }
}
