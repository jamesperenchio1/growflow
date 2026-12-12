import { getMethod, getPart, getPlant, type Method } from '@rootwire/catalog'
import type { Bed, BedKind, PartInstance, Project, Rule, Signal, Zone } from '@rootwire/ir'
import { autoSafety, autowire } from '@rootwire/sim'
import type { DesignSpec, SpecRule } from './spec'

export interface BuildResult {
  project: Project
  /** device key → the signal that controls it */
  control: Record<string, Signal>
  notes: string[]
  /** spec mistakes the model must fix */
  problems: string[]
}

const HYDRO_BED: Record<string, BedKind> = {
  dwc: 'dwc-bucket',
  rdwc: 'dwc-bucket',
  kratky: 'tray',
  wick: 'tray',
  nft: 'nft-channel',
  'ebb-flow': 'media-bed',
  drip: 'grow-bag',
  'dutch-bucket': 'dutch-bucket',
  'deep-flow-raft': 'raft',
  'vertical-tower': 'tower',
  'vertical-rack': 'rack-tier',
  fodder: 'rack-tier',
  'aeroponics-lpa': 'tray',
  'aeroponics-hpa': 'tray',
  fogponics: 'tray',
  'aquaponics-media': 'media-bed',
  'aquaponics-nft': 'nft-channel',
  'aquaponics-raft': 'raft',
  'greenhouse-bench': 'tray',
}

const RESERVOIR_CHANNELS = new Set(['ph', 'ec', 'level', 'distance'])
const r2 = (x: number) => Math.round(x * 100) / 100

function defaultPlantDate(spec: DesignSpec, now: Date): string {
  const y = now.getUTCFullYear()
  if (spec.site.environment === 'indoor') return now.toISOString().slice(0, 10)
  const south = (spec.location?.lat ?? 40) < 0
  const tropics = Math.abs(spec.location?.lat ?? 40) < 20
  if (tropics) return now.toISOString().slice(0, 10)
  const md = south ? '10-01' : '04-15'
  const candidate = new Date(`${y}-${md}T00:00:00Z`)
  return `${candidate < now ? y + 1 : y}-${md}`
}

export interface BuildOptions {
  now?: Date
  id?: string
}

/** Turn a DesignSpec into a complete, wired, failsafe-protected project. Deterministic. */
export function buildProjectFromSpec(spec: DesignSpec, opts: BuildOptions = {}): BuildResult {
  const now = opts.now ?? new Date()
  const notes: string[] = []
  const problems: string[] = []
  const plantedAt = spec.plantedAt ?? defaultPlantDate(spec, now)
  const stamp = now.toISOString()

  // ---- site layout: zones are strips across the width ----
  const W = spec.site.widthM
  const D = spec.site.depthM
  const zoneW = W / spec.zones.length
  const zones: Zone[] = []
  const reservoirs: Project['site']['reservoirs'] = []
  const zoneByKey = new Map<string, { zone: Zone; method?: Method; reservoirId?: string }>()

  spec.zones.forEach((sz, zi) => {
    const method = getMethod(sz.methodId)
    const env = sz.environment ?? spec.site.environment
    const zoneId = `z${zi + 1}`
    const x0 = zi * zoneW
    const beds: Bed[] = []
    let reservoirId: string | undefined
    const wantsTank = spec.devices.some((d) => (d.zone ?? spec.zones[0]?.key) === sz.key && d.inReservoir)
    if (method?.needsReservoir) {
      reservoirId = `res${zi + 1}`
      const count = sz.plants.reduce((s, p) => s + p.count, 0)
      const volumeL = sz.reservoirL ?? Math.max(20, Math.round(count * (method.solutionLPerPlant ?? 4)))
      reservoirs.push({
        id: reservoirId,
        name: `${sz.name} reservoir`,
        volumeL,
        refillDays: sz.refillDays,
        initial: { ec: 1.2, ph: 6.0 },
      })
    } else if (sz.reservoirL || wantsTank) {
      // soil beds fed from a plain-water tank (balconies, no tap nearby)
      reservoirId = `res${zi + 1}`
      reservoirs.push({
        id: reservoirId,
        name: `${sz.name} water tank`,
        volumeL: sz.reservoirL ?? 40,
        refillDays: sz.refillDays ?? 7,
        initial: { ec: 0, ph: 7 },
      })
    }
    const hydro = !!method && method.family !== 'soil'
    const medium = sz.mediumId ?? method?.defaultMedium
    let slotSeq = 0
    let potIndex = 0
    let bedSeq = 0
    const bedId = () => `${zoneId}b${++bedSeq}`
    const slotId = () => `${zoneId}s${++slotSeq}`

    for (const pl of sz.plants) {
      const plant = getPlant(pl.plantId)
      if (!plant) continue
      if (method && !plant.methods.includes(method.id))
        problems.push(
          `${plant.common} is not usually grown with ${method.name}. Pick another method or plant.`,
        )
      const sp = plant.spacingCm / 100
      if (sz.methodId === 'soil-container') {
        // one pot per plant, sized by spacing and root depth
        const volumeL = Math.round(
          Math.min(60, Math.max(3, sp * sp * (plant.rootDepthCm / 100) * 1000 * 0.6)),
        )
        // pots share one grid across plant groups (0.6 m pitch max)
        const pitch = 0.6
        const perRow = Math.max(1, Math.floor(zoneW / pitch))
        for (let i = 0; i < pl.count; i++) {
          const k = potIndex++
          const c = k % perRow
          const r = Math.floor(k / perRow)
          const size = Math.max(0.2, Math.min(sp, 0.6))
          beds.push({
            id: bedId(),
            name: `${plant.common} pot ${i + 1}`,
            kind: 'pot',
            rect: {
              x: r2(x0 + c * Math.max(sp, 0.25)),
              y: r2(r * Math.max(sp, 0.25)),
              w: size,
              h: size,
              z: 0,
            },
            volumeL,
            slots: [{ id: slotId(), x: size / 2, y: size / 2, plant: { plantId: plant.id, plantedAt } }],
          })
        }
        continue
      }
      // one bed per plant group laid out as a grid at plant spacing
      const bedW = hydro ? Math.min(zoneW, 1.2) : Math.min(zoneW, 1.2)
      const perRow = Math.max(1, Math.floor(bedW / sp))
      const rows = Math.ceil(pl.count / perRow)
      const bedD = Math.max(sp, rows * sp)
      if (bedD > D * 1.01 * Math.max(1, Math.floor(zoneW / bedW)))
        notes.push(
          `${pl.count} ${plant.common} at ${plant.spacingCm} cm spacing do not fit; the bed is extended.`,
        )
      const kind: BedKind = hydro
        ? (HYDRO_BED[sz.methodId] ?? 'tray')
        : spec.site.kind === 'field'
          ? 'row'
          : 'raised-bed'
      const slots = []
      for (let i = 0; i < pl.count; i++)
        slots.push({
          id: slotId(),
          x: r2(sp / 2 + (i % perRow) * sp),
          y: r2(sp / 2 + Math.floor(i / perRow) * sp),
          plant: { plantId: plant.id, plantedAt },
        })
      const bed: Bed = {
        id: bedId(),
        name: `${plant.common}`,
        kind,
        rect: { x: r2(x0 + (zoneW - bedW) / 2), y: 0, w: r2(bedW), h: r2(bedD), z: 0 },
        slots,
      }
      if (!hydro || medium !== 'none') bed.volumeL = Math.round(bedW * bedD * (hydro ? 0.1 : 0.3) * 1000)
      if (
        hydro &&
        (method?.solutionLPerPlant ?? 0) > 0 &&
        !['drip', 'dutch-bucket', 'ebb-flow', 'aquaponics-media'].includes(sz.methodId)
      )
        delete bed.volumeL
      beds.push(bed)
    }
    const zone: Zone = {
      id: zoneId,
      name: sz.name,
      methodId: sz.methodId,
      mediumId: medium,
      environment: env,
      reservoirId,
      beds,
    }
    zones.push(zone)
    if (zoneByKey.has(sz.key)) problems.push(`Zone key "${sz.key}" is used twice.`)
    zoneByKey.set(sz.key, { zone, method, reservoirId })
  })

  // ---- devices ----
  const firstZone = spec.zones[0]?.key
  const parts: PartInstance[] = []
  const deviceKeys = new Set<string>()
  const soilCount = new Map<string, number>()
  for (const d of spec.devices) {
    if (deviceKeys.has(d.key)) {
      problems.push(`Device key "${d.key}" is used twice.`)
      continue
    }
    if (['mcu', 'mains', 'rcd'].includes(d.key) || /^psu\d/.test(d.key)) {
      problems.push(`Device key "${d.key}" is reserved; pick another.`)
      continue
    }
    deviceKeys.add(d.key)
    const part = getPart(d.partId)
    if (!part) continue
    const zk = d.zone ?? firstZone
    const z = zk ? zoneByKey.get(zk) : undefined
    if (d.zone && !z) problems.push(`Device ${d.key} refers to unknown zone "${d.zone}".`)
    const binding: PartInstance['binding'] = {}
    if (z) {
      binding.zoneId = z.zone.id
      const isWaterMover = part.physics.flowLpm !== undefined || part.physics.flowMlPerS !== undefined
      const chemistry =
        part.channels.some((c) => RESERVOIR_CHANNELS.has(c.name)) ||
        ((d.partId === 'ds18b20-probe' || d.partId === 'atlas-ezo-rtd') && !!z.reservoirId) ||
        part.id === 'air-pump-12v'
      if (z.reservoirId && (d.inReservoir || chemistry || isWaterMover)) binding.reservoirId = z.reservoirId
      else if (d.inReservoir) problems.push(`${d.key} is marked inReservoir but zone ${zk} has no reservoir.`)
      const soilSensor = part.channels.some((c) => c.name === 'moisture')
      const beds = z.zone.beds
      const nearBed = d.near
        ? beds.find((b) => b.slots.some((sl) => sl.plant?.plantId === d.near))
        : undefined
      if (d.near && !nearBed) problems.push(`${d.key}: no ${d.near} is planted in zone ${zk}.`)
      if (soilSensor && beds.length) {
        // spread probes over the beds so each plant group is measured
        const i = soilCount.get(z.zone.id) ?? 0
        soilCount.set(z.zone.id, i + 1)
        binding.bedId = (nearBed ?? beds[i % beds.length])?.id
      } else if (isWaterMover && nearBed && z.method?.family === 'soil') binding.bedId = nearBed.id
      // soil zones without a bed target: the pump/valve irrigates every bed (drip lines)
    }
    const params: PartInstance['params'] = {}
    if (d.solution) params.solution = d.solution
    parts.push({
      id: d.key,
      partId: d.partId,
      label: d.purpose ? d.purpose.slice(0, 40) : part.model,
      position: { x: 0, y: 0 },
      rotation: 0,
      binding,
      params,
    })
  }

  const project: Project = {
    schemaVersion: 1,
    id: opts.id ?? `p_${hash(JSON.stringify(spec)).toString(36)}`,
    name: spec.name,
    units: 'metric',
    createdAt: stamp,
    updatedAt: stamp,
    site: {
      location: spec.location
        ? {
            name: spec.location.name,
            lat: spec.location.lat,
            lon: spec.location.lon,
            timezone: spec.location.timezone,
          }
        : undefined,
      mains: { voltage: spec.mainsV, hz: spec.mainsV === 120 || spec.mainsV === 100 ? 60 : 50 },
      structures: [
        {
          id: 'st1',
          name: spec.name,
          kind: spec.site.kind,
          footprint: { x: 0, y: 0, w: W, h: D, z: 0 },
          zones,
        },
      ],
      reservoirs,
    },
    hardware: {
      controllers: [{ id: 'mcu', boardId: spec.boardId, label: 'Controller', position: { x: 0, y: 0 } }],
      parts,
      wires: [],
    },
    program: { rules: [], failsafes: [], recipes: [] },
  }

  // ---- wiring ----
  const pwm = spec.devices.filter((d) => d.pwm).map((d) => d.key)
  const wired = autowire(project, { pwm })
  notes.push(...wired.notes)
  problems.push(...wired.problems)
  const p = wired.project
  const control = wired.control

  // ---- rules ----
  const sensorOk = (ref: { device: string; channel: string }, where: string) => {
    const pi = p.hardware.parts.find((x) => x.id === ref.device)
    const part = pi ? getPart(pi.partId) : undefined
    if (!part) {
      problems.push(`${where}: unknown sensor device "${ref.device}".`)
      return false
    }
    const ch = part.channels.find((c) => c.name === ref.channel && c.direction === 'out')
    if (!ch) {
      const names = part.channels.filter((c) => c.direction === 'out').map((c) => c.name)
      problems.push(
        `${where}: ${ref.device} (${part.model}) has no "${ref.channel}" reading. It has: ${names.join(', ') || 'none'}.`,
      )
      return false
    }
    return true
  }
  spec.rules.forEach((sr, i) => {
    const where = `Rule ${i + 1} "${sr.name || sr.kind}"`
    const act = control[sr.device]
    if (!act) {
      const known = spec.devices.find((d) => d.key === sr.device)
      problems.push(
        known
          ? `${where}: ${sr.device} is not something a rule can switch (pick an actuator such as a pump, valve, light, fan or heater).`
          : `${where}: unknown device "${sr.device}".`,
      )
      return
    }
    const guards = sr.guards.filter((g) => sensorOk(g.sensor, where))
    const common = {
      id: `r${i + 1}`,
      name: sr.name,
      enabled: true,
      guards: guards.map((g) => ({
        signal: { partId: g.sensor.device, channel: g.sensor.channel },
        op: g.op,
        value: g.value,
      })),
      actuator: act,
    }
    const rule = toRule(sr, common, sensorOk, where)
    if (rule) p.program.rules.push(rule)
  })

  const safe = autoSafety(p, control)
  if (safe.added.length)
    notes.push(`${safe.added.length} failsafes added (max-run, sensor checks, watchdog).`)
  return { project: safe.project, control, notes, problems }
}

type Common = Pick<Rule, 'id' | 'name' | 'enabled' | 'guards'> & { actuator: Signal }

function toRule(
  sr: SpecRule,
  c: Common,
  sensorOk: (ref: { device: string; channel: string }, where: string) => boolean,
  where: string,
): Rule | undefined {
  const sig = (ref: { device: string; channel: string }) => ({ partId: ref.device, channel: ref.channel })
  switch (sr.kind) {
    case 'schedule':
      return { ...c, kind: 'schedule', windows: sr.windows, level: sr.level }
    case 'interval':
      return { ...c, kind: 'interval', everyMin: sr.everyMin, runS: sr.runS }
    case 'threshold':
      if (!sensorOk(sr.sensor, where)) return undefined
      return {
        ...c,
        kind: 'threshold',
        sensor: sig(sr.sensor),
        op: sr.op,
        value: sr.value,
        runS: sr.runS,
        cooldownMin: sr.cooldownMin,
      }
    case 'band':
      if (!sensorOk(sr.sensor, where)) return undefined
      return { ...c, kind: 'band', sensor: sig(sr.sensor), low: sr.low, high: sr.high, mode: sr.mode }
    case 'dose':
      if (!sensorOk(sr.sensor, where)) return undefined
      return {
        ...c,
        kind: 'dose',
        sensor: sig(sr.sensor),
        target: sr.target,
        tolerance: sr.tolerance,
        direction: sr.direction,
        doseS: sr.doseS,
        mixMin: sr.mixMin,
      }
    case 'pid':
      if (!sensorOk(sr.sensor, where)) return undefined
      return {
        ...c,
        kind: 'pid',
        sensor: sig(sr.sensor),
        setpoint: sr.setpoint,
        kp: sr.kp,
        ki: sr.ki,
        kd: sr.kd,
        reverse: sr.reverse,
      }
  }
}

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}
