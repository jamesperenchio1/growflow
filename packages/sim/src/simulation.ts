import { getPart, type Part } from '@rootwire/catalog'
import { allPlantings, type PartInstance, type Project } from '@rootwire/ir'
import { type ControllerState, newControllerState, type Readings, tick } from './controller'
import { buildNetlist, type Netlist } from './netlist'
import { noiseSigma, trueValue } from './sensors'
import { type ResolvedSignal, resolveSignals } from './signals'
import { rng, syntheticWeather, type WeatherSource } from './weather'
import { createWorld, type LoadEffect, moisturePct, stepWorld, type World } from './world'

export type Fault =
  | { kind: 'sensor-dead'; signal: string; atS: number; forS?: number }
  | { kind: 'sensor-stuck'; signal: string; value: number; atS: number; forS?: number }
  | { kind: 'sensor-drift'; signal: string; perDay: number; atS: number }
  | { kind: 'load-fail'; partId: string; atS: number; forS?: number }
  | { kind: 'leak'; reservoirId: string; litresPerHour: number; atS: number }
  | { kind: 'power-cut'; atS: number; forS: number }

export type SimEvent =
  | { t: number; kind: 'actuator'; signal: string; on: boolean; why?: string }
  | { t: number; kind: 'failsafe'; id: string }
  | { t: number; kind: 'stage'; slotId: string; plantId: string; stage: string }
  | { t: number; kind: 'alert'; code: string; message: string }
  | { t: number; kind: 'fault'; fault: Fault['kind']; target: string }

export interface Sample {
  t: number
  v: Record<string, number>
}

export interface SimOptions {
  seed?: number
  /** ISO date at sim t = 0 (local midnight). Default: earliest planting date, else 2026-04-01. */
  startDate?: string
  weather?: WeatherSource
  faults?: Fault[]
  /** seconds between history samples. Default 900 (15 min). */
  sampleEveryS?: number
  /** add realistic sensor noise. Default true. */
  noise?: boolean
}

export interface Simulation {
  readonly project: Project
  readonly netlist: Netlist
  readonly signals: Map<string, ResolvedSignal>
  readonly world: World
  readonly startDate: string
  t: number
  readings: Readings
  outputs: Record<string, number>
  events: SimEvent[]
  history: Sample[]
  controller: ControllerState
  /** UI slider overrides: signal key → value (sensor channels) */
  overrides: Map<string, number>
  step(dt?: number): void
  runFor(seconds: number, dt?: number): void
  /** run until predicate or time limit; returns true if predicate hit */
  runUntil(pred: (s: Simulation) => boolean, maxSeconds: number, dt?: number): boolean
  snapshot(): Record<string, number>
}

export function defaultStartDate(p: Project): string {
  const dates = allPlantings(p)
    .map((x) => x.plant.plantedAt)
    .sort()
  return dates[0] ?? '2026-04-01'
}

export function createSimulation(project: Project, opts: SimOptions = {}): Simulation {
  const seed = opts.seed ?? 42
  const startDate = opts.startDate ?? defaultStartDate(project)
  const loc = project.site.location
  const weather =
    opts.weather ?? syntheticWeather({ lat: loc?.lat ?? 40, startDate, seed, elevationM: loc?.elevationM })
  const netlist = buildNetlist(project)
  const signals = resolveSignals(project, netlist)
  const world = createWorld(project, startDate, weather.at(0))
  const noise = rng(seed ^ 0x5eed)
  const faults = opts.faults ?? []
  const sampleEvery = opts.sampleEveryS ?? 900
  const instById = new Map(project.hardware.parts.map((x) => [x.id, x]))
  const partOf = (id: string): Part | undefined => {
    const i = instById.get(id)
    return i ? getPart(i.partId) : undefined
  }

  // Loads: every actuator part, with the driver channels that switch it
  const loadParts = project.hardware.parts.filter((pi) => getPart(pi.partId)?.category === 'actuator')
  const driversOf = new Map<string, string[]>()
  for (const s of signals.values())
    for (const l of s.loads) driversOf.set(l, [...(driversOf.get(l) ?? []), s.key])
  // a pwm channel on the actuator itself (e.g. fan PWM pin wired to a GPIO) drives it directly
  for (const pi of loadParts)
    for (const s of signals.values())
      if (s.partId === pi.id && s.channel.direction === 'in')
        driversOf.set(pi.id, [...(driversOf.get(pi.id) ?? []), s.key])

  const sensorSignals = [...signals.values()].filter((s) => s.channel.direction === 'out')
  const drift = new Map<string, number>()
  const lastOn = new Map<string, boolean>()
  const lastFailsafes = new Set<string>()
  const lastStage = new Map<string, string>()
  const firedFaults = new Set<Fault>()
  let nextSample = 0

  const active = (f: Fault, t: number) =>
    t >= f.atS && ('forS' in f && f.forS !== undefined ? t < f.atS + f.forS : true)

  const sim: Simulation = {
    project,
    netlist,
    signals,
    world,
    startDate,
    t: 0,
    readings: {},
    outputs: {},
    events: [],
    history: [],
    controller: newControllerState(),
    overrides: new Map(),
    step(dt = 60) {
      const t = sim.t + dt
      const powerCut = faults.some((f) => f.kind === 'power-cut' && active(f, t))
      for (const f of faults)
        if (!firedFaults.has(f) && t >= f.atS) {
          firedFaults.add(f)
          const target =
            'signal' in f ? f.signal : 'partId' in f ? f.partId : 'reservoirId' in f ? f.reservoirId : 'mains'
          sim.events.push({ t, kind: 'fault', fault: f.kind, target })
        }

      // 1. Read sensors from the world as it stands
      const flowLpm = new Map<string, number>()
      for (const pi of loadParts) {
        const part = getPart(pi.partId)
        const lv = loadLevel(pi.id)
        const z =
          pi.binding.zoneId ?? (pi.binding.bedId ? world.beds.get(pi.binding.bedId)?.zoneId : undefined)
        if (z && part?.physics.flowLpm) flowLpm.set(z, (flowLpm.get(z) ?? 0) + part.physics.flowLpm * lv)
      }
      const readings: Readings = {}
      for (const s of sensorSignals) {
        const inst = instById.get(s.partId) as PartInstance
        let v = trueValue(project, world, inst, s, flowLpm)
        if (opts.noise !== false && !Number.isNaN(v) && s.channel.unit !== 'on/off')
          v += noise.gauss() * noiseSigma(s.channel.unit, s.part.id)
        for (const f of faults) {
          if (!('signal' in f) || f.signal !== s.key || !active(f, t)) continue
          if (f.kind === 'sensor-dead') v = Number.NaN
          if (f.kind === 'sensor-stuck') v = f.value
          if (f.kind === 'sensor-drift') {
            const d = (f.perDay * (t - f.atS)) / 86400
            drift.set(s.key, d)
            v += d
          }
        }
        if (!s.controllerId) v = Number.NaN // not wired → controller can't see it
        const o = sim.overrides.get(s.key)
        if (o !== undefined) v = o
        if (!Number.isNaN(v)) v = Math.max(s.channel.min, Math.min(s.channel.max, v))
        readings[s.key] = powerCut ? Number.NaN : v
      }
      sim.readings = readings

      // 2. Controller
      if (powerCut) {
        for (const k of Object.keys(sim.outputs)) sim.outputs[k] = 0
      } else {
        const res = tick(project.program, sim.controller, readings, t, dt)
        sim.outputs = res.outputs
        for (const id of res.active) if (!lastFailsafes.has(id)) sim.events.push({ t, kind: 'failsafe', id })
        lastFailsafes.clear()
        for (const id of res.active) lastFailsafes.add(id)
        for (const [k, lv] of Object.entries(res.outputs)) {
          const on = lv > 0
          if ((lastOn.get(k) ?? false) !== on) {
            sim.events.push({ t, kind: 'actuator', signal: k, on, why: res.why[k] })
            lastOn.set(k, on)
          }
        }
      }

      // 3. Physics
      const loads: LoadEffect[] = []
      for (const pi of loadParts) {
        const part = getPart(pi.partId)
        if (!part) continue
        let level = powerCut ? 0 : loadLevel(pi.id)
        if (faults.some((f) => f.kind === 'load-fail' && f.partId === pi.id && active(f, t))) level = 0
        loads.push({ part, inst: pi, level })
      }
      for (const f of faults)
        if (f.kind === 'leak' && active(f, t)) {
          const r = world.reservoirs.get(f.reservoirId)
          if (r) r.volumeL = Math.max(0, r.volumeL - (f.litresPerHour * dt) / 3600)
        }
      stepWorld(world, project, loads, weather.at(t), t, dt, startDate)
      sim.t = t

      // 4. Events from the world
      for (const ps of world.plants) {
        if (lastStage.get(ps.slotId) !== ps.stage) {
          if (lastStage.has(ps.slotId) || ps.stage !== 'not-planted')
            sim.events.push({ t, kind: 'stage', slotId: ps.slotId, plantId: ps.plantId, stage: ps.stage })
          lastStage.set(ps.slotId, ps.stage)
        }
      }
      for (const r of world.reservoirs.values())
        if (r.volumeL < r.capacityL * 0.15 && !alerted.has(`low:${r.id}`)) {
          alerted.add(`low:${r.id}`)
          sim.events.push({ t, kind: 'alert', code: 'reservoir-low', message: `${r.name} is below 15 %.` })
        } else if (r.volumeL > r.capacityL * 0.3) alerted.delete(`low:${r.id}`)

      if (t >= nextSample) {
        sim.history.push({ t, v: sim.snapshot() })
        nextSample = t + sampleEvery
      }
    },
    runFor(seconds, dt = 60) {
      const end = sim.t + seconds
      while (sim.t < end - 1e-9) sim.step(Math.min(dt, end - sim.t))
    },
    runUntil(pred, maxSeconds, dt = 60) {
      const end = sim.t + maxSeconds
      while (sim.t < end - 1e-9) {
        sim.step(Math.min(dt, end - sim.t))
        if (pred(sim)) return true
      }
      return false
    },
    snapshot() {
      const v: Record<string, number> = {}
      for (const [k, x] of Object.entries(sim.readings)) v[`s:${k}`] = x
      for (const [k, x] of Object.entries(sim.outputs)) v[`a:${k}`] = x
      for (const z of world.zones.values()) {
        v[`z:${z.id}:temp`] = z.tempC
        v[`z:${z.id}:rh`] = z.rhPct
        v[`z:${z.id}:ppfd`] = z.ppfd
        v[`z:${z.id}:dli`] = z.dliYesterday
      }
      for (const b of world.beds.values())
        if (!world.zones.get(b.zoneId)?.hydro) v[`b:${b.id}:moisture`] = moisturePct(b)
      for (const r of world.reservoirs.values()) {
        v[`r:${r.id}:volume`] = r.volumeL
        v[`r:${r.id}:ec`] = r.ec
        v[`r:${r.id}:ph`] = r.ph
        v[`r:${r.id}:temp`] = r.tempC
        v[`r:${r.id}:do`] = r.doMgL
      }
      for (const ps of world.plants) {
        v[`p:${ps.slotId}:biomass`] = ps.biomassG
        v[`p:${ps.slotId}:health`] = ps.health
      }
      v['w:temp'] = world.outdoor.tempC
      v['w:solar'] = world.outdoor.solarWm2
      v['w:rain'] = world.outdoor.rainMmH
      v['t:water'] = world.totals.waterL
      v['t:energy'] = world.totals.energyWh
      return v
    },
  }
  const alerted = new Set<string>()

  function loadLevel(loadId: string): number {
    let lv = 0
    for (const k of driversOf.get(loadId) ?? []) {
      const sig = signals.get(k)
      const out = sim.outputs[k] ?? 0
      // pwm channels are 0..1 duty; switch channels on/off
      lv = Math.max(lv, sig?.channel.kind === 'pwm' ? out : Math.max(out, 0))
    }
    // undriven loads that are wired straight to a supply run all the time
    if (!driversOf.has(loadId) && partOf(loadId)?.load) return poweredDirect(loadId) ? 1 : 0
    return lv
  }
  function poweredDirect(loadId: string): boolean {
    const part = partOf(loadId)
    const plus = part?.pins.find((x) => x.role === 'load+' || x.role === 'ac-l')
    if (!plus) return false
    const net = netlist.netOf.get(`${loadId}.${plus.name}`)
    if (net === undefined) return false
    return (netlist.nets[net]?.pins ?? []).some((k) => {
      const [n, pin] = [k.slice(0, k.indexOf('.')), k.slice(k.indexOf('.') + 1)]
      const pp = partOf(n)?.pins.find((x) => x.name === pin)
      return pp?.role === 'supply+' || pp?.role === 'ac-out-l'
    })
  }

  return sim
}
