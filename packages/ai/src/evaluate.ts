import { cycleDays, getPart, getPlant } from '@rootwire/catalog'
import { exportProject } from '@rootwire/codegen'
import type { Project } from '@rootwire/ir'
import { type SeasonReport, seasonReport, type Validation, validate } from '@rootwire/sim'

export interface Evaluation {
  validation: Validation
  report?: SeasonReport
  exportOk: boolean
  exportReason?: string
  /** lower is better; 0 = clean, healthy, exportable */
  score: number
  /** true when there are no errors, no plant deaths and firmware exports */
  passed: boolean
  /** short, specific findings the model must address */
  critiques: string[]
}

export interface EvaluateOptions {
  /** simulated days (default: the crop cycle, capped at 150) */
  days?: number
  seed?: number
  /** problems found while building the project from the spec */
  buildProblems?: string[]
}

/** Deterministic judge: validators, a season simulation and a firmware export. */
export function evaluate(p: Project, opts: EvaluateOptions = {}): Evaluation {
  const validation = validate(p)
  const critiques: string[] = []
  const problems = opts.buildProblems ?? []
  for (const pr of problems) critiques.push(`BUILD: ${pr}`)
  for (const e of validation.errors)
    critiques.push(`ERROR ${e.code}: ${e.message}${e.fix ? ` Fix: ${e.fix}` : ''}`)
  for (const w of validation.warnings)
    if (!['rail-budget', 'psu-headroom'].includes(w.code)) critiques.push(`WARNING ${w.code}: ${w.message}`)

  let report: SeasonReport | undefined
  if (!validation.errors.some((e) => e.code === 'no-controller')) {
    const cycle = Math.max(
      30,
      ...p.site.structures.flatMap((s) =>
        s.zones.flatMap((z) =>
          z.beds.flatMap((b) =>
            b.slots.map((sl) =>
              sl.plant ? cycleDays(getPlant(sl.plant.plantId) ?? ({ stages: [] } as never)) : 0,
            ),
          ),
        ),
      ),
    )
    const days = opts.days ?? Math.min(150, cycle + 3)
    try {
      report = seasonReport(p, days, { seed: opts.seed ?? 1 })
    } catch (e) {
      critiques.push(`SIM: the simulation failed (${e instanceof Error ? e.message : String(e)}).`)
    }
  }
  if (report) {
    if (report.deaths) {
      critiques.push(`SIM: ${report.deaths} of ${report.plants.length} plants died in the season simulation.`)
      critiques.push(...deathDetails(p, report))
    }
    for (const a of report.advice) if (a.severity !== 'info') critiques.push(`SIM ${a.code}: ${a.message}`)
    critiques.push(...tankDetails(p, report))
  }

  let exportOk = false
  let exportReason: string | undefined
  if (!validation.exportBlocked && !validation.errors.length) {
    const ex = exportProject(p)
    exportOk = ex.ok
    if (!ex.ok) {
      exportReason = ex.reason
      critiques.push(`EXPORT: firmware export failed (${ex.reason}).`)
    }
  }

  const avgHealth = report?.plants.length
    ? report.plants.reduce((s, x) => s + x.healthMin, 0) / report.plants.length
    : 0
  const score =
    problems.length * 400 +
    validation.errors.length * 1000 +
    (validation.exportBlocked ? 2000 : 0) +
    validation.warnings.length * 25 +
    (report ? report.deaths * 300 + (1 - avgHealth) * 200 : 1000) +
    (report?.advice.filter((a) => a.severity === 'error').length ?? 0) * 150 +
    (report?.advice.filter((a) => a.severity === 'warning').length ?? 0) * 40 +
    (exportOk ? 0 : 500)
  const passed = !problems.length && !validation.errors.length && exportOk && !!report && report.deaths === 0
  return { validation, report, exportOk, exportReason, score: Math.round(score), passed, critiques }
}

/** Where plants died and whether anything waters or lights their bed, so the fix is obvious. */
function deathDetails(p: Project, r: SeasonReport): string[] {
  const out: string[] = []
  const dead = r.plants.filter((x) => x.stage === 'dead')
  const byZone = new Map<string, { zone: string; plants: Map<string, number> }>()
  for (const d of dead)
    for (const st of p.site.structures)
      for (const z of st.zones)
        for (const b of z.beds)
          if (b.slots.some((sl) => sl.id === d.slotId)) {
            const e = byZone.get(z.id) ?? { zone: z.name, plants: new Map() }
            const name = getPlant(d.plantId)?.common ?? d.plantId
            e.plants.set(name, (e.plants.get(name) ?? 0) + 1)
            byZone.set(z.id, e)
          }
  for (const [zid, e] of byZone) {
    const parts = p.hardware.parts.filter((x) => x.binding.zoneId === zid)
    const water = parts.filter((x) => {
      const cp = getPart(x.partId)
      return cp?.physics.flowLpm !== undefined
    })
    const list = [...e.plants].map(([n, c]) => `${c} ${n}`).join(', ')
    out.push(
      `SIM: died in zone "${e.zone}": ${list}. ${water.length ? `Water movers there: ${water.map((x) => x.id).join(', ')}; water more often/longer or lower the moisture trigger.` : 'Nothing waters this zone: add a pump or valve with a rule.'}`,
    )
  }
  return out
}

/** Tank sizing in numbers: how much the plants drink and how long the tank lasts. */
function tankDetails(p: Project, r: SeasonReport): string[] {
  const out: string[] = []
  for (const res of p.site.reservoirs) {
    const low = r.outOfRange[`${res.id}.level`] ?? 0
    if (low < 0.05) continue
    const zones = p.site.structures.flatMap((s) => s.zones).filter((z) => z.reservoirId === res.id)
    const slots = new Set(zones.flatMap((z) => z.beds.flatMap((b) => b.slots.map((s) => s.id))))
    const drunk = r.plants.filter((x) => slots.has(x.slotId)).reduce((s, x) => s + x.waterL, 0)
    const perDay = Math.max(drunk, r.waterL * (zones.length ? 1 : 0)) / Math.max(1, r.days)
    const lasts = perDay > 0 ? res.volumeL / perDay : Number.POSITIVE_INFINITY
    out.push(
      `SIM: ${res.name} (${res.volumeL} L) was low ${Math.round(low * 100)}% of the time. The plants drink about ${perDay.toFixed(1)} L/day, so it lasts ~${Math.round(lasts)} days. ${res.refillDays ? `It is refilled every ${res.refillDays} days: ` : 'It is never refilled: set refillDays (how often you top it up) and '}use reservoirL >= ${Math.ceil(perDay * (res.refillDays ?? 7) * 1.4)}, refill more often, or use a mains-fed valve (no tank) for soil.`,
    )
  }
  return out
}
