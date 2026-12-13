'use client'
import { getMethod, getPlant, growingMedia, growingMethods, plants, plantsForMethod } from '@rootwire/catalog'
import type { Project } from '@rootwire/ir'
import dynamic from 'next/dynamic'
import { useMemo, useRef, useState } from 'react'
import {
  addBed,
  addZone,
  allIds,
  clampBed,
  deleteBed,
  deleteZone,
  fillBed,
  setZoneMethod,
  snap,
} from '@/lib/garden-edit'
import { useStudio } from '@/lib/store'
import { LocationPicker } from './location-picker'

const Garden3D = dynamic(() => import('./garden-3d'), {
  ssr: false,
  loading: () => (
    <div className="grid h-[min(62vh,640px)] place-items-center text-sm opacity-70">Loading 3D…</div>
  ),
})

const ZONE_TINT: Record<string, string> = {
  outdoor: 'color-mix(in srgb, var(--color-leaf) 14%, transparent)',
  covered: 'color-mix(in srgb, var(--color-water) 12%, transparent)',
  indoor: 'color-mix(in srgb, var(--color-sun) 16%, transparent)',
}

export function GardenView() {
  const project = useStudio((s) => s.project)
  const edit = useStudio((s) => s.edit)
  const [view, setView] = useState<'2d' | '3d'>('2d')
  const [picked, setPicked] = useState<{ zoneId: string; bedId: string; slotId?: string } | undefined>()
  const [drag, setDrag] = useState<{ bedId: string; dx: number; dy: number; moved: boolean } | undefined>()
  const start = useRef<{ x: number; y: number; zoneId: string; bedId: string; slotId?: string } | undefined>(
    undefined,
  )
  const svg = useRef<SVGSVGElement>(null)
  const st = project.site.structures[0]

  const toSvg = (e: React.PointerEvent) => {
    const m = svg.current?.getScreenCTM()
    if (!m) return { x: 0, y: 0 }
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse())
    return { x: pt.x, y: pt.y }
  }
  const onBedDown = (e: React.PointerEvent, zoneId: string, bedId: string, slotId?: string) => {
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    start.current = { ...toSvg(e), zoneId, bedId, slotId }
    setDrag({ bedId, dx: 0, dy: 0, moved: false })
  }
  const onMove = (e: React.PointerEvent) => {
    if (!start.current) return
    const p = toSvg(e)
    const dx = snap(p.x - start.current.x)
    const dy = snap(p.y - start.current.y)
    setDrag((d) => d && { ...d, dx, dy, moved: d.moved || Math.abs(dx) + Math.abs(dy) > 0 })
  }
  const onUp = () => {
    const s0 = start.current
    start.current = undefined
    if (!s0 || !drag) return setDrag(undefined)
    if (drag.moved)
      edit((d) => {
        const ds = d.site.structures[0]
        const b = ds?.zones.find((z) => z.id === s0.zoneId)?.beds.find((x) => x.id === s0.bedId)
        if (!ds || !b) return
        b.rect.x += drag.dx
        b.rect.y += drag.dy
        clampBed(ds, b)
      })
    else setPicked({ zoneId: s0.zoneId, bedId: s0.bedId, slotId: s0.slotId })
    setDrag(undefined)
  }

  const box = useMemo(() => {
    if (!st) return { x: 0, y: 0, w: 4, h: 3 }
    const pad = Math.max(st.footprint.w, st.footprint.h) * 0.06
    return { x: -pad, y: -pad, w: st.footprint.w + pad * 2, h: st.footprint.h + pad * 2 }
  }, [st])

  if (!st) return <Empty text="No site yet. Ask Rootwire below or pick a template." />

  const pZone = picked ? st.zones.find((z) => z.id === picked.zoneId) : undefined
  const pBed = pZone?.beds.find((b) => b.id === picked?.bedId)
  const slot = picked?.slotId ? pBed?.slots.find((s) => s.id === picked.slotId) : undefined
  const plant = slot?.plant ? getPlant(slot.plant.plantId) : undefined
  const unit = Math.max(box.w, box.h) / 100

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
      <div className="rounded-[var(--radius-tile)] border-2 border-[var(--edge)] bg-[var(--surface)] p-2 shadow-[var(--shadow-tile)]">
        <GardenTools view={view} setView={setView} />
        {view === '3d' ? (
          <Garden3D key={project.id} />
        ) : (
          <svg
            ref={svg}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onPointerDown={() => setPicked(undefined)}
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
                    <g
                      key={b.id}
                      transform={drag?.bedId === b.id ? `translate(${drag.dx} ${drag.dy})` : undefined}
                    >
                      <rect
                        role="button"
                        tabIndex={0}
                        aria-label={`Bed ${b.name || b.kind}`}
                        onPointerDown={(e) => onBedDown(e, z.id, b.id)}
                        onKeyDown={(e) => e.key === 'Enter' && setPicked({ zoneId: z.id, bedId: b.id })}
                        className="cursor-grab"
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
                        stroke={picked?.bedId === b.id && !picked.slotId ? 'var(--color-sun)' : 'var(--edge)'}
                        strokeWidth={picked?.bedId === b.id && !picked.slotId ? unit * 0.8 : unit * 0.35}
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
                            onPointerDown={(e) => onBedDown(e, z.id, b.id, s.id)}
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
        )}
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
        {pZone && pBed && !slot && (
          <BedInspector zoneId={pZone.id} bedId={pBed.id} onGone={() => setPicked(undefined)} />
        )}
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
            <button
              type="button"
              onClick={() => setPicked({ zoneId: picked.zoneId, bedId: picked.bedId })}
              className="mt-1 self-start text-xs font-semibold underline"
            >
              Edit bed
            </button>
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

const input = 'rounded-lg border-2 border-[var(--edge)] bg-[var(--surface)] px-2 py-1 text-sm font-normal'
const today = () => new Date().toISOString().slice(0, 10)

/** Edit the first structure, zone and bed of a draft by id. */
function withBed(d: Project, zoneId: string, bedId?: string) {
  const st = d.site.structures[0]
  const z = st?.zones.find((x) => x.id === zoneId)
  const b = bedId ? z?.beds.find((x) => x.id === bedId) : undefined
  return { st, z, b }
}

function GardenTools({ view, setView }: { view: '2d' | '3d'; setView: (v: '2d' | '3d') => void }) {
  const st = useStudio((s) => s.project.site.structures[0])
  const edit = useStudio((s) => s.edit)
  if (!st) return null
  const size = (k: 'w' | 'h', v: number) =>
    v > 0 &&
    edit((d) => {
      const s = d.site.structures[0]
      if (!s) return
      s.footprint[k] = Math.min(2000, v)
      for (const z of s.zones) for (const b of z.beds) clampBed(s, b)
    })
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 pb-2 text-sm">
      <div
        className="flex overflow-hidden rounded-full border-2 border-[var(--edge)]"
        role="group"
        aria-label="View"
      >
        {(['2d', '3d'] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => setView(v)}
            className={`px-3 py-1 font-bold uppercase ${view === v ? 'bg-[var(--color-leaf)] text-[var(--color-ink)]' : ''}`}
          >
            {v}
          </button>
        ))}
      </div>
      <select
        aria-label="Add a zone"
        className={`${input} font-bold`}
        value=""
        onChange={(e) =>
          e.target.value &&
          edit((d) => d.site.structures[0] && addZone(d, d.site.structures[0], e.target.value))
        }
      >
        <option value="">+ Zone</option>
        {growingMethods.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <span className="ml-auto opacity-70">Site</span>
      <input
        aria-label="Site width in metres"
        type="number"
        min={0.5}
        step={0.5}
        className={`${input} w-20 font-mono`}
        value={st.footprint.w}
        onChange={(e) => size('w', Number(e.target.value))}
      />
      ×
      <input
        aria-label="Site depth in metres"
        type="number"
        min={0.5}
        step={0.5}
        className={`${input} w-20 font-mono`}
        value={st.footprint.h}
        onChange={(e) => size('h', Number(e.target.value))}
      />
      m
    </div>
  )
}

function BedInspector({ zoneId, bedId, onGone }: { zoneId: string; bedId: string; onGone: () => void }) {
  const project = useStudio((s) => s.project)
  const edit = useStudio((s) => s.edit)
  const { z, b } = withBed(project, zoneId, bedId)
  if (!z || !b) return null
  const method = getMethod(z.methodId)
  const fits = plantsForMethod(z.methodId)
  const first = b.slots.find((s) => s.plant)?.plant?.plantId ?? ''
  const tank = project.site.reservoirs.find((r) => r.id === z.reservoirId)

  return (
    <>
      <Card title={z.name}>
        <label className="flex flex-col gap-1 text-xs font-semibold">
          Name
          <input
            className={input}
            value={z.name}
            onChange={(e) =>
              edit((d) => {
                const { z: dz } = withBed(d, zoneId)
                if (dz) dz.name = e.target.value
              })
            }
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold">
          Method
          <select
            className={input}
            value={z.methodId}
            onChange={(e) =>
              edit((d) => {
                const { st, z: dz } = withBed(d, zoneId)
                if (st && dz) setZoneMethod(d, st, dz, e.target.value)
              })
            }
          >
            {growingMethods.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs font-semibold">
            Medium
            <select
              className={input}
              value={z.mediumId ?? ''}
              onChange={(e) =>
                edit((d) => {
                  const { z: dz } = withBed(d, zoneId)
                  if (dz) dz.mediumId = e.target.value || undefined
                })
              }
            >
              <option value="">None</option>
              {growingMedia.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold">
            Where
            <select
              className={input}
              value={z.environment}
              onChange={(e) =>
                edit((d) => {
                  const { z: dz } = withBed(d, zoneId)
                  if (dz) dz.environment = e.target.value as typeof dz.environment
                })
              }
            >
              <option value="outdoor">Outdoor</option>
              <option value="covered">Covered</option>
              <option value="indoor">Indoor</option>
            </select>
          </label>
        </div>
        {tank && (
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-xs font-semibold">
              Tank L
              <input
                type="number"
                min={1}
                className={`${input} font-mono`}
                value={tank.volumeL}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (v > 0)
                    edit((d) => {
                      const r = d.site.reservoirs.find((x) => x.id === tank.id)
                      if (r) r.volumeL = v
                    })
                }}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold">
              Refill every (days)
              <input
                type="number"
                min={0}
                className={`${input} font-mono`}
                value={tank.refillDays ?? 0}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  edit((d) => {
                    const r = d.site.reservoirs.find((x) => x.id === tank.id)
                    if (r) r.refillDays = v > 0 ? v : undefined
                  })
                }}
              />
            </label>
          </div>
        )}
        <div className="mt-1 flex gap-2">
          <button
            type="button"
            className="rounded-full border-2 border-[var(--edge)] px-3 py-1 text-xs font-bold"
            onClick={() =>
              edit((d) => {
                const { st, z: dz } = withBed(d, zoneId)
                if (st && dz) addBed(d, st, dz)
              })
            }
          >
            + Bed
          </button>
          <button
            type="button"
            className="rounded-full border-2 border-[var(--edge)] px-3 py-1 text-xs font-bold text-[var(--color-bloom)]"
            onClick={() => {
              edit((d) => {
                const { st } = withBed(d, zoneId)
                if (st) deleteZone(d, st, zoneId)
              })
              onGone()
            }}
          >
            Delete zone
          </button>
        </div>
      </Card>

      <Card
        title={
          b.name ||
          `${b.kind.replaceAll('-', ' ').replace(/^./, (c) => c.toUpperCase())} · ${method?.name ?? ''}`
        }
      >
        <div className="grid grid-cols-2 gap-2">
          {(['w', 'h'] as const).map((k) => (
            <label key={k} className="flex flex-col gap-1 text-xs font-semibold">
              {k === 'w' ? 'Width m' : 'Depth m'}
              <input
                type="number"
                min={0.05}
                step={0.05}
                className={`${input} font-mono`}
                value={b.rect[k]}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (v > 0)
                    edit((d) => {
                      const { st, b: db } = withBed(d, zoneId, bedId)
                      if (!st || !db) return
                      db.rect[k] = snap(v)
                      clampBed(st, db)
                      fillBed(db, db.slots.find((s) => s.plant)?.plant?.plantId, today(), allIds(d))
                    })
                }}
              />
            </label>
          ))}
        </div>
        <label className="flex flex-col gap-1 text-xs font-semibold">
          Fill with
          <select
            className={input}
            value={first}
            onChange={(e) =>
              edit((d) => {
                const { b: db } = withBed(d, zoneId, bedId)
                if (db) fillBed(db, e.target.value || undefined, today(), allIds(d))
              })
            }
          >
            <option value="">Empty</option>
            {(fits.length ? fits : plants).map((p) => (
              <option key={p.id} value={p.id}>
                {p.common} · {p.spacingCm} cm
              </option>
            ))}
          </select>
        </label>
        <Stat label="Plants" value={String(b.slots.filter((s) => s.plant).length)} />
        <button
          type="button"
          className="mt-1 self-start rounded-full border-2 border-[var(--edge)] px-3 py-1 text-xs font-bold text-[var(--color-bloom)]"
          onClick={() => {
            edit((d) => {
              const { z: dz } = withBed(d, zoneId)
              if (dz) deleteBed(d, dz, bedId)
            })
            onGone()
          }}
        >
          Delete bed
        </button>
      </Card>
    </>
  )
}
