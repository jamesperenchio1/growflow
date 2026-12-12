'use client'
import { getMethod, getPlant, plants } from '@rootwire/catalog'
import { useMemo, useState } from 'react'
import { useStudio } from '@/lib/store'
import { LocationPicker } from './location-picker'

const ZONE_TINT: Record<string, string> = {
  outdoor: 'color-mix(in srgb, var(--color-leaf) 14%, transparent)',
  covered: 'color-mix(in srgb, var(--color-water) 12%, transparent)',
  indoor: 'color-mix(in srgb, var(--color-sun) 16%, transparent)',
}

export function GardenView() {
  const project = useStudio((s) => s.project)
  const edit = useStudio((s) => s.edit)
  const [picked, setPicked] = useState<{ zoneId: string; bedId: string; slotId: string } | undefined>()
  const st = project.site.structures[0]

  const box = useMemo(() => {
    if (!st) return { x: 0, y: 0, w: 4, h: 3 }
    const pad = Math.max(st.footprint.w, st.footprint.h) * 0.06
    return { x: -pad, y: -pad, w: st.footprint.w + pad * 2, h: st.footprint.h + pad * 2 }
  }, [st])

  if (!st) return <Empty text="No site yet. Ask Rootwire below or pick a template." />

  const slot = picked
    ? st.zones
        .find((z) => z.id === picked.zoneId)
        ?.beds.find((b) => b.id === picked.bedId)
        ?.slots.find((s) => s.id === picked.slotId)
    : undefined
  const plant = slot?.plant ? getPlant(slot.plant.plantId) : undefined
  const unit = Math.max(box.w, box.h) / 100

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
      <div className="rounded-[var(--radius-tile)] border-2 border-[var(--edge)] bg-[var(--surface)] p-2 shadow-[var(--shadow-tile)]">
        <svg
          viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
          className="h-[min(62vh,640px)] w-full"
          role="img"
          aria-label={`Plan of ${st.name}`}
        >
          <rect
            x={0}
            y={0}
            width={st.footprint.w}
            height={st.footprint.h}
            fill="none"
            stroke="var(--edge)"
            strokeWidth={unit * 0.6}
            rx={unit}
          />
          {st.zones.map((z) => {
            const xs = z.beds.flatMap((b) => [b.rect.x, b.rect.x + b.rect.w])
            const ys = z.beds.flatMap((b) => [b.rect.y, b.rect.y + b.rect.h])
            const zx = Math.min(...xs, st.footprint.w) - unit * 2
            const zy = Math.min(...ys, st.footprint.h) - unit * 2
            const zw = Math.max(...xs, 0) - zx + unit * 2
            const zh = Math.max(...ys, 0) - zy + unit * 2
            return (
              <g key={z.id}>
                {z.beds.length > 0 && (
                  <rect
                    x={zx}
                    y={zy}
                    width={zw}
                    height={zh}
                    rx={unit * 1.5}
                    fill={ZONE_TINT[z.environment]}
                  />
                )}
                <text
                  x={zx + unit}
                  y={zy - unit * 0.8}
                  fontSize={unit * 2.6}
                  className="font-[family-name:var(--font-display)]"
                  fontWeight={700}
                  fill="var(--on-surface)"
                >
                  {z.name} · {getMethod(z.methodId)?.name ?? z.methodId}
                </text>
                {z.beds.map((b) => (
                  <g key={b.id}>
                    <rect
                      x={b.rect.x}
                      y={b.rect.y}
                      width={b.rect.w}
                      height={b.rect.h}
                      rx={b.kind === 'pot' ? b.rect.w / 2 : unit}
                      fill={
                        b.kind.includes('nft') || b.kind.includes('dwc') || b.kind === 'raft'
                          ? '#cfe6ff'
                          : '#7a5a41'
                      }
                      stroke="var(--edge)"
                      strokeWidth={unit * 0.35}
                    />
                    {b.slots.map((s) => {
                      const pl = s.plant ? getPlant(s.plant.plantId) : undefined
                      const r = Math.max(
                        unit * 1.2,
                        Math.min(((pl?.spacingCm ?? 20) / 100) * 0.42, b.rect.w / 2),
                      )
                      const on = picked?.slotId === s.id
                      return (
                        <g
                          key={s.id}
                          role="button"
                          tabIndex={0}
                          aria-label={pl?.common ?? 'Empty slot'}
                          onClick={() => setPicked({ zoneId: z.id, bedId: b.id, slotId: s.id })}
                          onKeyDown={(e) =>
                            e.key === 'Enter' && setPicked({ zoneId: z.id, bedId: b.id, slotId: s.id })
                          }
                          className="cursor-pointer"
                        >
                          <circle
                            cx={b.rect.x + s.x}
                            cy={b.rect.y + s.y}
                            r={r}
                            fill={pl?.color ?? 'transparent'}
                            stroke={on ? 'var(--color-sun)' : 'var(--edge)'}
                            strokeWidth={on ? unit * 0.9 : unit * 0.3}
                            strokeDasharray={pl ? undefined : `${unit} ${unit}`}
                          />
                          {pl && (
                            <text
                              x={b.rect.x + s.x}
                              y={b.rect.y + s.y + r * 0.32}
                              fontSize={r * 0.9}
                              textAnchor="middle"
                              fontWeight={700}
                              fill="var(--color-ink)"
                              pointerEvents="none"
                            >
                              {pl.common.slice(0, 2)}
                            </text>
                          )}
                        </g>
                      )
                    })}
                  </g>
                ))}
              </g>
            )
          })}
          <ScaleBar w={st.footprint.w} h={st.footprint.h} unit={unit} />
        </svg>
      </div>

      <aside className="flex flex-col gap-3">
        <Card title={st.name}>
          <Stat label="Size" value={`${st.footprint.w} × ${st.footprint.h} m`} />
          <Stat
            label="Plants"
            value={String(
              st.zones.flatMap((z) => z.beds.flatMap((b) => b.slots)).filter((s) => s.plant).length,
            )}
          />
          <Stat
            label="Tanks"
            value={project.site.reservoirs.map((r) => `${r.volumeL} L`).join(', ') || '—'}
          />
        </Card>
        <LocationPicker />
        {slot && picked && (
          <Card title={plant?.common ?? 'Empty slot'}>
            {plant && (
              <>
                <p className="text-xs italic opacity-70">{plant.scientific}</p>
                <Stat label="Day" value={`${plant.tempDayC[0]}–${plant.tempDayC[1]} °C`} />
                <Stat label="pH" value={`${plant.ph[0]}–${plant.ph[1]}`} />
                <Stat label="EC" value={`${plant.ec[0]}–${plant.ec[1]}`} />
                <Stat label="Light" value={`${plant.dli[0]}–${plant.dli[1]} DLI`} />
                <Stat label="Planted" value={slot.plant?.plantedAt ?? '—'} />
              </>
            )}
            <label className="mt-2 flex flex-col gap-1 text-xs font-semibold">
              Swap plant
              <select
                className="rounded-lg border-2 border-[var(--edge)] bg-[var(--surface)] px-2 py-1"
                value={slot.plant?.plantId ?? ''}
                onChange={(e) =>
                  edit((d) => {
                    const s = d.site.structures[0]?.zones
                      .find((z) => z.id === picked.zoneId)
                      ?.beds.find((b) => b.id === picked.bedId)
                      ?.slots.find((x) => x.id === picked.slotId)
                    if (!s) return
                    if (!e.target.value) s.plant = undefined
                    else
                      s.plant = {
                        plantId: e.target.value,
                        plantedAt: s.plant?.plantedAt ?? new Date().toISOString().slice(0, 10),
                      }
                  })
                }
              >
                <option value="">Empty</option>
                {plants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.common}
                  </option>
                ))}
              </select>
            </label>
          </Card>
        )}
      </aside>
    </div>
  )
}

function ScaleBar({ w, h, unit }: { w: number; h: number; unit: number }) {
  const len = w >= 10 ? 5 : w >= 3 ? 1 : 0.5
  return (
    <g transform={`translate(0 ${h + unit * 3})`}>
      <rect width={len} height={unit * 0.8} fill="var(--on-surface)" />
      <text
        x={len + unit}
        y={unit * 0.9}
        fontSize={unit * 2.2}
        fill="var(--on-surface)"
        className="font-mono"
      >
        {len} m
      </text>
    </g>
  )
}

export function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-[var(--radius-tile)] border-2 border-[var(--edge)] bg-[var(--surface)] p-4 shadow-[var(--shadow-tile)]">
      <h3 className="mb-2 font-[family-name:var(--font-display)] text-lg font-bold">{title}</h3>
      <div className="flex flex-col gap-1">{children}</div>
    </section>
  )
}

export function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="opacity-70">{label}</span>
      <span className="font-mono">{value}</span>
    </div>
  )
}

export function Empty({ text }: { text: string }) {
  return (
    <div className="grid h-64 place-items-center rounded-[var(--radius-tile)] border-2 border-dashed border-[var(--edge)] text-sm opacity-70">
      {text}
    </div>
  )
}
