import type { PartInstance, Project } from '@rootwire/ir'
import type { ResolvedSignal } from './signals'
import { moisturePct, type World } from './world'

/** True physical value a sensor channel sees, before noise and faults. NaN if it measures nothing bound. */
export function trueValue(
  p: Project,
  w: World,
  inst: PartInstance,
  sig: ResolvedSignal,
  flowLpm: Map<string, number>,
): number {
  const b = inst.binding
  const zoneId = b.zoneId ?? (b.bedId ? w.beds.get(b.bedId)?.zoneId : undefined)
  const zone = zoneId ? w.zones.get(zoneId) : [...w.zones.values()][0]
  const resId = b.reservoirId ?? zone?.zone.reservoirId
  const res = resId ? w.reservoirs.get(resId) : undefined
  const bedId = b.bedId ?? zone?.zone.beds[0]?.id
  const bed = bedId ? w.beds.get(bedId) : undefined
  const ch = sig.channel.name
  switch (ch) {
    case 'moisture':
      return bed ? moisturePct(bed) : Number.NaN
    case 'temperature':
      if (b.reservoirId && res) return res.tempC
      return zone?.tempC ?? w.outdoor.tempC
    case 'humidity':
      return zone?.rhPct ?? w.outdoor.rhPct
    case 'co2':
      return zone?.co2Ppm ?? 420
    case 'pressure':
      return 1013
    case 'lux':
      // daylight ≈ 54 lx per µmol/m²/s; LEDs differ, close enough for control
      return (zone?.ppfd ?? 0) * 54
    case 'par':
      return zone?.ppfd ?? 0
    case 'ph':
      return res?.ph ?? Number.NaN
    case 'ec':
      return res?.ec ?? Number.NaN
    case 'flow':
      return flowLpm.get(zoneId ?? '') ?? 0
    case 'level': {
      if (!res) return Number.NaN
      const at = typeof inst.params.levelPct === 'number' ? inst.params.levelPct / 100 : 0.2
      return res.volumeL / res.capacityL > at ? 1 : 0
    }
    case 'distance': {
      if (!res) return Number.NaN
      const h = typeof inst.params.tankHeightCm === 'number' ? inst.params.tankHeightCm : 50
      return 20 + h * (1 - res.volumeL / res.capacityL)
    }
    default:
      void p
      return Number.NaN
  }
}

/** Measurement noise (1 σ) per unit, as typical datasheet repeatability. */
export function noiseSigma(unit: string, partId: string): number {
  if (partId.startsWith('atlas-ezo')) return unit === 'pH' ? 0.01 : unit === 'mS/cm' ? 0.01 : 0.05
  switch (unit) {
    case '%':
      return 0.8
    case '°C':
      return 0.1
    case '%RH':
      return 1
    case 'ppm':
      return 15
    case 'pH':
      return 0.05
    case 'mS/cm':
      return 0.03
    case 'lx':
      return 20
    case 'µmol/m²/s':
      return 3
    case 'cm':
      return 0.5
    default:
      return 0
  }
}
