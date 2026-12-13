import { describe, expect, it } from 'vitest'
import {
  allPlantings,
  createProject,
  fixtures,
  migrate,
  newId,
  parseProject,
  projectJsonSchema,
} from './index'

describe('IR', () => {
  it.each(Object.entries(fixtures))('fixture %s parses and round-trips', (_name, fx) => {
    const r = parseProject(fx)
    if (!r.ok) throw new Error(r.error)
    const again = parseProject(JSON.parse(JSON.stringify(r.project)))
    expect(again.ok).toBe(true)
    if (again.ok) expect(again.project).toEqual(r.project)
  })

  it('rejects bad input with a readable error', () => {
    const bad = structuredClone(fixtures.balconyBasil) as Record<string, unknown>
    ;(bad.program as { rules: unknown[] }).rules.push({
      id: 'x',
      kind: 'schedule',
      actuator: { partId: 'a', channel: 'b' },
      windows: [{ on: '25:00', off: '06:00' }],
    })
    const r = parseProject(bad)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/HH:MM/)
  })

  it('rejects unknown rule kinds', () => {
    const bad = structuredClone(fixtures.balconyBasil) as Record<string, unknown>
    ;(bad.program as { rules: unknown[] }).rules.push({ id: 'x', kind: 'magic' })
    expect(parseProject(bad).ok).toBe(false)
  })

  it('migrates v0 documents', () => {
    const v0 = { ...structuredClone(fixtures.balconyBasil), schemaVersion: undefined, units: undefined }
    const m = migrate(v0) as { schemaVersion: number; units: string }
    expect(m.schemaVersion).toBe(1)
    expect(m.units).toBe('metric')
    expect(parseProject(v0).ok).toBe(true)
  })

  it('refuses documents from the future', () => {
    const r = parseProject({ ...fixtures.balconyBasil, schemaVersion: 99 })
    expect(r.ok).toBe(false)
  })

  it('creates empty projects and unique ids', () => {
    const p = createProject('Test')
    expect(p.site.structures).toEqual([])
    const ids = new Set(Array.from({ length: 500 }, () => newId()))
    expect(ids.size).toBe(500)
  })

  it('exports a JSON schema', () => {
    const s = projectJsonSchema() as { type?: string; properties?: Record<string, unknown> }
    expect(s.type).toBe('object')
    expect(s.properties).toHaveProperty('hardware')
  })

  it('flattens plantings', () => {
    const r = parseProject(fixtures.backyardBeds)
    if (!r.ok) throw new Error(r.error)
    expect(allPlantings(r.project).length).toBe(8 + 18)
  })
})
