'use client'
import { getPart } from '@rootwire/catalog'
import type { Failsafe, Project, Rule, Signal } from '@rootwire/ir'
import { autoSafety, validate } from '@rootwire/sim'
import { useMemo } from 'react'
import { useStudio } from '@/lib/store'

type Opt = { value: string; label: string; unit: string }

function signalsOf(p: Project, dir: 'in' | 'out'): Opt[] {
  return p.hardware.parts.flatMap((pi) => {
    const part = getPart(pi.partId)
    return (part?.channels ?? [])
      .filter((c) => c.direction === dir)
      .map((c) => ({
        value: `${pi.id}.${c.name}`,
        label: `${pi.label || part?.model} · ${c.name}`,
        unit: c.unit,
      }))
  })
}

const sig = (s: Signal) => `${s.partId}.${s.channel}`
const toSig = (v: string): Signal => {
  const [partId, channel] = v.split('.') as [string, string]
  return { partId, channel }
}

const KIND: Record<Rule['kind'], { label: string; color: string }> = {
  schedule: { label: 'Every day', color: 'var(--color-sun)' },
  interval: { label: 'Every', color: 'var(--color-water)' },
  threshold: { label: 'When', color: 'var(--color-leaf)' },
  band: { label: 'Keep between', color: 'var(--color-copper)' },
  dose: { label: 'Dose to', color: 'var(--color-bloom)' },
  pid: { label: 'Hold at', color: 'var(--color-sprout)' },
}

export function ProgramView() {
  const project = useStudio((s) => s.project)
  const edit = useStudio((s) => s.edit)
  const commit = useStudio((s) => s.commit)
  const sensors = useMemo(() => signalsOf(project, 'out'), [project])
  const actuators = useMemo(() => signalsOf(project, 'in'), [project])
  const v = useMemo(() => validate(project), [project])

  const setRule = (id: string, fn: (r: Rule) => void) =>
    edit((d) => {
      const r = d.program.rules.find((x) => x.id === id)
      if (r) fn(r)
    })
  const issuesFor = (id: string) => v.all.filter((i) => i.refs.includes(id))

  const add = (kind: Rule['kind']) =>
    edit((d) => {
      const a = actuators[0]?.value
      const s = sensors[0]?.value
      if (!a) return
      const id = `r${Date.now().toString(36)}`
      const base = { id, name: '', enabled: true, guards: [], actuator: toSig(a) }
      const S = s ? toSig(s) : undefined
      const rule: Rule | undefined =
        kind === 'schedule'
          ? { ...base, kind, windows: [{ on: '06:00', off: '20:00' }], level: 1 }
          : kind === 'interval'
            ? { ...base, kind, everyMin: 60, runS: 30 }
            : !S
              ? undefined
              : kind === 'threshold'
                ? { ...base, kind, sensor: S, op: '<', value: 35, runS: 10, cooldownMin: 30 }
                : kind === 'band'
                  ? { ...base, kind, sensor: S, low: 18, high: 24, mode: 'raise' }
                  : kind === 'dose'
                    ? {
                        ...base,
                        kind,
                        sensor: S,
                        target: 1.2,
                        tolerance: 0.2,
                        direction: 'raise',
                        doseS: 3,
                        mixMin: 15,
                      }
                    : { ...base, kind, sensor: S, setpoint: 60, kp: 2, ki: 0, kd: 0, reverse: false }
      if (rule) d.program.rules.push(rule)
    })

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          {(Object.keys(KIND) as Rule['kind'][]).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => add(k)}
              disabled={!actuators.length}
              className="rounded-full border-2 border-[var(--edge)] px-3 py-1.5 text-sm font-bold text-[var(--color-ink)] shadow-[var(--shadow-tile)] disabled:opacity-40"
              style={{ background: KIND[k].color }}
            >
              + {KIND[k].label}
            </button>
          ))}
        </div>
        {!project.program.rules.length && (
          <p className="text-sm opacity-70">No rules yet. Add one above or ask Rootwire.</p>
        )}
        {project.program.rules.map((r) => (
          <article
            key={r.id}
            className="rounded-[var(--radius-tile)] border-2 border-[var(--edge)] bg-[var(--surface)] shadow-[var(--shadow-tile)]"
            style={{
              borderLeftWidth: 10,
              borderLeftColor: KIND[r.kind].color,
              opacity: r.enabled ? 1 : 0.55,
            }}
          >
            <header className="flex items-center gap-2 border-b-2 border-dashed border-[var(--edge)]/20 px-4 py-2">
              <input
                aria-label="Rule name"
                value={r.name}
                placeholder={KIND[r.kind].label}
                onChange={(e) =>
                  setRule(r.id, (x) => {
                    x.name = e.target.value
                  })
                }
                className="flex-1 bg-transparent font-[family-name:var(--font-display)] text-lg font-bold outline-none"
              />
              <label className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={r.enabled}
                  onChange={(e) =>
                    setRule(r.id, (x) => {
                      x.enabled = e.target.checked
                    })
                  }
                />
                on
              </label>
              <button
                type="button"
                aria-label="Delete rule"
                onClick={() =>
                  edit((d) => {
                    d.program.rules = d.program.rules.filter((x) => x.id !== r.id)
                  })
                }
                className="rounded-full px-2 text-lg leading-none hover:bg-[var(--color-bloom)] hover:text-white"
              >
                ×
              </button>
            </header>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-2 px-4 py-3 text-sm">
              <RuleBody r={r} sensors={sensors} actuators={actuators} set={(fn) => setRule(r.id, fn)} />
            </div>
            {issuesFor(r.id).map((i) => (
              <p key={i.code + i.message} className="px-4 pb-2 text-xs text-[var(--color-bloom)]">
                {i.message}
              </p>
            ))}
          </article>
        ))}
      </section>

      <aside className="flex flex-col gap-3">
        <section className="rounded-[var(--radius-tile)] border-2 border-[var(--edge)] bg-[var(--surface)] p-4 shadow-[var(--shadow-tile)]">
          <h3 className="font-[family-name:var(--font-display)] text-lg font-bold">Failsafes</h3>
          <p className="mb-2 text-xs opacity-70">Always win over rules. Run on the device even offline.</p>
          <ul className="flex flex-col gap-2">
            {project.program.failsafes.map((f) => (
              <li key={f.id} className="rounded-xl border-2 border-[var(--edge)] px-3 py-2 text-xs">
                <FailsafeLine f={f} />
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => commit(autoSafety(project).project)}
            className="mt-3 w-full rounded-full border-2 border-[var(--edge)] bg-[var(--color-leaf)] px-3 py-1.5 text-sm font-bold text-[var(--color-ink)]"
          >
            Add missing failsafes
          </button>
        </section>
        {v.all
          .filter((i) =>
            [
              'missing-max-run',
              'missing-overheat',
              'missing-sensor-fault',
              'missing-watchdog',
              'conflicting-rules',
            ].includes(i.code),
          )
          .map((i) => (
            <p
              key={i.code + i.message}
              className="rounded-xl border-2 border-[var(--edge)] bg-[var(--surface)] p-2 text-xs"
            >
              <b className={i.severity === 'error' ? 'text-[var(--color-bloom)]' : ''}>{i.severity}</b>{' '}
              {i.message}
            </p>
          ))}
      </aside>
    </div>
  )
}

function FailsafeLine({ f }: { f: Failsafe }) {
  switch (f.kind) {
    case 'max-run':
      return (
        <span>
          <b>Max run</b> {sig(f.actuator)} ≤ <span className="font-mono">{f.maxS}s</span>
        </span>
      )
    case 'interlock':
      return (
        <span>
          <b>Cut-out</b> {sig(f.when.signal)} {f.when.op} {f.when.value} → off:{' '}
          {f.forceOff.map(sig).join(', ')}
        </span>
      )
    case 'sensor-fault':
      return (
        <span>
          <b>Sensor check</b> {sig(f.sensor)} valid {f.validMin}–{f.validMax}
        </span>
      )
    case 'watchdog':
      return (
        <span>
          <b>Watchdog</b> {f.controllerId} resets after {f.timeoutS}s hang
        </span>
      )
  }
}

const field = 'rounded-lg border-2 border-[var(--edge)] bg-[var(--surface)] px-2 py-0.5 font-mono text-sm'

function Num({
  value,
  onChange,
  step = 1,
  w = 'w-20',
}: {
  value: number
  onChange: (n: number) => void
  step?: number
  w?: string
}) {
  return (
    <input
      type="number"
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className={`${field} ${w}`}
    />
  )
}

function Pick({
  value,
  opts,
  onChange,
  label,
}: {
  value: string
  opts: Opt[]
  onChange: (v: string) => void
  label: string
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`${field} max-w-56`}
    >
      {!opts.some((o) => o.value === value) && <option value={value}>{value} (missing)</option>}
      {opts.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

function RuleBody({
  r,
  sensors,
  actuators,
  set,
}: {
  r: Rule
  sensors: Opt[]
  actuators: Opt[]
  set: (fn: (r: Rule) => void) => void
}) {
  const act = (
    <Pick
      label="Output"
      value={sig(r.actuator)}
      opts={actuators}
      onChange={(v) =>
        set((x) => {
          x.actuator = toSig(v)
        })
      }
    />
  )
  const sensor =
    'sensor' in r ? (
      <Pick
        label="Sensor"
        value={sig(r.sensor)}
        opts={sensors}
        onChange={(v) =>
          set((x) => {
            if ('sensor' in x) x.sensor = toSig(v)
          })
        }
      />
    ) : null
  switch (r.kind) {
    case 'schedule':
      return (
        <>
          {act} on
          {r.windows.map((w, i) => (
            <span key={`${w.on}${i}`} className="flex items-center gap-1">
              <input
                type="time"
                value={w.on}
                className={field}
                onChange={(e) =>
                  set((x) => {
                    if (x.kind === 'schedule' && x.windows[i]) x.windows[i].on = e.target.value
                  })
                }
              />
              –
              <input
                type="time"
                value={w.off}
                className={field}
                onChange={(e) =>
                  set((x) => {
                    if (x.kind === 'schedule' && x.windows[i]) x.windows[i].off = e.target.value
                  })
                }
              />
            </span>
          ))}
        </>
      )
    case 'interval':
      return (
        <>
          <Num
            value={r.everyMin}
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'interval') x.everyMin = n
              })
            }
          />{' '}
          min run {act} for
          <Num
            value={r.runS}
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'interval') x.runS = n
              })
            }
          />{' '}
          s
        </>
      )
    case 'threshold':
      return (
        <>
          {sensor}
          <select
            value={r.op}
            className={field}
            onChange={(e) =>
              set((x) => {
                if (x.kind === 'threshold') x.op = e.target.value as typeof r.op
              })
            }
          >
            {['<', '<=', '>', '>='].map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
          <Num
            value={r.value}
            step={0.1}
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'threshold') x.value = n
              })
            }
          />{' '}
          → run {act} for
          <Num
            value={r.runS}
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'threshold') x.runS = n
              })
            }
          />{' '}
          s, rest
          <Num
            value={r.cooldownMin}
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'threshold') x.cooldownMin = n
              })
            }
          />{' '}
          min
        </>
      )
    case 'band':
      return (
        <>
          {sensor} between
          <Num
            value={r.low}
            step={0.1}
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'band') x.low = n
              })
            }
          />{' '}
          and
          <Num
            value={r.high}
            step={0.1}
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'band') x.high = n
              })
            }
          />{' '}
          using {act} to
          <select
            value={r.mode}
            className={field}
            onChange={(e) =>
              set((x) => {
                if (x.kind === 'band') x.mode = e.target.value as 'raise' | 'lower'
              })
            }
          >
            <option value="raise">raise</option>
            <option value="lower">lower</option>
          </select>
        </>
      )
    case 'dose':
      return (
        <>
          {sensor} to
          <Num
            value={r.target}
            step={0.1}
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'dose') x.target = n
              })
            }
          />{' '}
          ±
          <Num
            value={r.tolerance}
            step={0.05}
            w="w-16"
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'dose') x.tolerance = n
              })
            }
          />{' '}
          with {act}
          <Num
            value={r.doseS}
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'dose') x.doseS = n
              })
            }
          />{' '}
          s shots, mix
          <Num
            value={r.mixMin}
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'dose') x.mixMin = n
              })
            }
          />{' '}
          min
        </>
      )
    case 'pid':
      return (
        <>
          {sensor} at
          <Num
            value={r.setpoint}
            step={0.1}
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'pid') x.setpoint = n
              })
            }
          />{' '}
          with {act} · P
          <Num
            value={r.kp}
            step={0.1}
            w="w-16"
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'pid') x.kp = n
              })
            }
          />{' '}
          I
          <Num
            value={r.ki}
            step={0.01}
            w="w-16"
            onChange={(n) =>
              set((x) => {
                if (x.kind === 'pid') x.ki = n
              })
            }
          />
        </>
      )
  }
}
