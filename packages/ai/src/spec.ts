import { boards, growingMedia, growingMethods, parts, plants } from '@rootwire/catalog'
import { StructureKind, ZoneEnvironment } from '@rootwire/ir'
import { z } from 'zod'

/**
 * What the model writes. It is deliberately high level: parts, plants, places and rules.
 * Pins, wires, drivers, supplies and failsafes are filled in deterministically.
 */

export const designableParts = parts.filter((p) =>
  ['sensor', 'actuator', 'display', 'comms'].includes(p.category),
)
export const codegenBoards = boards.filter((b) => b.codegen)

const enumOf = (ids: string[]) => z.enum(ids as [string, ...string[]])

export const PartId = enumOf(designableParts.map((p) => p.id))
export const BoardId = enumOf(codegenBoards.map((b) => b.id))
export const PlantId = enumOf(plants.map((p) => p.id))
export const MethodId = enumOf(growingMethods.map((m) => m.id))
export const MediumId = enumOf(growingMedia.map((m) => m.id))

const key = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/, 'use a short camelCase key like soil1 or mainPump')

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time as HH:MM')
const Cmp = z.enum(['<', '<=', '>', '>='])
const SensorRef = z.object({ device: key, channel: z.string() })

const base = {
  name: z.string().default(''),
  guards: z.array(z.object({ sensor: SensorRef, op: Cmp, value: z.number() })).default([]),
}

export const SpecRule = z.discriminatedUnion('kind', [
  z.object({
    ...base,
    kind: z.literal('schedule'),
    device: key,
    windows: z.array(z.object({ on: hhmm, off: hhmm })).min(1),
    level: z.number().min(0).max(1).default(1),
  }),
  z.object({
    ...base,
    kind: z.literal('interval'),
    device: key,
    everyMin: z.number().positive(),
    runS: z.number().positive(),
  }),
  z.object({
    ...base,
    kind: z.literal('threshold'),
    sensor: SensorRef,
    op: Cmp,
    value: z.number(),
    device: key,
    runS: z.number().positive(),
    cooldownMin: z.number().min(0).default(10),
  }),
  z.object({
    ...base,
    kind: z.literal('band'),
    sensor: SensorRef,
    low: z.number(),
    high: z.number(),
    device: key,
    mode: z.enum(['raise', 'lower']),
  }),
  z.object({
    ...base,
    kind: z.literal('dose'),
    sensor: SensorRef,
    target: z.number(),
    tolerance: z.number().positive(),
    direction: z.enum(['raise', 'lower']),
    device: key,
    doseS: z.number().positive(),
    mixMin: z.number().positive().default(15),
  }),
  z.object({
    ...base,
    kind: z.literal('pid'),
    sensor: SensorRef,
    setpoint: z.number(),
    device: key,
    kp: z.number(),
    ki: z.number().default(0),
    kd: z.number().default(0),
    reverse: z.boolean().default(false),
  }),
])

export const SpecZone = z.object({
  key,
  name: z.string(),
  methodId: MethodId,
  mediumId: MediumId.optional(),
  environment: ZoneEnvironment.optional(),
  plants: z.array(z.object({ plantId: PlantId, count: z.number().int().min(1).max(5000) })).min(1),
  /** litres; defaults from the method when it needs a reservoir */
  reservoirL: z.number().positive().optional(),
  /** how often the grower refills the tank/reservoir by hand (days); omit = never */
  refillDays: z.number().positive().max(60).optional(),
})

export const SpecDevice = z.object({
  key,
  partId: PartId,
  zone: key.optional(),
  /** what it is for, in a few words */
  purpose: z.string().default(''),
  /** sensor/actuator in the zone's nutrient reservoir rather than the air/bed */
  inReservoir: z.boolean().default(false),
  /** place it at this plant (soil probe in that plant's bed, valve feeding only that bed) */
  near: PlantId.optional(),
  /** drive with PWM (fan speed, dimming) */
  pwm: z.boolean().default(false),
  /** for dosing pumps: which solution */
  solution: z.enum(['nutrient', 'ph-up', 'ph-down', 'water']).optional(),
})

export const DesignSpec = z.object({
  name: z.string().min(1).max(80),
  summary: z.string().max(400).default(''),
  location: z
    .object({
      name: z.string().optional(),
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      timezone: z.string().default('UTC'),
    })
    .optional(),
  mainsV: z
    .union([z.literal(120), z.literal(230), z.literal(240), z.literal(220), z.literal(100)])
    .default(230),
  boardId: BoardId,
  site: z.object({
    kind: StructureKind,
    environment: ZoneEnvironment,
    widthM: z.number().positive().max(1000),
    depthM: z.number().positive().max(1000),
  }),
  /** ISO date for planting; defaults to a sensible season start */
  plantedAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  zones: z.array(SpecZone).min(1).max(12),
  devices: z.array(SpecDevice).max(40),
  rules: z.array(SpecRule).max(40),
})

export type DesignSpec = z.infer<typeof DesignSpec>
export type DesignSpecInput = z.input<typeof DesignSpec>
export type SpecRule = z.infer<typeof SpecRule>

/** JSON Schema of the spec, for the prompt. */
export function specJsonSchema(): string {
  return JSON.stringify(z.toJSONSchema(DesignSpec, { io: 'input', unrepresentable: 'any' }))
}

/** Readable list of Zod issues for a repair prompt. */
export function formatIssues(err: z.ZodError, max = 25): string[] {
  return err.issues.slice(0, max).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
}
