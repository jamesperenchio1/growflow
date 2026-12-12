import { OpenCodeProvider, runDesign, type StageEvent } from '@rootwire/ai'
import { z } from 'zod'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
/** Vercel Hobby caps functions at 300 s; the harness stops starting new work well before that */
export const maxDuration = 300

const Body = z.object({
  goal: z.string().trim().min(3).max(2000),
  fast: z.boolean().default(false),
})

/**
 * POST { goal } → text/event-stream of stage events, then one `result` event with the
 * design. Each event is a JSON line after `data: `.
 */
export async function POST(req: Request) {
  if (!process.env.OPENCODE_API_KEY) return Response.json({ error: 'AI is not configured' }, { status: 503 })
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Describe what you want to grow.' }, { status: 400 })
  const { goal, fast } = parsed.data

  const enc = new TextEncoder()
  const stream = new ReadableStream({
    async start(ctl) {
      const send = (type: string, data: unknown) => {
        try {
          ctl.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`))
        } catch {
          // client went away
        }
      }
      const heartbeat = setInterval(() => send('ping', {}), 15_000)
      try {
        const r = await runDesign(goal, {
          provider: new OpenCodeProvider(),
          fast,
          // leave room for one in-flight model call (longer when reasoning is on)
          timeBudgetMs: (maxDuration - (fast ? 60 : 130)) * 1000,
          signal: req.signal,
          onEvent: (e: StageEvent) => send('stage', e),
        })
        const best = r.best
        send('result', {
          ok: r.ok,
          reason: r.reason,
          costUsd: r.usage.costUsd,
          spec: best?.spec,
          project: best?.project,
          notes: best?.notes,
          critiques: best?.evaluation.critiques,
          report: best?.evaluation.report && {
            days: best.evaluation.report.days,
            yieldG: best.evaluation.report.yieldG,
            waterL: best.evaluation.report.waterL,
            energyKWh: best.evaluation.report.energyKWh,
            deaths: best.evaluation.report.deaths,
            advice: best.evaluation.report.advice,
          },
        })
      } catch (e) {
        send('error', { message: e instanceof Error ? e.message : 'Design failed' })
      } finally {
        clearInterval(heartbeat)
        ctl.close()
      }
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  })
}
