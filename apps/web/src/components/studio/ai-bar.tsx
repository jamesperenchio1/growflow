'use client'
import { SparkleIcon, StopIcon } from '@phosphor-icons/react'
import type { StageEvent } from '@rootwire/ai'
import { type Project, parseProject } from '@rootwire/ir'
import { useRef, useState } from 'react'
import { useStudio } from '@/lib/store'

const STAGE_LABEL: Record<string, string> = {
  brief: 'Understand',
  draft: 'Draft',
  build: 'Wire',
  judge: 'Check',
  repair: 'Fix',
  review: 'Review',
  done: 'Ready',
  failed: 'Stuck',
}
const STAGE_COLOR: Record<string, string> = {
  brief: 'var(--color-water)',
  draft: 'var(--color-sun)',
  build: 'var(--color-copper)',
  judge: 'var(--color-sprout)',
  repair: 'var(--color-bloom)',
  review: 'var(--color-water)',
  done: 'var(--color-leaf)',
  failed: 'var(--color-bloom)',
}

interface Result {
  ok: boolean
  reason?: string
  costUsd: number
  project?: Project
  notes?: string[]
  critiques?: string[]
  report?: { yieldG: number; waterL: number; energyKWh: number; deaths: number; days: number }
}

export function AiBar() {
  const load = useStudio((s) => s.load)
  const setTab = useStudio((s) => s.setTab)
  const [goal, setGoal] = useState('')
  const [careful, setCareful] = useState(false)
  const [events, setEvents] = useState<StageEvent[]>([])
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const abort = useRef<AbortController | null>(null)

  const start = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!goal.trim() || busy) return
    setEvents([])
    setResult(undefined)
    setError(undefined)
    setBusy(true)
    const ctl = new AbortController()
    abort.current = ctl
    try {
      const res = await fetch('/api/design', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ goal, fast: !careful }),
        signal: ctl.signal,
      })
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}))
        throw new Error(j.error ?? `Request failed (${res.status})`)
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let buf = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += value
        let i = buf.indexOf('\n\n')
        while (i >= 0) {
          const chunk = buf.slice(0, i)
          buf = buf.slice(i + 2)
          i = buf.indexOf('\n\n')
          const type = chunk.match(/^event: (.*)$/m)?.[1]
          const data = chunk.match(/^data: (.*)$/m)?.[1]
          if (!type || !data) continue
          const json = JSON.parse(data)
          if (type === 'stage') setEvents((ev) => [...ev, json])
          else if (type === 'result') setResult(json)
          else if (type === 'error') setError(json.message)
        }
      }
    } catch (err) {
      if (!ctl.signal.aborted) setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const use = () => {
    if (!result?.project) return
    const r = parseProject(result.project)
    if (r.ok) {
      load(r.project)
      setTab('garden')
      setResult(undefined)
      setEvents([])
    } else setError(r.error)
  }

  const last = events[events.length - 1]
  const milestones = events.filter(
    (e) =>
      ['brief', 'draft', 'repair', 'review', 'done', 'failed'].includes(e.stage) || e.score !== undefined,
  )

  return (
    <div className="sticky bottom-3 z-20 flex flex-col gap-2">
      {(busy || result || error || events.length > 0) && (
        <div className="max-h-[45vh] overflow-auto rounded-[var(--radius-tile)] border-2 border-[var(--edge)] bg-[var(--surface)] p-3 shadow-[var(--shadow-tile)]">
          <ol className="flex flex-wrap gap-2">
            {milestones.map((e, i) => (
              <li
                key={`${e.stage}${i}`}
                className="rounded-xl border-2 border-[var(--edge)] px-2 py-1 text-xs text-[var(--color-ink)]"
                style={{ background: STAGE_COLOR[e.stage] }}
                title={e.critiques?.join('\n')}
              >
                <b>{STAGE_LABEL[e.stage]}</b>
                {e.candidate !== undefined ? ` #${e.candidate + 1}` : ''} · {e.message}
              </li>
            ))}
            {busy && (
              <li className="animate-pulse rounded-xl border-2 border-dashed border-[var(--edge)] px-2 py-1 text-xs">
                {last ? `${STAGE_LABEL[last.stage]}…` : 'Starting…'}
              </li>
            )}
          </ol>
          {error && <p className="mt-2 text-sm text-[var(--color-bloom)]">{error}</p>}
          {result && (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              {result.ok ? (
                <>
                  <span className="font-[family-name:var(--font-display)] text-lg font-bold">
                    Design ready
                  </span>
                  {result.report && (
                    <span className="font-mono text-xs">
                      {(result.report.yieldG / 1000).toFixed(2)} kg · {Math.round(result.report.waterL)} L
                      water · {result.report.energyKWh.toFixed(1)} kWh in {result.report.days} d
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={use}
                    className="rounded-full border-2 border-[var(--edge)] bg-[var(--color-leaf)] px-4 py-1.5 text-sm font-bold text-[var(--color-ink)] shadow-[var(--shadow-tile)]"
                  >
                    Open it
                  </button>
                </>
              ) : (
                <>
                  <span className="text-sm">Not clean yet: {result.reason}</span>
                  {result.project && (
                    <button
                      type="button"
                      onClick={use}
                      className="rounded-full border-2 border-[var(--edge)] px-3 py-1 text-sm"
                    >
                      Open best try
                    </button>
                  )}
                </>
              )}
              <span className="ml-auto font-mono text-[10px] opacity-60">${result.costUsd.toFixed(4)}</span>
            </div>
          )}
        </div>
      )}
      <form
        onSubmit={start}
        className="flex items-center gap-3 rounded-full border-2 border-[var(--edge)] bg-[var(--surface)] px-4 py-2.5 shadow-[var(--shadow-tile)]"
      >
        <SparkleIcon size={22} weight="duotone" />
        <input
          aria-label="Tell Rootwire what to grow"
          placeholder="Tell Rootwire what to grow…"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:opacity-60"
        />
        <label className="flex items-center gap-1 text-xs" title="Slower, thinks harder">
          <input type="checkbox" checked={careful} onChange={(e) => setCareful(e.target.checked)} />
          careful
        </label>
        {busy ? (
          <button
            type="button"
            onClick={() => abort.current?.abort()}
            aria-label="Stop"
            className="rounded-full bg-[var(--color-bloom)] p-2 text-white"
          >
            <StopIcon size={16} weight="fill" />
          </button>
        ) : (
          <button
            type="submit"
            className="rounded-full bg-[var(--color-ink)] px-4 py-1.5 text-sm font-bold text-[var(--color-paper)]"
          >
            Design
          </button>
        )}
      </form>
    </div>
  )
}
