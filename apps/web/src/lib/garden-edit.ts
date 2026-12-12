import { bedKindFor, getMethod, getPlant } from '@rootwire/catalog'
import type { Bed, BedKind, Project, Structure, Zone } from '@rootwire/ir'

const WATER = new Set(['hydroponic', 'aquaponic', 'aeroponic'])
const r2 = (x: number) => Math.round(x * 100) / 100
export const snap = (x: number, step = 0.05) => r2(Math.round(x / step) * step)

let seq = 0
/** short unique id with a readable prefix */
export function uid(prefix: string, taken: Set<string>): string {
  for (;;) {
    const id = `${prefix}${Date.now().toString(36).slice(-4)}${(seq++).toString(36)}`
    if (!taken.has(id)) return id
  }
}

export function allIds(p: Project): Set<string> {
  const ids = new Set<string>()
  for (const st of p.site.structures) {
    ids.add(st.id)
    for (const z of st.zones) {
      ids.add(z.id)
      for (const b of z.beds) {
        ids.add(b.id)
        for (const s of b.slots) ids.add(s.id)
      }
    }
  }
  for (const r of p.site.reservoirs) ids.add(r.id)
  return ids
}

/** Re-plant a bed: a grid of the plant at its spacing, centred in the bed. */
export function fillBed(bed: Bed, plantId: string | undefined, plantedAt: string, taken: Set<string>) {
  const plant = plantId ? getPlant(plantId) : undefined
  const sp = Math.max(0.05, (plant?.spacingCm ?? 25) / 100)
  const cols = Math.max(1, Math.floor(bed.rect.w / sp + 1e-6))
  const rows = Math.max(1, Math.floor(bed.rect.h / sp + 1e-6))
  const ox = (bed.rect.w - cols * sp) / 2 + sp / 2
  const oy = (bed.rect.h - rows * sp) / 2 + sp / 2
  bed.slots = []
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const id = uid('s', taken)
      taken.add(id)
      bed.slots.push({
        id,
        x: r2(ox + c * sp),
        y: r2(oy + r * sp),
        plant: plant ? { plantId: plant.id, plantedAt } : undefined,
      })
    }
  if (plant && bed.kind === 'pot') bed.slots = bed.slots.slice(0, 1)
}

/** Default bed size for a method. */
function bedSize(kind: BedKind): { w: number; h: number } {
  switch (kind) {
    case 'pot':
    case 'dwc-bucket':
    case 'dutch-bucket':
    case 'grow-bag':
      return { w: 0.4, h: 0.4 }
    case 'tower':
      return { w: 0.5, h: 0.5 }
    case 'nft-channel':
      return { w: 2, h: 0.1 }
    case 'row':
      return { w: 3, h: 0.6 }
    default:
      return { w: 1.2, h: 0.8 }
  }
}

/** Bounding box of a zone's beds (or undefined when empty). */
export function zoneBox(z: Zone) {
  if (!z.beds.length) return undefined
  const x = Math.min(...z.beds.map((b) => b.rect.x))
  const y = Math.min(...z.beds.map((b) => b.rect.y))
  const x2 = Math.max(...z.beds.map((b) => b.rect.x + b.rect.w))
  const y2 = Math.max(...z.beds.map((b) => b.rect.y + b.rect.h))
  return { x, y, w: x2 - x, h: y2 - y }
}

/** Find a free spot for a w×h rectangle inside the structure, scanning row by row. */
export function freeSpot(st: Structure, w: number, h: number, step = 0.1) {
  const rects = st.zones.flatMap((z) => z.beds.map((b) => b.rect))
  const gap = 0.05
  for (let y = 0; y + h <= st.footprint.h + 1e-6; y += step)
    for (let x = 0; x + w <= st.footprint.w + 1e-6; x += step) {
      const hit = rects.some(
        (r) => x < r.x + r.w + gap && x + w + gap > r.x && y < r.y + r.h + gap && y + h + gap > r.y,
      )
      if (!hit) return { x: r2(x), y: r2(y) }
    }
  return { x: 0, y: r2(st.footprint.h) }
}

export function addBed(p: Project, st: Structure, z: Zone, near?: { x: number; y: number }): Bed {
  const taken = allIds(p)
  const kind = bedKindFor(z.methodId, st.kind === 'field') as BedKind
  const { w, h } = bedSize(kind)
  const at = near ?? freeSpot(st, w, h)
  const method = getMethod(z.methodId)
  const bed: Bed = {
    id: uid('b', taken),
    name: '',
    kind,
    rect: { x: snap(at.x), y: snap(at.y), w, h, z: 0 },
    volumeL: WATER.has(method?.family ?? '') ? undefined : r2(w * h * 0.3 * 1000),
    slots: [],
  }
  taken.add(bed.id)
  fillBed(bed, undefined, '', taken)
  z.beds.push(bed)
  return bed
}

export function addZone(p: Project, st: Structure, methodId: string): Zone {
  const taken = allIds(p)
  const method = getMethod(methodId)
  const z: Zone = {
    id: uid('z', taken),
    name: `Zone ${st.zones.length + 1}`,
    methodId,
    mediumId: method?.defaultMedium,
    environment:
      st.kind === 'indoor-room' || st.kind === 'grow-tent'
        ? 'indoor'
        : st.kind === 'greenhouse' || st.kind === 'tunnel'
          ? 'covered'
          : 'outdoor',
    beds: [],
  }
  st.zones.push(z)
  if (method?.needsReservoir) {
    const rid = uid('r', taken)
    p.site.reservoirs.push({
      id: rid,
      name: `${z.name} tank`,
      volumeL: 40,
      refillDays: 7,
      initial: { ec: 1.2, ph: 6 },
    })
    z.reservoirId = rid
  }
  addBed(p, st, z)
  return z
}

/** Change a zone's method; bed kinds and the tank follow. */
export function setZoneMethod(p: Project, st: Structure, z: Zone, methodId: string) {
  const method = getMethod(methodId)
  z.methodId = methodId
  z.mediumId = method?.defaultMedium
  const kind = bedKindFor(methodId, st.kind === 'field') as BedKind
  for (const b of z.beds) {
    b.kind = kind
    if (WATER.has(method?.family ?? '')) b.volumeL = undefined
  }
  if (method?.needsReservoir && !z.reservoirId) {
    const rid = uid('r', allIds(p))
    p.site.reservoirs.push({
      id: rid,
      name: `${z.name} tank`,
      volumeL: 40,
      refillDays: 7,
      initial: { ec: 1.2, ph: 6 },
    })
    z.reservoirId = rid
  }
  if (z.reservoirId) {
    const r = p.site.reservoirs.find((x) => x.id === z.reservoirId)
    if (r) r.initial = method?.family === 'soil' ? { ec: 0, ph: 7 } : { ec: 1.2, ph: 6 }
  }
}

/** Remove a zone and any tank only it used; parts bound to it are unbound. */
export function deleteZone(p: Project, st: Structure, zoneId: string) {
  const z = st.zones.find((x) => x.id === zoneId)
  if (!z) return
  st.zones = st.zones.filter((x) => x.id !== zoneId)
  const bedIds = new Set(z.beds.map((b) => b.id))
  const stillUsed = p.site.structures.some((s) => s.zones.some((x) => x.reservoirId === z.reservoirId))
  if (z.reservoirId && !stillUsed) p.site.reservoirs = p.site.reservoirs.filter((r) => r.id !== z.reservoirId)
  unbind(
    p,
    (b) =>
      b.zoneId === zoneId ||
      (!!b.bedId && bedIds.has(b.bedId)) ||
      (!stillUsed && b.reservoirId === z.reservoirId),
  )
}

export function deleteBed(p: Project, z: Zone, bedId: string) {
  z.beds = z.beds.filter((b) => b.id !== bedId)
  unbind(p, (b) => b.bedId === bedId)
}

function unbind(p: Project, hit: (b: Project['hardware']['parts'][number]['binding']) => boolean) {
  for (const part of p.hardware.parts) if (hit(part.binding)) part.binding = {}
}

/** Keep a bed inside the structure footprint. */
export function clampBed(st: Structure, bed: Bed) {
  bed.rect.x = snap(Math.min(Math.max(0, bed.rect.x), Math.max(0, st.footprint.w - bed.rect.w)))
  bed.rect.y = snap(Math.min(Math.max(0, bed.rect.y), Math.max(0, st.footprint.h - bed.rect.h)))
}
