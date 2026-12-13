import { cycleDays, getMethod } from '@rootwire/catalog'
import type { Project } from '@rootwire/ir'
import { createSimulation, type SimOptions } from './simulation'

export interface PlantOutcome {
  slotId: string
  plantId: string
  stage: string
  healthMin: number
  healthEnd: number
  /** estimated fresh yield (g) */
  yieldG: number
  waterL: number
}

export interface Advice {
  severity: 'error' | 'warning' | 'info'
  code: string
  message: string
}

export interface SeasonReport {
  days: number
  startDate: string
  plants: PlantOutcome[]
  deaths: number
  yieldG: number
  waterL: number
  rainL: number
  energyKWh: number
  doseMl: Record<string, number>
  /** fraction of time each reservoir parameter spent outside the plants' range */
  outOfRange: Record<string, number>
  failsafeTrips: Record<string, number>
  /** how many times each actuator signal switched on */
  actuatorStarts: Record<string, number>
  advice: Advice[]
  /** downsampled history for charts (hourly) */
  history: { t: number; v: Record<string, number> }[]
}

/** Run a project for `days` and summarise what a grower would care about. Deterministic for a seed. */
export function seasonReport(p: Project, days?: number, opts: SimOptions = {}): SeasonReport {
  const sim = createSimulation(p, { sampleEveryS: 3600, ...opts })
  const longest = Math.max(30, ...sim.world.plants.map((ps) => ps.plantedDay + cycleDays(ps.plant)))
  const total = days ?? Math.min(400, longest + 3)
  const dt = total > 60 ? 300 : 60
  const healthMin = new Map<string, number>()
  const oor = new Map<string, number>()
  let samples = 0
  for (let s = 0; s < total * 24; s++) {
    sim.runFor(3600, dt)
    samples++
    for (const ps of sim.world.plants)
      if (ps.stage !== 'not-planted')
        healthMin.set(ps.slotId, Math.min(healthMin.get(ps.slotId) ?? 1, ps.health))
    for (const r of sim.world.reservoirs.values()) {
      const users = sim.world.plants.filter((ps) => sim.world.zones.get(ps.zoneId)?.zone.reservoirId === r.id)
      const pl = users[0]?.plant
      if (!pl) continue
      // a watering tank for soil beds holds plain water: only its level matters
      const soil = users.every(
        (ps) => getMethod(sim.world.zones.get(ps.zoneId)?.zone.methodId ?? '')?.family === 'soil',
      )
      if (soil) {
        if (r.volumeL < r.capacityL * 0.2) oor.set(`${r.id}.level`, (oor.get(`${r.id}.level`) ?? 0) + 1)
        continue
      }
      if (r.ph < pl.ph[0] - 0.2 || r.ph > pl.ph[1] + 0.2)
        oor.set(`${r.id}.ph`, (oor.get(`${r.id}.ph`) ?? 0) + 1)
      if (r.ec < pl.ec[0] - 0.2 || r.ec > pl.ec[1] + 0.3)
        oor.set(`${r.id}.ec`, (oor.get(`${r.id}.ec`) ?? 0) + 1)
      if (r.volumeL < r.capacityL * 0.2) oor.set(`${r.id}.level`, (oor.get(`${r.id}.level`) ?? 0) + 1)
      if (r.tempC > 26) oor.set(`${r.id}.temp`, (oor.get(`${r.id}.temp`) ?? 0) + 1)
    }
  }

  const plants: PlantOutcome[] = sim.world.plants.map((ps) => {
    const fresh = (ps.biomassG * ps.plant.harvestIndex) / 0.1
    const projected =
      ps.stage === 'harvest-ready' ? Math.min(ps.plant.yieldG * 1.2, fresh) : Math.min(ps.plant.yieldG, fresh)
    return {
      slotId: ps.slotId,
      plantId: ps.plantId,
      stage: ps.stage,
      healthMin: healthMin.get(ps.slotId) ?? 1,
      healthEnd: ps.health,
      yieldG: ps.stage === 'dead' ? 0 : Math.round(projected),
      waterL: ps.waterUsedL,
    }
  })

  const outOfRange = Object.fromEntries([...oor].map(([k, n]) => [k, n / samples]))
  const advice: Advice[] = []
  const deaths = plants.filter((x) => x.stage === 'dead')
  if (deaths.length) {
    const ps = sim.world.plants.find((x) => x.stage === 'dead')
    const why = ps
      ? ps.droughtS > 0 || ps.stress.water < 0.1
        ? 'drought'
        : ps.stress.temp < 0.1
          ? 'frost/heat'
          : 'stress'
      : 'stress'
    advice.push({
      severity: 'error',
      code: 'plants-died',
      message: `${deaths.length} plant(s) died (${why}).`,
    })
  }
  for (const [k, f] of Object.entries(outOfRange)) {
    if (f < 0.05) continue
    const [, what] = k.split('.')
    const msg =
      what === 'ph'
        ? 'pH drifts out of range: add pH dosing (pH down pump + dose rule).'
        : what === 'ec'
          ? 'Nutrient strength drifts: add EC dosing or a top-up routine.'
          : what === 'level'
            ? 'Reservoir runs low: add a float switch and top-up valve, or a bigger tank.'
            : 'Water gets warm (>26 °C): roots lose oxygen. Add an air pump, chiller or shade the tank.'
    advice.push({
      severity: f > 0.25 ? 'error' : 'warning',
      code: `res-${what}`,
      message: `${msg} (${Math.round(f * 100)} % of the time)`,
    })
  }
  const stressed = plants.filter((x) => x.stage !== 'dead' && x.healthMin < 0.4)
  if (stressed.length) {
    const ps = sim.world.plants.find((x) => x.slotId === stressed[0]?.slotId)
    const s = ps?.stress
    const worst = s ? Object.entries(s).sort((a, b) => a[1] - b[1])[0]?.[0] : undefined
    advice.push({
      severity: 'warning',
      code: 'plants-stressed',
      message: `${stressed.length} plant(s) were badly stressed${worst ? ` (mostly ${worst})` : ''}.`,
    })
  }
  const actuatorStarts: Record<string, number> = {}
  for (const e of sim.events)
    if (e.kind === 'actuator' && e.on) actuatorStarts[e.signal] = (actuatorStarts[e.signal] ?? 0) + 1
  for (const r of p.program.rules) {
    if (!r.enabled) continue
    const k = `${r.actuator.partId}.${r.actuator.channel}`
    if (actuatorStarts[k]) continue
    const conds = [
      'sensor' in r ? `${r.sensor.partId}.${r.sensor.channel}` : '',
      ...r.guards.map((g) => `guard ${g.signal.partId}.${g.signal.channel} ${g.op} ${g.value}`),
    ].filter(Boolean)
    advice.push({
      severity: 'warning',
      code: 'never-ran',
      message: `Rule "${r.name || r.id}" never switched ${r.actuator.partId} on in ${total} days${conds.length ? `; check ${conds.join(', ')}` : ''}.`,
    })
  }
  for (const [id, n] of Object.entries(sim.controller.trips))
    if (n > 0)
      advice.push({
        severity: 'warning',
        code: 'failsafe-trips',
        message: `Failsafe ${id} tripped ${n}×: a rule asks for longer runs than allowed.`,
      })

  return {
    days: total,
    startDate: sim.startDate,
    plants,
    deaths: deaths.length,
    yieldG: plants.reduce((s, x) => s + x.yieldG, 0),
    waterL: sim.world.totals.waterL,
    rainL: sim.world.totals.rainL,
    energyKWh: sim.world.totals.energyWh / 1000,
    doseMl: sim.world.totals.doseMl,
    outOfRange,
    failsafeTrips: { ...sim.controller.trips },
    actuatorStarts,
    advice,
    history: sim.history,
  }
}
