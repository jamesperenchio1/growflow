import { getPart } from '@rootwire/catalog'
import type { Project, Signal } from '@rootwire/ir'
import type { Issue } from './erc'
import type { ResolvedSignal } from './signals'
import { signalKey } from './signals'

/** Checks the program against the hardware: every signal exists, directions match, failsafes are present. */
export function checkProgram(p: Project, signals: Map<string, ResolvedSignal>): Issue[] {
  const issues: Issue[] = []
  const add = (i: Issue) => issues.push(i)
  const { rules, failsafes, recipes } = p.program

  const need = (s: Signal, dir: 'in' | 'out', where: string) => {
    const r = signals.get(signalKey(s))
    if (!r) {
      add({
        severity: 'error',
        code: 'unknown-signal',
        message: `${where}: "${signalKey(s)}" does not exist in the hardware.`,
        refs: [s.partId],
      })
      return undefined
    }
    if (r.channel.direction !== dir)
      add({
        severity: 'error',
        code: 'signal-direction',
        message: `${where}: ${signalKey(s)} is ${r.channel.direction === 'out' ? 'a sensor reading' : 'an output'}, not ${dir === 'out' ? 'a sensor' : 'an actuator'}.`,
        refs: [s.partId],
      })
    else if (!r.controllerId)
      add({
        severity: 'error',
        code: 'signal-unwired',
        message: `${where}: ${signalKey(s)} is not wired to a controller.`,
        refs: [s.partId],
      })
    return r
  }

  const ids = new Set<string>()
  for (const rule of rules) {
    if (ids.has(rule.id))
      add({ severity: 'error', code: 'dup-id', message: `Duplicate rule id ${rule.id}.`, refs: [rule.id] })
    ids.add(rule.id)
    const where = `Rule "${rule.name}"`
    need(rule.actuator, 'in', where)
    if ('sensor' in rule) {
      const s = need(rule.sensor, 'out', where)
      const ch = s?.channel
      const vals: number[] =
        rule.kind === 'threshold'
          ? [rule.value]
          : rule.kind === 'band'
            ? [rule.low, rule.high]
            : rule.kind === 'dose'
              ? [rule.target]
              : [rule.setpoint]
      if (ch && vals.some((v) => v < ch.min || v > ch.max))
        add({
          severity: 'warning',
          code: 'value-range',
          message: `${where}: value outside what ${s.part.model} can measure (${ch.min}–${ch.max} ${ch.unit}).`,
          refs: [rule.id],
        })
    }
    for (const g of rule.guards) need(g.signal, 'out', `${where} guard`)
    if (rule.kind === 'band' && rule.low >= rule.high)
      add({
        severity: 'error',
        code: 'band-order',
        message: `${where}: low must be below high.`,
        refs: [rule.id],
      })
    if (rule.kind === 'interval' && rule.runS > rule.everyMin * 60)
      add({
        severity: 'warning',
        code: 'interval-overlap',
        message: `${where}: runs longer than its period, so it never turns off.`,
        refs: [rule.id],
      })
    if (rule.kind === 'schedule') {
      const r = signals.get(signalKey(rule.actuator))
      if (r && rule.level < 1 && r.channel.kind !== 'pwm')
        add({
          severity: 'warning',
          code: 'not-dimmable',
          message: `${where}: ${r.part.model} is on/off only; level ${rule.level} acts as fully on.`,
          refs: [rule.id],
        })
    }
  }

  for (const f of failsafes) {
    if (f.kind === 'max-run') need(f.actuator, 'in', 'Max-run failsafe')
    if (f.kind === 'interlock') {
      need(f.when.signal, 'out', 'Interlock')
      for (const s of f.forceOff) need(s, 'in', 'Interlock')
    }
    if (f.kind === 'sensor-fault') {
      need(f.sensor, 'out', 'Sensor-fault failsafe')
      for (const s of f.forceOff) need(s, 'in', 'Sensor-fault failsafe')
    }
    if (f.kind === 'watchdog' && !p.hardware.controllers.some((c) => c.id === f.controllerId))
      add({
        severity: 'error',
        code: 'watchdog-controller',
        message: `Watchdog refers to unknown controller ${f.controllerId}.`,
        refs: [f.id],
      })
  }

  // Mandatory failsafes (safety gate)
  const driven = new Set(rules.map((r) => signalKey(r.actuator)))
  for (const k of driven) {
    const sig = signals.get(k)
    if (!sig) continue
    const loads = sig.loads.map((id) => getPart(p.hardware.parts.find((x) => x.id === id)?.partId ?? ''))
    const watery = loads.some((l) => l?.physics.flowLpm !== undefined || l?.physics.flowMlPerS !== undefined)
    const heater = loads.some((l) => l?.id.includes('heater'))
    const hasMaxRun = failsafes.some((f) => f.kind === 'max-run' && signalKey(f.actuator) === k)
    const hasCutout = failsafes.some(
      (f) => f.kind === 'interlock' && f.forceOff.some((s) => signalKey(s) === k),
    )
    if (watery && !hasMaxRun)
      add({
        severity: 'error',
        code: 'missing-max-run',
        message: `${sig.part.model} drives a pump/valve: add a max-run failsafe so it can never flood.`,
        refs: [sig.partId],
        safety: true,
        fix: 'Add a max-run failsafe (e.g. 2× the longest normal run).',
      })
    if (heater && !hasMaxRun && !hasCutout)
      add({
        severity: 'error',
        code: 'missing-overheat',
        message: `${sig.part.model} drives a heater: add an over-temperature cut-out (interlock) or a max-run.`,
        refs: [sig.partId],
        safety: true,
        fix: 'Add an interlock: temperature > 35 °C → heater off.',
      })
  }
  for (const s of new Set(rules.flatMap((r) => ('sensor' in r ? [signalKey(r.sensor)] : [])))) {
    // on/off switches (float, flow pulses) have no out-of-range value to detect
    if (signals.get(s)?.channel.kind === 'digital') continue
    if (!failsafes.some((f) => f.kind === 'sensor-fault' && signalKey(f.sensor) === s))
      add({
        severity: 'warning',
        code: 'missing-sensor-fault',
        message: `Rules depend on ${s}; add a sensor-fault failsafe so a dead sensor fails safe.`,
        refs: [s.split('.')[0] ?? s],
      })
  }
  for (const c of p.hardware.controllers)
    if (rules.length && !failsafes.some((f) => f.kind === 'watchdog' && f.controllerId === c.id))
      add({
        severity: 'warning',
        code: 'missing-watchdog',
        message: `Enable the hardware watchdog on ${c.label || c.boardId}.`,
        refs: [c.id],
      })

  // Actuators with competing directions (e.g. band raise and band lower on the same output)
  const modes = new Map<string, Set<string>>()
  for (const r of rules)
    if (r.kind === 'band' || r.kind === 'dose') {
      const k = signalKey(r.actuator)
      const m = modes.get(k) ?? new Set()
      m.add(r.kind === 'band' ? r.mode : r.direction)
      modes.set(k, m)
    }
  for (const [k, m] of modes)
    if (m.size > 1)
      add({
        severity: 'error',
        code: 'conflicting-rules',
        message: `${k} is told to both raise and lower.`,
        refs: [k.split('.')[0] ?? k],
      })

  for (const rc of recipes) {
    const zoneHasPlant = p.site.structures.some((s) => s.zones.some((z) => z.recipeId === rc.id))
    if (!zoneHasPlant)
      add({
        severity: 'info',
        code: 'recipe-unused',
        message: `Recipe "${rc.name}" is not assigned to a zone.`,
        refs: [rc.id],
      })
  }
  return issues
}
