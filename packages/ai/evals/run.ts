/**
 * Live eval on DeepSeek V4.1 Flash via OpenCode Go.
 *   pnpm --filter @rootwire/ai eval [count] [id]
 * Writes evals/results.json.
 */
import { writeFileSync } from 'node:fs'
import { OpenCodeProvider, runDesign } from '../src/index'
import { PROMPTS } from './prompts'

const n = Number(process.argv[2] ?? PROMPTS.length)
const only = process.argv[3]
const provider = new OpenCodeProvider()
const list = PROMPTS.filter((x) => !only || x.id === only).slice(0, n)

const runOne = async (p: (typeof PROMPTS)[number]) => {
  const t0 = Date.now()
  const r = await runDesign(p.goal, {
    provider,
    fast: process.env.RW_FAST === '1',
    onEvent: (e) =>
      console.log(
        (e.critiques?.length && !e.passed
          ? e.critiques
              .slice(0, 6)
              .map((c) => `      · ${c}\n`)
              .join('')
          : '') +
          `  [${p.id}] ${e.stage}${e.candidate !== undefined ? `#${e.candidate}` : ''}${e.round ? ` r${e.round}` : ''}: ${e.message}${e.score !== undefined ? ` (score ${e.score})` : ''} $${e.costUsd.toFixed(4)}`,
      ),
  })
  const row = {
    id: p.id,
    ok: r.ok,
    reason: r.reason,
    seconds: Math.round((Date.now() - t0) / 1000),
    costUsd: Number(r.usage.costUsd.toFixed(4)),
    calls: r.usage.calls,
    score: r.best?.evaluation.score,
    yieldG: r.best ? Math.round(r.best.evaluation.report?.yieldG ?? 0) : undefined,
    parts: r.best?.project.hardware.parts.length,
    critiques: r.best?.evaluation.critiques,
    spec: r.best?.spec,
  }
  console.log(`${p.id}: ${r.ok ? 'PASS' : 'FAIL'} in ${row.seconds}s, $${row.costUsd}, ${row.calls} calls`)
  return row
}

// a few at a time to stay polite with the gateway
const rows: Awaited<ReturnType<typeof runOne>>[] = []
for (let i = 0; i < list.length; i += 3) rows.push(...(await Promise.all(list.slice(i, i + 3).map(runOne))))

const pass = rows.filter((r) => r.ok).length
console.log(
  `\n${pass}/${rows.length} clean (${Math.round((100 * pass) / Math.max(1, rows.length))}%), total $${rows.reduce((s, r) => s + r.costUsd, 0).toFixed(3)}`,
)
writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify(rows, null, 2))
