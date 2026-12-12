import {
  cycleDays,
  getMedium,
  getMethod,
  getPlant,
  type Medium,
  type Method,
  type Part,
  type Plant,
  stageAt,
} from '@rootwire/catalog'
import type { Bed, PartInstance, Project, Zone } from '@rootwire/ir'
import { dayLengthH, satVp, vpd, type WeatherNow } from './weather'

/**
 * Physical world model: zone climate, light, medium water, reservoirs and plants.
 * Behavioural and first-order: every coefficient is named and documented so calibration (P12) can tune it.
 */

export const COEF = {
  /** canopy PPFD per W/m² of sunlight (µmol/m²/s per W/m²) */
  ppfdPerWm2: 2.1,
  /** light transmitted by a greenhouse/tunnel cover */
  coverTransmission: 0.7,
  /** fraction of fixture photons that land on the canopy */
  lightUtilisation: 0.8,
  /** fraction of transmitted sunlight that becomes sensible heat in a covered zone */
  solarToHeat: 0.6,
  /** envelope heat-loss coefficient, W/m²K (single glazing/poly ≈ 6, grow-tent fabric ≈ 8, room ≈ 2) */
  uValue: { covered: 6, tent: 8, room: 2 } as Record<string, number>,
  /** envelope area per m² of floor */
  envelopePerFloor: 2.2,
  /** thermal mass multiplier over air alone (benches, soil, water, frame) */
  thermalMass: 12,
  /** leaf area per g of total dry biomass (m²/g): SLA ≈ 0.025 × leaf mass fraction ≈ 0.6 */
  leafAreaPerG: 0.015,
  /** canopy light extinction coefficient */
  extinction: 0.7,
  /** minimum lit canopy area for a fixture (m²) */
  minLitAreaM2: 0.25,
  /** indoor ambient temperature with no gains */
  indoorAmbientC: 21,
  /** natural air changes per hour */
  infiltrationAch: { indoor: 0.5, covered: 1.5, outdoor: 0 },
  /** drainage time constant above field capacity (s) */
  drainTauS: 1800,
  /** soil surface evaporation as a fraction of ET0 on bare medium */
  bareEvapFraction: 0.4,
  /** water stress begins below this fraction of plant-available water */
  stressAvailable: 0.5,
  /** EC concentration factor: nutrients taken up per unit water relative to solution strength */
  nutrientUptakeRatio: 0.7,
  /** pH rise per unit of reservoir volume taken up (nitrate-dominant uptake): 10 %/day ≈ +0.15 pH/day */
  phDriftPerVolume: 1.5,
  /** ΔEC (mS/cm) per mL/L of nutrient stock */
  ecPerMlPerL: 0.5,
  /** ΔpH per mL/L of pH down (negative) or pH up (positive), buffered */
  phPerMlPerL: 1.5,
  /** minutes a recirculating method tolerates without flow before roots stress */
  flowToleranceMin: {
    nft: 30,
    'aeroponics-lpa': 10,
    'aeroponics-hpa': 5,
    fogponics: 10,
    'ebb-flow': 360,
    drip: 480,
    'dutch-bucket': 480,
    'vertical-tower': 30,
    'aquaponics-nft': 30,
    'aquaponics-media': 360,
  } as Record<string, number>,
}

export interface ZoneState {
  id: string
  zone: Zone
  method?: Method
  medium?: Medium
  areaM2: number
  /** planted (lit) area, m² */
  canopyM2: number
  volumeM3: number
  /** envelope conductance W/K (0 outdoors) */
  ua: number
  tent: boolean
  tempC: number
  rhPct: number
  co2Ppm: number
  ppfd: number
  /** µmol/m² accumulated today */
  dliToday: number
  dliYesterday: number
  /** seconds since water last flowed (recirculating methods) */
  sinceFlowS: number
  hydro: boolean
}

export interface BedState {
  id: string
  zoneId: string
  bed: Bed
  areaM2: number
  rootVolumeL: number
  waterL: number
  fcL: number
  wiltL: number
  satL: number
}

export interface ReservoirState {
  id: string
  name: string
  capacityL: number
  volumeL: number
  ec: number
  ph: number
  tempC: number
  doMgL: number
  /** the grower tops it up to full every N days (fresh mix) */
  refillDays?: number
  initial: { ec: number; ph: number }
}

export type StageName = Plant['stages'][number]['name']

export interface PlantState {
  slotId: string
  bedId: string
  zoneId: string
  plantId: string
  plant: Plant
  /** sim day the plant goes in (may be negative) */
  plantedDay: number
  /** physiological age in days (temperature-adjusted) */
  devDays: number
  /** dry biomass, g */
  biomassG: number
  maxBiomassG: number
  stage: StageName | 'not-planted' | 'harvest-ready' | 'dead'
  /** running stress factors 0..1 (1 = no stress) */
  stress: { temp: number; water: number; light: number; ec: number; ph: number; root: number }
  /** exponential average of overall growth factor */
  health: number
  /** seconds of severe water stress in a row */
  droughtS: number
  waterUsedL: number
}

export interface World {
  zones: Map<string, ZoneState>
  beds: Map<string, BedState>
  reservoirs: Map<string, ReservoirState>
  plants: PlantState[]
  outdoor: WeatherNow
  totals: { waterL: number; energyWh: number; doseMl: Record<string, number>; rainL: number; drainL: number }
}

const rectArea = (r: { w: number; h: number }) => Math.max(0.01, r.w * r.h)

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000)
}

export function createWorld(p: Project, startDate: string, outdoor: WeatherNow): World {
  const zones = new Map<string, ZoneState>()
  const beds = new Map<string, BedState>()
  const plants: PlantState[] = []
  for (const st of p.site.structures)
    for (const z of st.zones) {
      const method = getMethod(z.methodId)
      const medium = getMedium(z.mediumId ?? method?.defaultMedium ?? 'potting-mix')
      const bedArea = z.beds.reduce((s, b) => s + rectArea(b.rect), 0)
      const areaM2 = Math.max(
        bedArea,
        z.environment === 'outdoor' ? bedArea : rectArea(st.footprint) / Math.max(1, st.zones.length),
      )
      const hydro =
        !!method && method.family !== 'soil' && method.family !== 'substrate' && !!method.needsReservoir
      const env = z.environment
      zones.set(z.id, {
        id: z.id,
        zone: z,
        method,
        medium,
        areaM2,
        canopyM2: Math.max(COEF.minLitAreaM2, bedArea),
        volumeM3: areaM2 * (st.kind === 'grow-tent' ? 2 : 2.8),
        ua:
          env === 'outdoor'
            ? 0
            : areaM2 *
              COEF.envelopePerFloor *
              (COEF.uValue[env === 'covered' ? 'covered' : st.kind === 'grow-tent' ? 'tent' : 'room'] ?? 4),
        tent: st.kind === 'grow-tent',
        tempC: env === 'indoor' ? COEF.indoorAmbientC : outdoor.tempC,
        rhPct: env === 'indoor' ? 55 : outdoor.rhPct,
        co2Ppm: 420,
        ppfd: 0,
        dliToday: 0,
        dliYesterday: 0,
        sinceFlowS: 0,
        hydro,
      })
      for (const b of z.beds) {
        const areaB = rectArea(b.rect)
        const rootVolumeL = b.volumeL ?? areaB * 0.3 * 1000
        const fc = (medium?.fieldCapacityPct ?? 40) / 100
        const wilt = (medium?.wiltingPct ?? 12) / 100
        const air = (medium?.airPct ?? 15) / 100
        beds.set(b.id, {
          id: b.id,
          zoneId: z.id,
          bed: b,
          areaM2: areaB,
          rootVolumeL,
          fcL: fc * rootVolumeL,
          wiltL: wilt * rootVolumeL,
          satL: (fc + air) * rootVolumeL,
          // start a little below field capacity
          waterL: (wilt + (fc - wilt) * 0.85) * rootVolumeL,
        })
        for (const s of b.slots) {
          if (!s.plant) continue
          const plant = getPlant(s.plant.plantId)
          if (!plant) continue
          const plantedDay = daysBetween(startDate, s.plant.plantedAt)
          const maxBiomassG = Math.max(1, (plant.yieldG * 0.1) / Math.max(0.05, plant.harvestIndex))
          const ps: PlantState = {
            slotId: s.id,
            bedId: b.id,
            zoneId: z.id,
            plantId: plant.id,
            plant,
            plantedDay,
            devDays: Math.max(0, -plantedDay),
            biomassG: 0,
            maxBiomassG,
            stage: 'not-planted',
            stress: { temp: 1, water: 1, light: 1, ec: 1, ph: 1, root: 1 },
            health: 1,
            droughtS: 0,
            waterUsedL: 0,
          }
          // plants already in the ground start on an ideal-growth curve
          ps.biomassG = plantedDay <= 0 ? idealBiomass(ps, ps.devDays) : 0
          if (plantedDay <= 0) ps.stage = stageName(ps)
          plants.push(ps)
        }
      }
    }
  const reservoirs = new Map<string, ReservoirState>()
  for (const r of p.site.reservoirs)
    reservoirs.set(r.id, {
      id: r.id,
      name: r.name,
      capacityL: r.volumeL,
      volumeL: r.volumeL * 0.9,
      ec: r.initial.ec,
      ph: r.initial.ph,
      tempC: 20,
      doMgL: 8,
      refillDays: r.refillDays,
      initial: { ec: r.initial.ec, ph: r.initial.ph },
    })
  return {
    zones,
    beds,
    reservoirs,
    plants,
    outdoor,
    totals: { waterL: 0, energyWh: 0, doseMl: {}, rainL: 0, drainL: 0 },
  }
}

function idealBiomass(ps: PlantState, days: number) {
  const cycle = cycleDays(ps.plant)
  const x = Math.min(1.2, days / cycle)
  // logistic from 1 % to ~98 % of max over the cycle
  return ps.maxBiomassG / (1 + Math.exp(-9 * (x - 0.55)))
}

function stageName(ps: PlantState): PlantState['stage'] {
  if (ps.devDays >= cycleDays(ps.plant)) return 'harvest-ready'
  return stageAt(ps.plant, ps.devDays)?.name ?? 'harvest-ready'
}

export function kcOf(plant: Plant, devDays: number): number {
  const st = stageAt(plant, devDays)
  if (st?.kc !== undefined) return st.kc
  const f = Math.min(1, devDays / cycleDays(plant))
  if (f < 0.2) return plant.kc.ini
  if (f < 0.4) return plant.kc.ini + ((f - 0.2) / 0.2) * (plant.kc.mid - plant.kc.ini)
  if (f < 0.8) return plant.kc.mid
  return plant.kc.mid + ((f - 0.8) / 0.2) * (plant.kc.end - plant.kc.mid)
}

/** trapezoid: 1 inside [lo, hi], falling linearly to 0 at lo-softLo and hi+softHi */
export function trapezoid(v: number, lo: number, hi: number, softLo: number, softHi: number): number {
  if (Number.isNaN(v)) return 1
  if (v < lo) return Math.max(0, 1 - (lo - v) / softLo)
  if (v > hi) return Math.max(0, 1 - (v - hi) / softHi)
  return 1
}

/** Physical effect of every load at its current level. */
export interface LoadEffect {
  part: Part
  inst: PartInstance
  level: number
}

export function stepWorld(
  w: World,
  _p: Project,
  loads: LoadEffect[],
  outdoor: WeatherNow,
  t: number,
  dt: number,
  startDate: string,
) {
  w.outdoor = outdoor
  const day = Math.floor(t / 86400)
  const prevDay = Math.floor((t - dt) / 86400)
  const hours = dt / 3600

  // ---- 0. Manual top-ups: refill to full with fresh mix ----
  if (day !== prevDay)
    for (const r of w.reservoirs.values())
      if (r.refillDays && day % Math.max(1, Math.round(r.refillDays)) === 0) {
        const add = r.capacityL - r.volumeL
        if (add > 0) {
          r.ec = (r.ec * r.volumeL + r.initial.ec * add) / r.capacityL
          r.ph = (r.ph * r.volumeL + r.initial.ph * add) / r.capacityL
          r.volumeL = r.capacityL
        }
      }

  // ---- 1. Gather actuator effects per zone/bed/reservoir ----
  const lightPpf = new Map<string, number>()
  const heatW = new Map<string, number>()
  const ventM3h = new Map<string, number>()
  const bedWaterL = new Map<string, number>()
  const flowZones = new Set<string>()
  const aerated = new Set<string>()

  const zoneOfBed = (bedId?: string) => (bedId ? w.beds.get(bedId)?.zoneId : undefined)
  const soilZone = (zoneId: string) => {
    const z = w.zones.get(zoneId)
    return getMethod(z?.zone.methodId ?? '')?.family === 'soil'
  }
  const zonesOfReservoir = (resId?: string) =>
    [...w.zones.values()].filter((z) => z.zone.reservoirId === resId).map((z) => z.id)

  for (const { part, inst, level } of loads) {
    if (level <= 0) continue
    const watts = part.physics.watts ?? (part.load ? part.load.volts * part.load.amps : 0)
    w.totals.energyWh += watts * level * hours
    const b = inst.binding
    const zoneId = b.zoneId ?? zoneOfBed(b.bedId)
    if (part.physics.ppfUmolPerS && zoneId)
      lightPpf.set(zoneId, (lightPpf.get(zoneId) ?? 0) + part.physics.ppfUmolPerS * level)
    if (part.id.includes('heater') && zoneId) heatW.set(zoneId, (heatW.get(zoneId) ?? 0) + watts * level)
    if (part.physics.airflowM3h && zoneId)
      ventM3h.set(zoneId, (ventM3h.get(zoneId) ?? 0) + part.physics.airflowM3h * level)
    if (part.physics.ppfUmolPerS && zoneId) heatW.set(zoneId, (heatW.get(zoneId) ?? 0) + watts * level * 0.6)
    if (part.physics.airLpm && b.reservoirId) aerated.add(b.reservoirId)

    // water movers
    const isDoser = part.physics.flowMlPerS !== undefined
    const lpm = part.physics.flowLpm
    if (isDoser && b.reservoirId) {
      const r = w.reservoirs.get(b.reservoirId)
      if (r) dose(w, r, inst, (part.physics.flowMlPerS ?? 0) * level * dt)
    } else if (lpm) {
      let litres = (lpm * level * dt) / 60
      // a pump fed from a tank can only deliver what is in it
      const feed = b.reservoirId ? w.reservoirs.get(b.reservoirId) : undefined
      const delivers = !!b.bedId || (!!b.zoneId && (!b.reservoirId || soilZone(b.zoneId)))
      if (feed && delivers) litres = Math.min(litres, Math.max(0, feed.volumeL))
      if (b.bedId) {
        bedWaterL.set(b.bedId, (bedWaterL.get(b.bedId) ?? 0) + litres)
        if (zoneId) flowZones.add(zoneId)
        draw(w, b.reservoirId, litres)
      } else if (b.zoneId && (!b.reservoirId || soilZone(b.zoneId))) {
        // irrigation across the zone's beds (drip lines), fed from the tank when bound to one
        const z = w.zones.get(b.zoneId)
        const zBeds = z?.zone.beds ?? []
        const total = zBeds.reduce((s, x) => s + rectArea(x.rect), 0)
        for (const x of zBeds)
          bedWaterL.set(x.id, (bedWaterL.get(x.id) ?? 0) + (litres * rectArea(x.rect)) / total)
        flowZones.add(b.zoneId)
        draw(w, b.reservoirId, litres)
      } else if (b.reservoirId) {
        // recirculation: water leaves the reservoir and returns; only flow matters
        const r = w.reservoirs.get(b.reservoirId)
        if (r && r.volumeL > r.capacityL * 0.05)
          for (const zid of zonesOfReservoir(b.reservoirId)) flowZones.add(zid)
        if (r) r.tempC += (watts * level * dt) / (4186 * Math.max(1, r.volumeL)) // pump heat
        if (b.zoneId) flowZones.add(b.zoneId)
      }
      w.totals.waterL += b.reservoirId && !b.bedId && !(b.zoneId && soilZone(b.zoneId)) ? 0 : litres
    }
  }

  // ---- 2. Zone climate & light ----
  for (const z of w.zones.values()) {
    const env = z.zone.environment
    const sunPpfd =
      env === 'outdoor'
        ? outdoor.solarWm2 * COEF.ppfdPerWm2
        : env === 'covered'
          ? outdoor.solarWm2 * COEF.ppfdPerWm2 * COEF.coverTransmission
          : 0
    const lamp = ((lightPpf.get(z.id) ?? 0) * COEF.lightUtilisation) / z.canopyM2
    z.ppfd = sunPpfd + lamp
    if (day !== prevDay) {
      z.dliYesterday = z.dliToday / 1e6
      z.dliToday = 0
    }
    z.dliToday += z.ppfd * dt

    const ach = COEF.infiltrationAch[env] + (ventM3h.get(z.id) ?? 0) / z.volumeM3
    if (env === 'outdoor') {
      z.tempC = outdoor.tempC
      z.rhPct = outdoor.rhPct
      z.co2Ppm = 420
    } else {
      const ambient = env === 'indoor' ? COEF.indoorAmbientC : outdoor.tempC
      const solarW =
        env === 'covered' ? outdoor.solarWm2 * COEF.coverTransmission * COEF.solarToHeat * z.areaM2 : 0
      const gVent = (1200 * ach * z.volumeM3) / 3600
      const conductance = z.ua + gVent
      const teq = ambient + (solarW + (heatW.get(z.id) ?? 0)) / Math.max(1, conductance)
      const tau = (1200 * z.volumeM3 * COEF.thermalMass) / Math.max(1, conductance)
      z.tempC += (teq - z.tempC) * (1 - Math.exp(-dt / tau))
      // humidity: absolute-humidity balance with transpiration and air exchange
      const ahOut =
        (2165 *
          satVp(env === 'indoor' ? COEF.indoorAmbientC : outdoor.tempC) *
          (env === 'indoor' ? 0.45 : outdoor.rhPct / 100)) /
        (273.15 + ambient)
      const ahSat = (2165 * satVp(z.tempC)) / (273.15 + z.tempC)
      let ah = (z.rhPct / 100) * ahSat
      const transpG = zoneTranspirationLph(w, z) * hours * 1000
      ah += transpG / z.volumeM3
      ah += (ahOut - ah) * (1 - Math.exp(-(ach * dt) / 3600))
      z.rhPct = Math.max(5, Math.min(100, (100 * ah) / ahSat))
      const photo = z.ppfd > 50 ? 0.0004 * z.ppfd * (z.areaM2 / z.volumeM3) : 0
      z.co2Ppm += (420 - z.co2Ppm) * (1 - Math.exp(-(ach * dt) / 3600)) - photo * dt * 0.01
      z.co2Ppm = Math.max(200, z.co2Ppm)
    }
    if (flowZones.has(z.id)) z.sinceFlowS = 0
    else z.sinceFlowS += dt
  }

  // ---- 3. Water: beds ----
  for (const b of w.beds.values()) {
    const z = w.zones.get(b.zoneId)
    if (!z) continue
    b.waterL += bedWaterL.get(b.id) ?? 0
    if (z.zone.environment === 'outdoor' && outdoor.rainMmH > 0) {
      const rain = outdoor.rainMmH * hours * b.areaM2
      b.waterL += rain
      w.totals.rainL += rain
    }
    // bare-surface evaporation
    const cover = bedCover(w, b.id)
    const et0 = zoneEt0MmH(z, outdoor)
    if (!z.hydro)
      b.waterL -=
        et0 *
        hours *
        COEF.bareEvapFraction *
        (1 - cover) *
        b.areaM2 *
        clamp01((b.waterL - b.wiltL) / (b.fcL - b.wiltL))
    // drainage above field capacity, overflow above saturation
    if (b.waterL > b.satL) {
      w.totals.drainL += b.waterL - b.satL
      b.waterL = b.satL
    }
    if (b.waterL > b.fcL) {
      const d = (b.waterL - b.fcL) * (1 - Math.exp(-dt / COEF.drainTauS))
      b.waterL -= d
      w.totals.drainL += d
    }
    b.waterL = Math.max(b.wiltL * 0.4, b.waterL)
  }

  // ---- 4. Reservoirs ----
  for (const r of w.reservoirs.values()) {
    const zs = zonesOfReservoir(r.id)
      .map((id) => w.zones.get(id))
      .filter((x): x is ZoneState => !!x)
    const air = zs[0]?.tempC ?? 20
    r.tempC += (air - r.tempC) * (1 - Math.exp(-dt / (6 * 3600)))
    const sat = 14.6 - 0.41 * r.tempC + 0.008 * r.tempC ** 2
    const targetDo = aerated.has(r.id) ? sat * 0.95 : sat * 0.55
    r.doMgL += (targetDo - r.doMgL) * (1 - Math.exp(-dt / 3600))
  }

  // ---- 5. Plants ----
  for (const ps of w.plants) {
    if (ps.stage === 'dead') continue
    if (day < ps.plantedDay) continue
    if (ps.stage === 'not-planted') {
      ps.stage = 'germination'
      // seedling / plug: ~0.05 g dry
      ps.biomassG = Math.min(0.05, ps.maxBiomassG * 0.01)
    }
    const z = w.zones.get(ps.zoneId)
    const b = w.beds.get(ps.bedId)
    if (!z || !b) continue
    const pl = ps.plant
    const isDay = z.ppfd > 5
    // nights warmer than ideal cost little until they pass the day minimum
    const tOpt: [number, number] = isDay
      ? pl.tempDayC
      : [pl.tempNightC[0], Math.max(pl.tempNightC[1], pl.tempDayC[0])]
    ps.stress.temp = trapezoid(z.tempC, tOpt[0], tOpt[1], Math.max(2, tOpt[0] - pl.baseTempC), 10)
    if (z.tempC <= pl.frostKillC) {
      ps.stage = 'dead'
      continue
    }

    // development: thermal time relative to optimum
    const optMid = (pl.tempDayC[0] + pl.tempDayC[1]) / 2
    const devRate = clamp(0, 1.4, (z.tempC - pl.baseTempC) / Math.max(1, optMid - pl.baseTempC))
    ps.devDays += (devRate * dt) / 86400

    // water use
    const kc = kcOf(pl, ps.devDays)
    const cover = coverOf(ps)
    const plantArea = (pl.spacingCm / 100) ** 2
    const etL = zoneEt0MmH(z, outdoor) * kc * Math.min(1, cover) * plantArea * hours
    const res = z.zone.reservoirId ? w.reservoirs.get(z.zone.reservoirId) : undefined
    if (z.hydro && res) {
      draw(w, res.id, etL, true)
      ps.stress.water = res.volumeL > res.capacityL * 0.03 ? 1 : 0
      const tol = COEF.flowToleranceMin[z.method?.id ?? '']
      ps.stress.root = tol !== undefined ? clamp01(1.5 - z.sinceFlowS / (tol * 60)) : 1
      if (z.method && !z.method.recirculating && z.method.needsAir)
        ps.stress.root = Math.min(ps.stress.root, clamp01((res.doMgL - 3) / 2))
      ps.stress.ec = trapezoid(res.ec, pl.ec[0], pl.ec[1], 0.8, 1.2)
      ps.stress.ph = trapezoid(res.ph, pl.ph[0], pl.ph[1], 1.2, 1.2)
    } else {
      const avail = clamp01((b.waterL - b.wiltL) / Math.max(0.001, b.fcL - b.wiltL))
      ps.stress.water = clamp01(avail / COEF.stressAvailable)
      const take = etL * Math.min(1, ps.stress.water + 0.1)
      b.waterL -= take
      ps.waterUsedL += take
      ps.stress.ec = 1
      ps.stress.ph = 1
      ps.stress.root = b.waterL > b.satL * 0.97 ? 0.6 : 1 // waterlogged
    }
    ps.stress.light = z.dliYesterday > pl.dli[1] * 1.6 ? 0.85 : 1

    const factor =
      Math.min(ps.stress.temp, ps.stress.water, ps.stress.root) *
      ps.stress.ec *
      ps.stress.ph *
      ps.stress.light
    ps.health += (factor - ps.health) * (1 - Math.exp(-dt / (2 * 86400)))
    if (ps.stress.water < 0.05) ps.droughtS += dt
    else ps.droughtS = 0
    if (ps.droughtS > 4 * 86400) {
      ps.stage = 'dead'
      continue
    }

    // biomass: LUE × intercepted light × stress, capped by the variety's potential
    const molAbsorbed = z.ppfd * 1e-6 * dt * plantArea * clamp(0.005, 0.97, cover)
    const headroom = clamp01(1 - ps.biomassG / (ps.maxBiomassG * 1.15))
    ps.biomassG += pl.lue * molAbsorbed * factor * headroom
    const next = stageName(ps)
    ps.stage = next
  }

  void startDate
}

function draw(w: World, resId: string | undefined, litres: number, uptake = false) {
  if (!resId) return
  const r = w.reservoirs.get(resId)
  if (!r || litres <= 0) return
  const take = Math.min(litres, r.volumeL)
  if (uptake && r.volumeL - take > 0.5) {
    const salts = r.ec * r.volumeL - r.ec * take * COEF.nutrientUptakeRatio
    r.ph += (COEF.phDriftPerVolume * take) / r.volumeL
    r.volumeL -= take
    r.ec = Math.max(0, salts / r.volumeL)
  } else r.volumeL -= take
}

function dose(w: World, r: ReservoirState, inst: PartInstance, ml: number) {
  if (ml <= 0 || r.volumeL < 0.5) return
  const sol = solutionOf(inst)
  w.totals.doseMl[sol] = (w.totals.doseMl[sol] ?? 0) + ml
  const perL = ml / r.volumeL
  if (sol === 'nutrient') r.ec += COEF.ecPerMlPerL * perL
  else if (sol === 'ph-down') r.ph = Math.max(2, r.ph - COEF.phPerMlPerL * perL)
  else if (sol === 'ph-up') r.ph = Math.min(12, r.ph + COEF.phPerMlPerL * perL)
  else if (sol === 'water') {
    const add = ml / 1000
    r.ec = (r.ec * r.volumeL) / (r.volumeL + add)
    r.volumeL = Math.min(r.capacityL, r.volumeL + add)
  }
}

export function solutionOf(inst: PartInstance): 'nutrient' | 'ph-down' | 'ph-up' | 'water' {
  const s = inst.params.solution
  if (s === 'nutrient' || s === 'ph-down' || s === 'ph-up' || s === 'water') return s
  const name = `${inst.id} ${inst.label}`.toLowerCase()
  if (/ph.?down/.test(name)) return 'ph-down'
  if (/ph.?up/.test(name)) return 'ph-up'
  if (/water|top.?up/.test(name)) return 'water'
  return 'nutrient'
}

/** Reference ET for a zone this hour, mm/h. Indoors, lights drive it. */
export function zoneEt0MmH(z: ZoneState, outdoor: WeatherNow): number {
  if (z.zone.environment === 'outdoor') return outdoor.et0MmH
  const radW = z.ppfd / 3
  const es = satVp(z.tempC)
  const delta = (4098 * es) / (z.tempC + 237.3) ** 2
  const rad = (1.26 * (delta / (delta + 0.066)) * 0.6 * radW * 0.0036) / 2.45
  return Math.max(0, rad + 0.02 * vpd(z.tempC, z.rhPct))
}

function zoneTranspirationLph(w: World, z: ZoneState): number {
  let total = 0
  for (const ps of w.plants) {
    if (ps.zoneId !== z.id || ps.stage === 'dead' || ps.stage === 'not-planted') continue
    const cover = coverOf(ps)
    total += zoneEt0MmH(z, w.outdoor) * kcOf(ps.plant, ps.devDays) * cover * (ps.plant.spacingCm / 100) ** 2
  }
  return total
}

function bedCover(w: World, bedId: string): number {
  const b = w.beds.get(bedId)
  if (!b) return 0
  let area = 0
  for (const ps of w.plants) {
    if (ps.bedId !== bedId || ps.stage === 'dead' || ps.stage === 'not-planted') continue
    area += coverOf(ps) * (ps.plant.spacingCm / 100) ** 2
  }
  return clamp01(area / b.areaM2)
}

/** Fraction of a plant's ground area its canopy covers (Beer–Lambert on leaf area index). */
export function coverOf(ps: PlantState): number {
  const area = (ps.plant.spacingCm / 100) ** 2
  const lai = (COEF.leafAreaPerG * ps.biomassG) / area
  return 1 - Math.exp(-COEF.extinction * lai)
}

export const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
export const clamp = (lo: number, hi: number, x: number) => Math.max(lo, Math.min(hi, x))

/** Soil moisture as a capacitive probe reports it: 0 % in air, 100 % in water (saturated medium ≈ 100 %). */
export const moisturePct = (b: BedState) => clamp(0, 100, (b.waterL / b.satL) * 100)

export { dayLengthH }
