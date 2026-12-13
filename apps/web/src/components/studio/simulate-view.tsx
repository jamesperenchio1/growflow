'use client'
import { getPlant } from '@rootwire/catalog'
import { defaultStartDate, type SeasonReport } from '@rootwire/sim'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useStudio } from '@/lib/store'
import { type RealWeather, realWeather } from '@/lib/weather'
import { Card } from './garden-view'
import { LineChart, type Series } from './line-chart'
import type { SimRequest } from './sim.worker'

const DAYS = [
  { v: 0, label: 'Season' },
  { v: 30, label: '30 d' },
  { v: 90, label: '90 d' },
  { v: 365, label: '1 yr' },
]

export function SimulateView() {
  const project = useStudio((s) => s.project)
  const [days, setDays] = useState(0)
  const [seed, setSeed] = useState(1)
  const loc = project.site.location
  const [real, setReal] = useState(true)
  const [wx, setWx] = useState<{ key: string; data: RealWeather }>()
  const useReal = real && !!loc
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  const [res, setRes] = useState<{ report: SeasonReport; ms: number; for: string }>()
  const worker = useRef<Worker | null>(null)
  const startDate = defaultStartDate(project)
  const wxKey = loc ? `${loc.lat.toFixed(2)},${loc.lon.toFixed(2)},${startDate}` : ''
  const version = `${project.id}:${project.updatedAt}:${days}:${seed}:${useReal ? wxKey : 'synthetic'}`

  const current = useRef(version)
  current.current = version

  const run = async () => {
    const mine = version
    setErr(undefined)
    let weather: RealWeather | undefined
    if (useReal && loc) {
      if (wx?.key === wxKey) weather = wx.data
      else {
        setBusy(true)
        try {
          weather = await realWeather(loc.lat, loc.lon, startDate, 400)
          if (current.current !== mine) return
          setWx({ key: wxKey, data: weather })
        } catch (e) {
          if (current.current !== mine) return
          setErr(`${e instanceof Error ? e.message : e}. Using typical weather instead.`)
        }
      }
    }
    if (current.current !== mine) return
    worker.current?.terminate()
    const w = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' })
    worker.current = w
    setBusy(true)
    w.onmessage = (e) => {
      setBusy(false)
      if (e.data.ok) setRes({ report: e.data.report, ms: e.data.ms, for: version })
      else setErr(e.data.error)
      w.terminate()
    }
    const req: SimRequest = { project, days: days || undefined, seed, weather: weather?.hours }
    w.postMessage(req)
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: rerun when the design or settings change
  useEffect(() => {
    void run()
    return () => worker.current?.terminate()
  }, [version])

  const r = res?.report
  const charts = useMemo(() => (r ? buildCharts(r, project) : []), [r, project])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {DAYS.map((d) => (
          <button
            key={d.v}
            type="button"
            onClick={() => setDays(d.v)}
            className={`rounded-full border-2 border-[var(--edge)] px-3 py-1.5 text-sm font-bold ${days === d.v ? 'bg-[var(--color-sun)] text-[var(--color-ink)]' : ''}`}
          >
            {d.label}
          </button>
        ))}
        {loc && (
          <button
            type="button"
            onClick={() => setReal((x) => !x)}
            className={`rounded-full border-2 border-[var(--edge)] px-3 py-1.5 text-sm font-bold ${useReal ? 'bg-[var(--color-water)] text-[var(--color-ink)]' : ''}`}
            title="Replay last year's real weather for this place, or use typical generated weather"
          >
            {useReal ? `Real weather ${wx ? `${wx.data.from.slice(0, 4)}` : ''}` : 'Typical weather'}
          </button>
        )}
        {!useReal && (
          <button
            type="button"
            onClick={() => setSeed((s) => s + 1)}
            className="rounded-full border-2 border-[var(--edge)] px-3 py-1.5 text-sm"
            title="Different weather"
          >
            New weather · #{seed}
          </button>
        )}
        <span className="font-mono text-xs opacity-70">
          {busy ? 'Simulating…' : res ? `${r?.days} days from ${r?.startDate} in ${res.ms} ms` : ''}
        </span>
      </div>
      {err && <p className="text-sm text-[var(--color-bloom)]">{err}</p>}
      {r && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Hero
              label="Harvest"
              value={`${(r.yieldG / 1000).toFixed(r.yieldG < 10000 ? 2 : 0)} kg`}
              color="var(--color-leaf)"
            />
            <Hero label="Water" value={`${Math.round(r.waterL)} L`} color="var(--color-water)" />
            <Hero label="Power" value={`${r.energyKWh.toFixed(1)} kWh`} color="var(--color-sun)" />
            <Hero
              label="Lost plants"
              value={`${r.deaths}/${r.plants.length}`}
              color={r.deaths ? 'var(--color-bloom)' : 'var(--color-sprout)'}
            />
            <Hero label="Rain" value={`${Math.round(r.rainL)} L`} color="var(--color-copper)" />
          </div>
          {r.advice.length > 0 && (
            <Card title="What to improve">
              <ul className="flex flex-col gap-1 text-sm">
                {r.advice.map((a) => (
                  <li key={a.code + a.message}>
                    <b className={a.severity === 'error' ? 'text-[var(--color-bloom)]' : ''}>
                      {a.severity === 'error' ? '●' : '○'}
                    </b>{' '}
                    {a.message}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <div className="grid gap-3 lg:grid-cols-2">
            {charts.map((c) => (
              <LineChart key={c.title} {...c} />
            ))}
          </div>
          <Card title="Plants">
            <div className="overflow-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs opacity-70">
                  <tr>
                    <th className="py-1">Plant</th>
                    <th>Stage</th>
                    <th>Worst health</th>
                    <th>Yield</th>
                    <th>Water used</th>
                  </tr>
                </thead>
                <tbody className="font-mono">
                  {r.plants.map((p) => (
                    <tr key={p.slotId} className="border-t border-[var(--edge)]/15">
                      <td className="py-1 font-sans">{getPlant(p.plantId)?.common ?? p.plantId}</td>
                      <td>{p.stage}</td>
                      <td>{Math.round(p.healthMin * 100)}%</td>
                      <td>{p.yieldG} g</td>
                      <td>{p.waterL.toFixed(1)} L</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  )
}

function Hero({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div
      className="rounded-[var(--radius-tile)] border-2 border-[var(--edge)] p-3 text-[var(--color-ink)] shadow-[var(--shadow-tile)]"
      style={{ background: color }}
    >
      <div className="text-xs font-semibold opacity-80">{label}</div>
      <div className="font-[family-name:var(--font-display)] text-2xl font-extrabold">{value}</div>
    </div>
  )
}

type ChartSpec = { title: string; unit: string; series: Series[]; band?: [number, number]; digits?: number }

function buildCharts(
  r: SeasonReport,
  project: ReturnType<typeof useStudio.getState>['project'],
): ChartSpec[] {
  const h = r.history
  if (!h.length) return []
  const t0 = h[0]?.t ?? 0
  const day = (t: number) => (t - t0) / 86400
  const keys = Object.keys(h[h.length - 1]?.v ?? {})
  const pts = (k: string) =>
    h.filter((s) => s.v[k] !== undefined).map((s) => [day(s.t), s.v[k] as number] as [number, number])
  const daily = (k: string, fn: 'mean' | 'max' = 'mean') => {
    const m = new Map<number, number[]>()
    for (const [d, v] of pts(k)) {
      const key = Math.floor(d)
      const arr = m.get(key) ?? []
      arr.push(v)
      m.set(key, arr)
    }
    return [...m].map(
      ([d, a]) =>
        [d, fn === 'max' ? Math.max(...a) : a.reduce((s, x) => s + x, 0) / a.length] as [number, number],
    )
  }
  const zones = project.site.structures.flatMap((s) => s.zones)
  const firstPlant = zones.flatMap((z) => z.beds.flatMap((b) => b.slots)).find((s) => s.plant)?.plant
  const plant = firstPlant ? getPlant(firstPlant.plantId) : undefined
  const out: ChartSpec[] = []

  const z0 = zones[0]
  if (z0)
    out.push({
      title: 'Temperature',
      unit: '°C',
      series:
        z0.environment === 'outdoor'
          ? [{ name: 'Air', points: daily(`z:${z0.id}:temp`) }]
          : [
              { name: z0.name.slice(0, 18), points: daily(`z:${z0.id}:temp`) },
              { name: 'Outside', points: daily('w:temp') },
            ],
      band: plant ? plant.tempDayC : undefined,
    })
  const beds = keys.filter((k) => k.startsWith('b:') && k.endsWith(':moisture')).slice(0, 4)
  if (beds.length)
    out.push({
      title: 'Soil moisture',
      unit: '%',
      series: beds.map((k) => {
        const id = k.split(':')[1]
        const bed = zones.flatMap((z) => z.beds).find((b) => b.id === id)
        return { name: (bed?.name || id || k).slice(0, 16), points: pts(k) }
      }),
      digits: 0,
    })
  for (const res of project.site.reservoirs) {
    if (keys.includes(`r:${res.id}:ec`) && res.initial.ec > 0) {
      out.push({
        title: `${res.name} EC`,
        unit: 'mS/cm',
        series: [{ name: 'EC', points: pts(`r:${res.id}:ec`) }],
        band: plant?.ec,
        digits: 2,
      })
      out.push({
        title: `${res.name} pH`,
        unit: 'pH',
        series: [{ name: 'pH', points: pts(`r:${res.id}:ph`) }],
        band: plant?.ph,
        digits: 2,
      })
    }
    out.push({
      title: `${res.name} level`,
      unit: 'L',
      series: [{ name: 'Volume', points: daily(`r:${res.id}:volume`) }],
      digits: 0,
    })
  }
  if (z0)
    out.push({
      title: 'Daily light',
      unit: 'mol/m²/d',
      series: [{ name: 'DLI', points: daily(`z:${z0.id}:dli`, 'max') }],
      band: plant?.dli,
      digits: 1,
    })
  const healthKeys = keys.filter((k) => k.startsWith('p:') && k.endsWith(':health'))
  if (healthKeys.length) {
    const mean = h.map(
      (s) =>
        [day(s.t), healthKeys.reduce((a, k) => a + (s.v[k] ?? 0), 0) / healthKeys.length] as [number, number],
    )
    out.push({
      title: 'Plant health',
      unit: '%',
      series: [{ name: 'Health', points: mean.map(([d, v]) => [d, v * 100]) }],
      digits: 0,
    })
  }
  return out
}
