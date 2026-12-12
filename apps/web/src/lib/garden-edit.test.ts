import { getPlant } from '@rootwire/catalog'
import { fixtures, Project, parseProject } from '@rootwire/ir'
import { seasonReport } from '@rootwire/sim'
import { describe, expect, it } from 'vitest'
import { addBed, addZone, allIds, clampBed, deleteZone, fillBed, setZoneMethod } from './garden-edit'

const load = () => {
  const r = parseProject(structuredClone(fixtures.backyardBeds))
  if (!r.ok) throw new Error('fixture')
  return r.project
}

function must<T>(x: T | undefined): T {
  if (x === undefined) throw new Error('missing')
  return x
}
const site = (p: ReturnType<typeof load>) => must(p.site.structures[0])
const firstBed = (p: ReturnType<typeof load>) => must(site(p).zones[0]?.beds[0])

describe('garden editing', () => {
  it('fills a bed on a spacing grid inside the bed', () => {
    const p = load()
    const bed = firstBed(p)
    bed.rect.w = 1.2
    bed.rect.h = 0.8
    fillBed(bed, 'lettuce', '2026-04-01', allIds(p))
    const sp = (getPlant('lettuce')?.spacingCm ?? 25) / 100
    expect(bed.slots.length).toBe(Math.floor(1.2 / sp + 1e-6) * Math.floor(0.8 / sp + 1e-6))
    for (const s of bed.slots) {
      expect(s.x).toBeGreaterThan(0)
      expect(s.x).toBeLessThan(1.2)
      expect(s.y).toBeLessThan(0.8)
    }
  })

  it('adds a hydro zone with its own tank and a free-standing bed, and the project stays valid', () => {
    const p = load()
    const st = site(p)
    const z = addZone(p, st, 'dwc')
    expect(z.reservoirId).toBeDefined()
    expect(p.site.reservoirs.some((r) => r.id === z.reservoirId)).toBe(true)
    expect(must(z.beds[0]).kind).toBe('dwc-bucket')
    addBed(p, st, z)
    expect(Project.safeParse(p).success).toBe(true)
    const ids = [...allIds(p)]
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('switching to soil keeps the tank as plain water; delete removes the tank and unbinds parts', () => {
    const p = load()
    const st = site(p)
    const z = addZone(p, st, 'nft')
    setZoneMethod(p, st, z, 'raised-bed')
    expect(must(z.beds[0]).kind).toBe('raised-bed')
    expect(p.site.reservoirs.find((r) => r.id === z.reservoirId)?.initial.ec).toBe(0)
    const rid = z.reservoirId
    must(p.hardware.parts[0]).binding = { zoneId: z.id }
    deleteZone(p, st, z.id)
    expect(p.site.reservoirs.some((r) => r.id === rid)).toBe(false)
    expect(must(p.hardware.parts[0]).binding).toEqual({})
  })

  it('clamps a dragged bed into the footprint and the edited garden still simulates', () => {
    const p = load()
    const st = site(p)
    const bed = firstBed(p)
    bed.rect.x = -3
    bed.rect.y = st.footprint.h + 5
    clampBed(st, bed)
    expect(bed.rect.x).toBe(0)
    expect(bed.rect.y + bed.rect.h).toBeLessThanOrEqual(st.footprint.h + 1e-9)
    const z = addZone(p, st, 'soil-container')
    fillBed(must(z.beds[0]), 'basil', '2026-04-01', allIds(p))
    const r = seasonReport(p, 30, { seed: 1 })
    expect(r.days).toBe(30)
  })
})
