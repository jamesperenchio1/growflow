import { z } from 'zod'
import { IR_VERSION, Project, type ProjectInput } from './schema'

export { fixtures } from './fixtures'
export * from './schema'

export type ParseResult =
  | { ok: true; project: Project }
  | { ok: false; error: string; issues: z.core.$ZodIssue[] }

type Migration = (doc: Record<string, unknown>) => Record<string, unknown>

/** schemaVersion N → N+1. Add an entry whenever IR_VERSION is bumped. */
const migrations: Record<number, Migration> = {
  0: (doc) => ({ ...doc, schemaVersion: 1, units: doc.units ?? 'metric' }),
}

export function migrate(input: unknown): unknown {
  if (typeof input !== 'object' || input === null) return input
  let doc = input as Record<string, unknown>
  let v = typeof doc.schemaVersion === 'number' ? doc.schemaVersion : 0
  if (v > IR_VERSION) throw new Error(`Project schema v${v} is newer than this app (v${IR_VERSION}).`)
  while (v < IR_VERSION) {
    const step = migrations[v]
    if (!step) throw new Error(`No migration from schema v${v}`)
    doc = step(doc)
    v++
  }
  return doc
}

/** Parse untrusted input (file, database, LLM output) into a Project with readable errors. */
export function parseProject(input: unknown): ParseResult {
  let migrated: unknown
  try {
    migrated = migrate(input)
  } catch (e) {
    return { ok: false, error: (e as Error).message, issues: [] }
  }
  const r = Project.safeParse(migrated)
  if (r.success) return { ok: true, project: r.data }
  return { ok: false, error: z.prettifyError(r.error), issues: r.error.issues }
}

let counter = 0
/** Short, URL-safe, sortable-enough id. */
export function newId(prefix = 'n'): string {
  counter = (counter + 1) % 1296
  const t = Date.now().toString(36)
  const r = Math.floor(Math.random() * 36 ** 4)
    .toString(36)
    .padStart(4, '0')
  return `${prefix}_${t}${counter.toString(36).padStart(2, '0')}${r}`
}

export function createProject(name: string, partial: Partial<ProjectInput> = {}): Project {
  const now = new Date().toISOString()
  return Project.parse({
    schemaVersion: IR_VERSION,
    id: newId('prj'),
    name,
    createdAt: now,
    updatedAt: now,
    site: {},
    hardware: {},
    program: {},
    ...partial,
  })
}

/** JSON Schema for the whole project, used for LLM structured output and external tools. */
export function projectJsonSchema() {
  return z.toJSONSchema(Project, { io: 'input', unrepresentable: 'any' })
}

/** Every zone in a project, flattened, with its structure. */
export function allZones(p: Project) {
  return p.site.structures.flatMap((s) => s.zones.map((z) => ({ structure: s, zone: z })))
}

/** Every planted slot, flattened. */
export function allPlantings(p: Project) {
  return allZones(p).flatMap(({ structure, zone }) =>
    zone.beds.flatMap((bed) =>
      bed.slots.flatMap((slot) => (slot.plant ? [{ structure, zone, bed, slot, plant: slot.plant }] : [])),
    ),
  )
}
