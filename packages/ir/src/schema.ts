import { z } from 'zod'

/**
 * Grow Program IR, the single contract shared by the UI, simulator, code generator and AI.
 * Catalog references (boardId, partId, plantId, methodId, mediumId) are plain strings here;
 * `@rootwire/sim` checks them against the catalog.
 */

export const IR_VERSION = 1 as const

const id = z.string().min(1).max(64)
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24h HH:MM')
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')

export const Vec2 = z.object({ x: z.number(), y: z.number() })
export const Rect = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
  z: z.number().default(0),
})

// ---------- Site ----------

export const Location = z.object({
  name: z.string().optional(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  elevationM: z.number().optional(),
  timezone: z.string().default('UTC'),
})

export const Mains = z.object({
  voltage: z.union([z.literal(100), z.literal(120), z.literal(220), z.literal(230), z.literal(240)]),
  hz: z.union([z.literal(50), z.literal(60)]),
})

export const PlantRef = z.object({
  plantId: id,
  cultivar: z.string().optional(),
  plantedAt: isoDate,
})

export const Slot = z.object({
  id,
  /** position in metres relative to the bed origin */
  x: z.number(),
  y: z.number(),
  plant: PlantRef.optional(),
})

export const BedKind = z.enum([
  'pot',
  'grow-bag',
  'raised-bed',
  'row',
  'tray',
  'nft-channel',
  'dwc-bucket',
  'dutch-bucket',
  'tower',
  'raft',
  'rack-tier',
  'media-bed',
])

export const Bed = z.object({
  id,
  name: z.string().default(''),
  kind: BedKind,
  /** metres, in structure coordinates */
  rect: Rect,
  /** growing-medium volume in litres (soil, coco…); omitted for water culture */
  volumeL: z.number().positive().optional(),
  slots: z.array(Slot).default([]),
})

export const ZoneEnvironment = z.enum(['outdoor', 'covered', 'indoor'])

export const Zone = z.object({
  id,
  name: z.string(),
  methodId: id,
  mediumId: id.optional(),
  environment: ZoneEnvironment,
  reservoirId: id.optional(),
  recipeId: id.optional(),
  beds: z.array(Bed).default([]),
})

export const StructureKind = z.enum([
  'balcony',
  'backyard',
  'indoor-room',
  'grow-tent',
  'greenhouse',
  'tunnel',
  'field',
  'vertical-farm',
  'container-farm',
])

export const Structure = z.object({
  id,
  name: z.string(),
  kind: StructureKind,
  /** metres, site coordinates */
  footprint: Rect,
  zones: z.array(Zone).default([]),
})

export const Reservoir = z.object({
  id,
  name: z.string().default('Reservoir'),
  volumeL: z.number().positive(),
  /** the grower tops it up to full every N days; omit for no manual refills */
  refillDays: z.number().positive().optional(),
  /** starting nutrient solution */
  initial: z
    .object({ ec: z.number().min(0).default(1.2), ph: z.number().min(0).max(14).default(6.0) })
    .default({ ec: 1.2, ph: 6.0 }),
})

export const Site = z.object({
  location: Location.optional(),
  mains: Mains.default({ voltage: 230, hz: 50 }),
  structures: z.array(Structure).default([]),
  reservoirs: z.array(Reservoir).default([]),
})

// ---------- Hardware ----------

export const PinRef = z.object({
  /** id of a controller or part instance */
  node: id,
  /** pin name as defined in the catalog */
  pin: z.string().min(1),
})

export const Wire = z.object({
  id,
  from: PinRef,
  to: PinRef,
  color: z.string().default('#1A8CFF'),
  waypoints: z.array(Vec2).default([]),
})

export const Controller = z.object({
  id,
  boardId: id,
  label: z.string().default(''),
  position: Vec2.default({ x: 0, y: 0 }),
})

export const Binding = z.object({
  zoneId: id.optional(),
  bedId: id.optional(),
  reservoirId: id.optional(),
})

export const PartInstance = z.object({
  id,
  partId: id,
  label: z.string().default(''),
  position: Vec2.default({ x: 0, y: 0 }),
  rotation: z.number().default(0),
  /** which physical thing this part senses or drives */
  binding: Binding.default({}),
  /** part-specific parameters, e.g. pump flow, I2C address override */
  params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).default({}),
})

export const Hardware = z.object({
  controllers: z.array(Controller).default([]),
  parts: z.array(PartInstance).default([]),
  wires: z.array(Wire).default([]),
})

// ---------- Program ----------

/** A sensor reading or actuator output: a part instance plus a channel from the catalog. */
export const Signal = z.object({ partId: id, channel: z.string().min(1) })

export const Comparator = z.enum(['<', '<=', '>', '>='])

export const Guard = z.object({
  signal: Signal,
  op: Comparator,
  value: z.number(),
})

const ruleBase = {
  id,
  name: z.string().default(''),
  enabled: z.boolean().default(true),
  /** extra conditions that must all hold for the rule to act */
  guards: z.array(Guard).default([]),
}

export const ScheduleRule = z.object({
  ...ruleBase,
  kind: z.literal('schedule'),
  actuator: Signal,
  windows: z.array(z.object({ on: hhmm, off: hhmm })).min(1),
  /** 0..1 output while on (PWM/dimmable); 1 for plain switching */
  level: z.number().min(0).max(1).default(1),
})

export const IntervalRule = z.object({
  ...ruleBase,
  kind: z.literal('interval'),
  actuator: Signal,
  everyMin: z.number().positive(),
  runS: z.number().positive(),
})

export const ThresholdRule = z.object({
  ...ruleBase,
  kind: z.literal('threshold'),
  sensor: Signal,
  op: Comparator,
  value: z.number(),
  actuator: Signal,
  runS: z.number().positive(),
  cooldownMin: z.number().min(0).default(10),
})

export const BandRule = z.object({
  ...ruleBase,
  kind: z.literal('band'),
  sensor: Signal,
  low: z.number(),
  high: z.number(),
  actuator: Signal,
  /** raise: on below low until high (heater, humidifier, pump). lower: on above high until low (fan, cooler). */
  mode: z.enum(['raise', 'lower']),
})

export const DoseRule = z.object({
  ...ruleBase,
  kind: z.literal('dose'),
  sensor: Signal,
  target: z.number(),
  tolerance: z.number().positive(),
  /** raise = dose when below target (nutrient A/B, pH up); lower = dose when above (pH down, top-up water) */
  direction: z.enum(['raise', 'lower']),
  actuator: Signal,
  doseS: z.number().positive(),
  mixMin: z.number().positive().default(15),
})

export const PidRule = z.object({
  ...ruleBase,
  kind: z.literal('pid'),
  sensor: Signal,
  setpoint: z.number(),
  actuator: Signal,
  kp: z.number(),
  ki: z.number().default(0),
  kd: z.number().default(0),
  /** reverse = output up when reading is above setpoint (cooling) */
  reverse: z.boolean().default(false),
})

export const Rule = z.discriminatedUnion('kind', [
  ScheduleRule,
  IntervalRule,
  ThresholdRule,
  BandRule,
  DoseRule,
  PidRule,
])

export const Failsafe = z.discriminatedUnion('kind', [
  z.object({ id, kind: z.literal('max-run'), actuator: Signal, maxS: z.number().positive() }),
  z.object({
    id,
    kind: z.literal('interlock'),
    when: Guard,
    /** actuators forced off while `when` holds */
    forceOff: z.array(Signal).min(1),
  }),
  z.object({
    id,
    kind: z.literal('sensor-fault'),
    sensor: Signal,
    /** readings outside this range count as a fault */
    validMin: z.number(),
    validMax: z.number(),
    forceOff: z.array(Signal).default([]),
  }),
  z.object({ id, kind: z.literal('watchdog'), controllerId: id, timeoutS: z.number().positive().default(8) }),
])

export const StageSetpoints = z.object({
  tempDayC: z.number().optional(),
  tempNightC: z.number().optional(),
  rhPct: z.number().optional(),
  vpdKpa: z.number().optional(),
  ec: z.number().optional(),
  ph: z.number().optional(),
  dli: z.number().optional(),
  photoperiodH: z.number().min(0).max(24).optional(),
  soilMoisturePct: z.number().optional(),
})

export const Recipe = z.object({
  id,
  name: z.string(),
  plantId: id,
  stages: z
    .array(z.object({ stage: z.string(), days: z.number().positive(), setpoints: StageSetpoints }))
    .min(1),
})

export const Program = z.object({
  rules: z.array(Rule).default([]),
  failsafes: z.array(Failsafe).default([]),
  recipes: z.array(Recipe).default([]),
})

// ---------- Project ----------

export const Project = z.object({
  schemaVersion: z.literal(IR_VERSION),
  id,
  name: z.string().min(1),
  units: z.enum(['metric', 'imperial']).default('metric'),
  createdAt: z.string(),
  updatedAt: z.string(),
  site: Site,
  hardware: Hardware,
  program: Program,
})

export type Vec2 = z.infer<typeof Vec2>
export type Rect = z.infer<typeof Rect>
export type Location = z.infer<typeof Location>
export type Slot = z.infer<typeof Slot>
export type Bed = z.infer<typeof Bed>
export type BedKind = z.infer<typeof BedKind>
export type Zone = z.infer<typeof Zone>
export type Structure = z.infer<typeof Structure>
export type StructureKind = z.infer<typeof StructureKind>
export type Reservoir = z.infer<typeof Reservoir>
export type Site = z.infer<typeof Site>
export type PinRef = z.infer<typeof PinRef>
export type Wire = z.infer<typeof Wire>
export type Controller = z.infer<typeof Controller>
export type PartInstance = z.infer<typeof PartInstance>
export type Hardware = z.infer<typeof Hardware>
export type Signal = z.infer<typeof Signal>
export type Comparator = z.infer<typeof Comparator>
export type Guard = z.infer<typeof Guard>
export type Rule = z.infer<typeof Rule>
export type RuleKind = Rule['kind']
export type Failsafe = z.infer<typeof Failsafe>
export type Recipe = z.infer<typeof Recipe>
export type Program = z.infer<typeof Program>
export type Project = z.infer<typeof Project>
export type ProjectInput = z.input<typeof Project>
