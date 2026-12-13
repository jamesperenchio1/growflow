'use client'
import { useId, useState } from 'react'

/** Categorical series colours, validated for CVD separation (light + Night Grow). */
export const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)']

export interface Series {
  name: string
  points: [number, number][]
}

interface Props {
  title: string
  unit: string
  series: Series[]
  /** x is days from start */
  height?: number
  band?: [number, number]
  digits?: number
}

/** Small-multiple line chart: one measure, one axis, crosshair readout. */
export function LineChart({ title, unit, series, height = 150, band, digits = 1 }: Props) {
  const [hover, setHover] = useState<number | undefined>()
  const id = useId()
  const all = series.flatMap((s) => s.points)
  if (!all.length) return null
  const W = 560
  const H = height
  const pad = { l: 40, r: 12, t: 8, b: 22 }
  const xs = all.map((p) => p[0])
  const ys = all.map((p) => p[1]).concat(band ?? [])
  const x0 = Math.min(...xs)
  const x1 = Math.max(...xs, x0 + 1)
  let y0 = Math.min(...ys)
  let y1 = Math.max(...ys)
  if (y1 - y0 < 1e-6) {
    y0 -= 1
    y1 += 1
  }
  const span = y1 - y0
  y0 -= span * 0.06
  y1 += span * 0.06
  const sx = (x: number) => pad.l + ((x - x0) / (x1 - x0)) * (W - pad.l - pad.r)
  const sy = (y: number) => pad.t + (1 - (y - y0) / (y1 - y0)) * (H - pad.t - pad.b)
  const ticks = [y0 + (y1 - y0) * 0.1, (y0 + y1) / 2, y1 - (y1 - y0) * 0.1]
  const xTicks = [x0, x0 + (x1 - x0) / 2, x1]
  const nearest = (s: Series, x: number) => {
    let best = s.points[0]
    for (const p of s.points) if (best && Math.abs(p[0] - x) < Math.abs(best[0] - x)) best = p
    return best
  }

  return (
    <figure className="rounded-[var(--radius-tile)] border-2 border-[var(--edge)] bg-[var(--surface)] p-3 shadow-[var(--shadow-tile)]">
      <figcaption className="mb-1 flex items-baseline justify-between gap-2">
        <span className="font-[family-name:var(--font-display)] font-bold">{title}</span>
        {series.length > 1 && (
          <span className="flex flex-wrap gap-3 text-xs">
            {series.map((s, i) => (
              <span key={s.name} className="flex items-center gap-1">
                <span
                  className="inline-block h-0.5 w-4 rounded"
                  style={{ background: SERIES[i % SERIES.length] }}
                />
                {s.name}
              </span>
            ))}
          </span>
        )}
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-labelledby={id}
        onPointerMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
          const px = ((e.clientX - r.left) / r.width) * W
          setHover(x0 + ((px - pad.l) / (W - pad.l - pad.r)) * (x1 - x0))
        }}
        onPointerLeave={() => setHover(undefined)}
      >
        <title id={id}>{`${title} (${unit})`}</title>
        {band && (
          <rect
            x={pad.l}
            width={W - pad.l - pad.r}
            y={sy(band[1])}
            height={Math.max(0, sy(band[0]) - sy(band[1]))}
            fill="color-mix(in srgb, var(--color-leaf) 14%, transparent)"
          />
        )}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={sy(t)} y2={sy(t)} stroke="currentColor" strokeOpacity={0.1} />
            <text
              x={pad.l - 6}
              y={sy(t) + 3}
              fontSize={10}
              textAnchor="end"
              fill="currentColor"
              fillOpacity={0.6}
              className="font-mono"
            >
              {t.toFixed(digits)}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <text
            key={t}
            x={sx(t)}
            y={H - 6}
            fontSize={10}
            textAnchor="middle"
            fill="currentColor"
            fillOpacity={0.6}
            className="font-mono"
          >
            d{Math.round(t)}
          </text>
        ))}
        {series.map((s, i) => (
          <polyline
            key={s.name}
            fill="none"
            stroke={SERIES[i % SERIES.length]}
            strokeWidth={2}
            strokeLinejoin="round"
            points={s.points.map((p) => `${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(' ')}
          />
        ))}
        {hover !== undefined && hover >= x0 && hover <= x1 && (
          <g pointerEvents="none">
            <line
              x1={sx(hover)}
              x2={sx(hover)}
              y1={pad.t}
              y2={H - pad.b}
              stroke="currentColor"
              strokeOpacity={0.4}
            />
            {series.map((s, i) => {
              const p = nearest(s, hover)
              return p ? (
                <circle
                  key={s.name}
                  cx={sx(p[0])}
                  cy={sy(p[1])}
                  r={4}
                  fill={SERIES[i % SERIES.length]}
                  stroke="var(--surface)"
                  strokeWidth={2}
                />
              ) : null
            })}
          </g>
        )}
      </svg>
      <div className="h-5 font-mono text-xs opacity-80">
        {hover !== undefined && hover >= x0 && hover <= x1
          ? `day ${hover.toFixed(1)} · ${series
              .map(
                (s) =>
                  `${series.length > 1 ? `${s.name} ` : ''}${nearest(s, hover)?.[1].toFixed(digits)} ${unit}`,
              )
              .join(' · ')}`
          : unit}
      </div>
    </figure>
  )
}
