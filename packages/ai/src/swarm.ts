import type { Project } from '@rootwire/ir'
import { z } from 'zod'
import { buildProjectFromSpec } from './build'
import { type Evaluation, evaluate } from './evaluate'
import { structured } from './json'
import {
  ANGLES,
  briefPrompt,
  catalogBrief,
  criticPrompt,
  designPrompt,
  repairPrompt,
  SYSTEM,
} from './prompts'
import { type ChatMessage, type ChatProvider, Metered, type Usage } from './provider'
import { DesignSpec, specJsonSchema } from './spec'

export type Stage = 'brief' | 'draft' | 'build' | 'judge' | 'repair' | 'review' | 'done' | 'failed'

export interface StageEvent {
  stage: Stage
  message: string
  candidate?: number
  round?: number
  score?: number
  passed?: boolean
  critiques?: string[]
  costUsd: number
}

export interface DesignRunOptions {
  provider: ChatProvider
  /** parallel first drafts (self-consistency); default 3 */
  candidates?: number
  /** repair rounds after the drafts; default 4 */
  maxRounds?: number
  /** reviewer passes once the design is clean; default 1 */
  reviews?: number
  /** hard spend ceiling per run in USD; default 0.25 */
  maxUsd?: number
  onEvent?: (e: StageEvent) => void
  signal?: AbortSignal
  now?: Date
  simDays?: number
  /** no model reasoning anywhere: much faster, somewhat less careful */
  fast?: boolean
  /** wall-clock budget in ms: no new repair round or review starts after it; the best result so far is returned */
  timeBudgetMs?: number
}

export interface Attempt {
  candidate: number
  round: number
  spec: DesignSpec
  project: Project
  evaluation: Evaluation
  notes: string[]
}

export interface DesignRunResult {
  ok: boolean
  /** honest summary of what is still wrong when ok is false */
  reason?: string
  best?: Attempt
  attempts: Attempt[]
  brief: string
  usage: Usage
  byStage: Record<string, Usage>
}

const Brief = z.record(z.string(), z.unknown())
const Review = z.object({ accept: z.boolean(), issues: z.array(z.string()).default([]) })

interface Lane {
  candidate: number
  convo: ChatMessage[]
  best?: Attempt
  stale: number
}

/**
 * The design harness. One cheap model, many deterministic checks:
 * brief → N drafts → build + judge each → repair the best with exact findings → review → done.
 * It only hands back a design the validators, the season simulation and the firmware
 * exporter all accept; otherwise it says what is still wrong.
 */
export async function runDesign(goal: string, opts: DesignRunOptions): Promise<DesignRunResult> {
  const llm = new Metered(opts.provider, undefined, opts.maxUsd ?? 0.25)
  const nCand = Math.max(1, Math.min(ANGLES.length, opts.candidates ?? 3))
  const maxRounds = opts.maxRounds ?? 4
  const deadline = Date.now() + (opts.timeBudgetMs ?? Number.POSITIVE_INFINITY)
  const outOfTime = () => Date.now() > deadline
  const attempts: Attempt[] = []
  const emit = (e: Omit<StageEvent, 'costUsd'>) => opts.onEvent?.({ ...e, costUsd: llm.usage.costUsd })
  const result = (r: Omit<DesignRunResult, 'usage' | 'byStage' | 'attempts'>): DesignRunResult => ({
    ...r,
    attempts,
    usage: llm.usage,
    byStage: llm.byTag,
  })

  // ---- 1. brief ----
  emit({ stage: 'brief', message: 'Understanding the goal' })
  let brief = '{}'
  try {
    const b = await structured(llm, Brief, [{ role: 'user', content: briefPrompt(goal) }], {
      tag: 'brief',
      thinking: false,
      temperature: 0.2,
      maxTokens: 1500,
      signal: opts.signal,
    })
    brief = JSON.stringify(b.value)
  } catch (e) {
    emit({ stage: 'brief', message: `Brief skipped: ${msg(e)}` })
  }

  const catalog = catalogBrief()
  const schema = specJsonSchema()

  const judge = (lane: Lane, spec: DesignSpec, round: number): Attempt => {
    emit({
      stage: 'build',
      message: 'Wiring, adding safety parts and failsafes',
      candidate: lane.candidate,
      round,
    })
    const built = buildProjectFromSpec(spec, { now: opts.now })
    emit({
      stage: 'judge',
      message: 'Checking circuit, program and simulating the season',
      candidate: lane.candidate,
      round,
    })
    const evaluation = evaluate(built.project, { buildProblems: built.problems, days: opts.simDays })
    const a: Attempt = {
      candidate: lane.candidate,
      round,
      spec,
      project: built.project,
      evaluation,
      notes: built.notes,
    }
    attempts.push(a)
    emit({
      stage: 'judge',
      message: evaluation.passed ? 'Clean' : `${evaluation.critiques.length} findings`,
      candidate: lane.candidate,
      round,
      score: evaluation.score,
      passed: evaluation.passed,
      critiques: evaluation.critiques,
    })
    if (!lane.best || evaluation.score < lane.best.evaluation.score) {
      lane.best = a
      lane.stale = 0
    } else lane.stale++
    return a
  }

  // ---- 2. drafts in parallel ----
  const lanes: Lane[] = Array.from({ length: nCand }, (_, i) => ({
    candidate: i,
    stale: 0,
    convo: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: designPrompt(goal, brief, ANGLES[i] as string, catalog, schema) },
    ],
  }))
  emit({ stage: 'draft', message: `Drafting ${nCand} designs` })
  await Promise.all(
    lanes.map(async (lane) => {
      try {
        const r = await structured(llm, DesignSpec, lane.convo, {
          tag: 'draft',
          thinking: !opts.fast,
          temperature: 0.3 + 0.25 * lane.candidate,
          signal: opts.signal,
        })
        lane.convo = r.messages
        judge(lane, r.value, 0)
      } catch (e) {
        emit({
          stage: 'draft',
          message: `Draft ${lane.candidate + 1} failed: ${msg(e)}`,
          candidate: lane.candidate,
        })
      }
    }),
  )
  const live = () =>
    lanes
      .filter((l) => l.best)
      .sort((a, b) => (a.best?.evaluation.score ?? 0) - (b.best?.evaluation.score ?? 0))
  if (!live().length) {
    emit({ stage: 'failed', message: 'No usable draft' })
    return result({ ok: false, reason: 'The model did not produce a usable design.', brief })
  }

  // ---- 3. repair loop on the best lane ----
  let round = 0
  while (round < maxRounds) {
    const ranked = live()
    const top = ranked[0] as Lane
    if (top.best?.evaluation.passed) break
    if (outOfTime()) {
      emit({ stage: 'repair', message: 'Out of time; keeping the best design so far' })
      break
    }
    // if the leader has stalled twice, give the runner-up a turn
    const lane = top.stale >= 2 && ranked[1] ? (ranked[1] as Lane) : top
    round++
    const findings = lane.best?.evaluation.critiques ?? []
    emit({ stage: 'repair', message: `Fixing ${findings.length} findings`, candidate: lane.candidate, round })
    // repair from the lane's best spec, not from a worse last attempt
    lane.convo.push({
      role: 'user',
      content: `Current best design:\n${JSON.stringify(lane.best?.spec)}\n\n${repairPrompt(findings, round)}`,
    })
    try {
      const r = await structured(llm, DesignSpec, lane.convo, {
        tag: 'repair',
        thinking: !opts.fast,
        temperature: 0.2,
        signal: opts.signal,
      })
      lane.convo = trim(r.messages)
      judge(lane, r.value, round)
    } catch (e) {
      lane.stale++
      emit({ stage: 'repair', message: `Repair failed: ${msg(e)}`, candidate: lane.candidate, round })
      if (isBudget(e)) break
    }
  }

  let best = live()[0]?.best as Attempt
  if (!best.evaluation.passed) {
    emit({
      stage: 'failed',
      message: 'Could not reach a clean design',
      score: best.evaluation.score,
      critiques: best.evaluation.critiques,
    })
    return result({
      ok: false,
      reason: `Still failing after ${round} repair rounds${outOfTime() ? ' (time limit)' : ''}: ${best.evaluation.critiques.slice(0, 5).join(' | ')}`,
      best,
      brief,
    })
  }

  // ---- 4. review: a fresh-eyes critic, then one more repair if it finds real issues ----
  for (let i = 0; i < (opts.reviews ?? 1) && !outOfTime(); i++) {
    emit({ stage: 'review', message: 'Reviewing like a grower and an electrician' })
    try {
      const r = await structured(
        llm,
        Review,
        [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `GOAL: ${goal}\n\n${criticPrompt(summarize(best))}` },
        ],
        { tag: 'review', thinking: !opts.fast, temperature: 0.1, maxTokens: 2000, signal: opts.signal },
      )
      if (r.value.accept || !r.value.issues.length) break
      const lane = lanes.find((l) => l.candidate === best.candidate) as Lane
      emit({
        stage: 'repair',
        message: `Reviewer asked for ${r.value.issues.length} changes`,
        candidate: lane.candidate,
        critiques: r.value.issues,
      })
      lane.convo.push({
        role: 'user',
        content: `Current best design:\n${JSON.stringify(best.spec)}\n\n${repairPrompt(
          r.value.issues.map((x) => `REVIEW: ${x}`),
          round + 1 + i,
        )}`,
      })
      const fixed = await structured(llm, DesignSpec, lane.convo, {
        tag: 'repair',
        thinking: !opts.fast,
        temperature: 0.2,
        signal: opts.signal,
      })
      lane.convo = trim(fixed.messages)
      const a = judge(lane, fixed.value, round + 1 + i)
      // keep the reviewed version only if it is still clean
      if (a.evaluation.passed) best = a
    } catch (e) {
      emit({ stage: 'review', message: `Review skipped: ${msg(e)}` })
      break
    }
  }

  emit({ stage: 'done', message: 'Design ready', score: best.evaluation.score, passed: true })
  return result({ ok: true, best, brief })
}

/** Keep the system prompt, the original request and the latest exchange to bound context size. */
function trim(m: ChatMessage[]): ChatMessage[] {
  if (m.length <= 6) return m
  return [m[0] as ChatMessage, m[1] as ChatMessage, ...m.slice(-2)]
}

function summarize(a: Attempt): string {
  const r = a.evaluation.report
  const lines = [
    `SPEC: ${JSON.stringify(a.spec)}`,
    `ADDED AUTOMATICALLY: ${a.notes.join(' ')}`,
    `FAILSAFES: ${a.project.program.failsafes.map((f) => f.kind).join(', ')}`,
  ]
  if (r)
    lines.push(
      `SEASON (${r.days} days from ${r.startDate}): yield ${Math.round(r.yieldG)} g, deaths ${r.deaths}, water ${Math.round(r.waterL)} L, energy ${r.energyKWh.toFixed(1)} kWh, min health ${r.plants.length ? Math.min(...r.plants.map((p) => p.healthMin)).toFixed(2) : 'n/a'}`,
      `ADVICE: ${r.advice.map((x) => x.message).join(' | ') || 'none'}`,
    )
  return lines.join('\n')
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const isBudget = (e: unknown) => msg(e).includes('budget')
