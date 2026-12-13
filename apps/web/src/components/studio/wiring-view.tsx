'use client'
import { type Board, boards, parts as catalogParts, getBoard, getPart, type Part } from '@rootwire/catalog'
import type { Project } from '@rootwire/ir'
import { autoSafety, autowire, type Issue, validate } from '@rootwire/sim'
import { useMemo, useRef, useState } from 'react'
import { useStudio } from '@/lib/store'
import { Card } from './garden-view'

const PIN_H = 15
const PART_W = 168
const BOARD_W = 210

type PinPos = { x: number; y: number; side: 'l' | 'r' }
type Box = {
  id: string
  x: number
  y: number
  w: number
  h: number
  title: string
  sub: string
  color: string
  pins: { name: string; role: string; side: 'l' | 'r'; y: number }[]
}

const ROLE_COLOR: Record<string, string> = {
  vcc: '#D7263D',
  'supply+': '#D7263D',
  gnd: '#14110F',
  'supply-': '#14110F',
  'i2c-sda': '#1FBF5B',
  'i2c-scl': '#FFC21A',
}

function boardBox(b: Board, id: string, x: number, y: number): Box {
  const usable = b.pins.filter((p) => p.kind !== 'nc')
  const left = usable.filter((p) => p.side === 'left' || p.side === 'top')
  const right = usable.filter((p) => p.side === 'right' || p.side === 'bottom')
  const rows = Math.max(left.length, right.length)
  return {
    id,
    x,
    y,
    w: BOARD_W,
    h: 46 + rows * PIN_H,
    title: b.name,
    sub: b.model,
    color: b.art.pcb,
    pins: [
      ...left.map((p, i) => ({ name: p.name, role: p.kind, side: 'l' as const, y: 40 + i * PIN_H })),
      ...right.map((p, i) => ({ name: p.name, role: p.kind, side: 'r' as const, y: 40 + i * PIN_H })),
    ],
  }
}

function partBox(part: Part, id: string, label: string, x: number, y: number, side: 'l' | 'r'): Box {
  return {
    id,
    x,
    y,
    w: PART_W,
    h: 40 + part.pins.length * PIN_H,
    title: label || part.model,
    sub: part.model,
    color: part.art.color,
    pins: part.pins.map((p, i) => ({ name: p.name, role: p.role, side, y: 38 + i * PIN_H })),
  }
}

const COLS: Record<string, number> = {
  sensor: -1,
  display: -1,
  comms: -1,
  camera: -1,
  passive: -1,
  driver: 1,
  power: 2,
  actuator: 2,
  protection: 2,
}

function layout(p: Project): Box[] {
  const ctl = p.hardware.controllers[0]
  const board = ctl ? getBoard(ctl.boardId) : undefined
  const out: Box[] = []
  if (ctl && board) out.push(boardBox(board, ctl.id, 0, 0))
  const yAt: Record<number, number> = {}
  for (const pi of p.hardware.parts) {
    const part = getPart(pi.partId)
    if (!part) continue
    const col = COLS[part.category] ?? 1
    const x = col === -1 ? -PART_W - 110 : col === 1 ? BOARD_W + 110 : BOARD_W + PART_W + 230
    const y = yAt[col] ?? 0
    const custom = pi.position.x !== 0 || pi.position.y !== 0
    const box = partBox(
      part,
      pi.id,
      pi.label,
      custom ? pi.position.x : x,
      custom ? pi.position.y : y,
      col === -1 ? 'r' : 'l',
    )
    yAt[col] = y + box.h + 24
    out.push(box)
  }
  return out
}

export function WiringView() {
  const project = useStudio((s) => s.project)
  const commit = useStudio((s) => s.commit)
  const edit = useStudio((s) => s.edit)
  const [pending, setPending] = useState<{ node: string; pin: string } | undefined>()
  const [selWire, setSelWire] = useState<string | undefined>()
  const [hot, setHot] = useState<Issue | undefined>()
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number; x: number; y: number } | undefined>()
  const svgRef = useRef<SVGSVGElement>(null)

  const v = useMemo(() => validate(project), [project])
  const boxes = useMemo(() => {
    const b = layout(project)
    if (drag) {
      const box = b.find((x) => x.id === drag.id)
      if (box) {
        box.x = drag.x
        box.y = drag.y
      }
    }
    return b
  }, [project, drag])

  const pinAt = useMemo(() => {
    const m = new Map<string, PinPos>()
    for (const b of boxes)
      for (const p of b.pins)
        m.set(`${b.id}.${p.name}`, { x: p.side === 'l' ? b.x : b.x + b.w, y: b.y + p.y, side: p.side })
    return m
  }, [boxes])

  const hotRefs = new Set(hot?.refs ?? [])
  const xs = boxes.flatMap((b) => [b.x, b.x + b.w])
  const ys = boxes.flatMap((b) => [b.y, b.y + b.h])
  const vb = { x: Math.min(...xs, 0) - 60, y: Math.min(...ys, 0) - 40, w: 0, h: 0 }
  vb.w = Math.max(...xs, BOARD_W) + 60 - vb.x
  vb.h = Math.max(...ys, 300) + 40 - vb.y

  const toSvg = (e: React.PointerEvent) => {
    const svg = svgRef.current
    if (!svg) return { x: 0, y: 0 }
    const pt = svg.createSVGPoint()
    pt.x = e.clientX
    pt.y = e.clientY
    const r = pt.matrixTransform(svg.getScreenCTM()?.inverse())
    return { x: r.x, y: r.y }
  }

  const clickPin = (node: string, pin: string, role: string) => {
    if (!pending) return setPending({ node, pin })
    if (pending.node === node && pending.pin === pin) return setPending(undefined)
    const a = pending
    edit((d) => {
      d.hardware.wires.push({
        id: `w${Date.now().toString(36)}`,
        from: a,
        to: { node, pin },
        color: ROLE_COLOR[role] ?? '#1A8CFF',
        waypoints: [],
      })
    })
    setPending(undefined)
  }

  const runAutowire = () => {
    const w = autowire(project)
    const s = autoSafety(w.project, w.control)
    commit(s.project)
  }

  const board = project.hardware.controllers[0]

  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Board"
            className="rounded-full border-2 border-[var(--edge)] bg-[var(--surface)] px-3 py-1.5 text-sm font-semibold"
            value={board?.boardId ?? ''}
            onChange={(e) =>
              edit((d) => {
                if (d.hardware.controllers[0]) d.hardware.controllers[0].boardId = e.target.value
                else
                  d.hardware.controllers.push({
                    id: 'mcu',
                    boardId: e.target.value,
                    label: 'Controller',
                    position: { x: 0, y: 0 },
                  })
              })
            }
          >
            {!board && <option value="">Pick a board…</option>}
            {boards.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Add part"
            className="rounded-full border-2 border-[var(--edge)] bg-[var(--surface)] px-3 py-1.5 text-sm"
            value=""
            onChange={(e) => {
              const part = getPart(e.target.value)
              if (!part) return
              edit((d) => {
                let id = part.id.split('-')[0] ?? 'part'
                let n = 1
                while (d.hardware.parts.some((x) => x.id === `${id}${n}`)) n++
                id = `${id}${n}`
                d.hardware.parts.push({
                  id,
                  partId: part.id,
                  label: part.model,
                  position: { x: 0, y: 0 },
                  rotation: 0,
                  binding: {},
                  params: {},
                })
              })
            }}
          >
            <option value="">+ Part</option>
            {['sensor', 'actuator', 'driver', 'power', 'passive', 'protection', 'display', 'comms'].map(
              (cat) => (
                <optgroup key={cat} label={cat}>
                  {catalogParts
                    .filter((p) => p.category === cat)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </optgroup>
              ),
            )}
          </select>
          <button
            type="button"
            onClick={runAutowire}
            className="rounded-full border-2 border-[var(--edge)] bg-[var(--color-sun)] px-4 py-1.5 text-sm font-bold text-[var(--color-ink)] shadow-[var(--shadow-tile)]"
          >
            Auto-wire
          </button>
          {selWire && (
            <button
              type="button"
              onClick={() => {
                edit((d) => {
                  d.hardware.wires = d.hardware.wires.filter((w) => w.id !== selWire)
                })
                setSelWire(undefined)
              }}
              className="rounded-full border-2 border-[var(--edge)] bg-[var(--color-bloom)] px-4 py-1.5 text-sm font-bold text-white"
            >
              Delete wire
            </button>
          )}
          {pending && (
            <span className="font-mono text-xs">
              {pending.node}.{pending.pin} → pick a pin
            </span>
          )}
        </div>

        <div className="overflow-auto rounded-[var(--radius-tile)] border-2 border-[var(--edge)] bg-[#efe7d6] shadow-[var(--shadow-tile)]">
          <svg
            ref={svgRef}
            viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
            className="h-[min(70vh,760px)] w-full min-w-[720px]"
            role="img"
            aria-label="Wiring diagram"
            onPointerMove={(e) => {
              if (!drag) return
              const pt = toSvg(e)
              setDrag({ ...drag, x: pt.x - drag.dx, y: pt.y - drag.dy })
            }}
            onPointerUp={() => {
              if (!drag) return
              const d0 = drag
              setDrag(undefined)
              edit((d) => {
                const pi = d.hardware.parts.find((x) => x.id === d0.id)
                if (pi) pi.position = { x: Math.round(d0.x) || 1, y: Math.round(d0.y) || 1 }
              })
            }}
          >
            {project.hardware.wires.map((w) => {
              const a = pinAt.get(`${w.from.node}.${w.from.pin}`)
              const b = pinAt.get(`${w.to.node}.${w.to.pin}`)
              if (!a || !b) return null
              const k = Math.max(40, Math.abs(b.x - a.x) * 0.45)
              const ca = a.side === 'l' ? a.x - k : a.x + k
              const cb = b.side === 'l' ? b.x - k : b.x + k
              const d = `M${a.x},${a.y} C${ca},${a.y} ${cb},${b.y} ${b.x},${b.y}`
              const sel = selWire === w.id
              return (
                <g
                  key={w.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Wire ${w.from.node}.${w.from.pin} to ${w.to.node}.${w.to.pin}`}
                  onClick={() => setSelWire(sel ? undefined : w.id)}
                  onKeyDown={(e) => e.key === 'Enter' && setSelWire(sel ? undefined : w.id)}
                  className="cursor-pointer"
                >
                  <path d={d} stroke="transparent" strokeWidth={10} fill="none" />
                  <path d={d} stroke="#fff8" strokeWidth={sel ? 6 : 4.5} fill="none" />
                  <path
                    d={d}
                    stroke={w.color}
                    strokeWidth={sel ? 4 : 2.5}
                    fill="none"
                    strokeLinecap="round"
                  />
                </g>
              )
            })}
            {boxes.map((b) => {
              const isBoard = b.id === board?.id
              const bad = hotRefs.has(b.id)
              return (
                <g key={b.id}>
                  <rect
                    x={b.x}
                    y={b.y}
                    width={b.w}
                    height={b.h}
                    rx={10}
                    fill={b.color}
                    stroke={bad ? 'var(--color-bloom)' : '#14110f'}
                    strokeWidth={bad ? 4 : 2}
                    onPointerDown={(e) => {
                      if (isBoard) return
                      const pt = toSvg(e)
                      setDrag({ id: b.id, dx: pt.x - b.x, dy: pt.y - b.y, x: b.x, y: b.y })
                    }}
                    className={isBoard ? '' : 'cursor-move'}
                  />
                  <text
                    x={b.x + 10}
                    y={b.y + 18}
                    fontSize={13}
                    fontWeight={700}
                    fill={ink(b.color)}
                    pointerEvents="none"
                  >
                    {clip(b.title, 22)}
                  </text>
                  <text
                    x={b.x + 10}
                    y={b.y + 31}
                    fontSize={9.5}
                    fill={ink(b.color)}
                    fillOpacity={0.8}
                    className="font-mono"
                    pointerEvents="none"
                  >
                    {clip(`${b.id} · ${b.sub}`, 26)}
                  </text>
                  {b.pins.map((p) => {
                    const key = `${b.id}.${p.name}`
                    const pos = pinAt.get(key) as PinPos
                    const isPending = pending?.node === b.id && pending.pin === p.name
                    const flagged = hotRefs.has(key)
                    return (
                      <g
                        key={p.name}
                        className="cursor-crosshair"
                        onClick={() => clickPin(b.id, p.name, p.role)}
                        onKeyDown={(e) => e.key === 'Enter' && clickPin(b.id, p.name, p.role)}
                        tabIndex={0}
                        role="button"
                        aria-label={`${b.id} pin ${p.name}`}
                      >
                        <circle
                          cx={pos.x}
                          cy={pos.y}
                          r={isPending || flagged ? 6 : 4.2}
                          fill={isPending ? 'var(--color-sun)' : '#d9c9a8'}
                          stroke={flagged ? 'var(--color-bloom)' : '#14110f'}
                          strokeWidth={flagged ? 3 : 1.5}
                        />
                        <text
                          x={p.side === 'l' ? pos.x + 9 : pos.x - 9}
                          y={pos.y + 3.5}
                          fontSize={9.5}
                          textAnchor={p.side === 'l' ? 'start' : 'end'}
                          fill={ink(b.color)}
                          className="font-mono"
                          pointerEvents="none"
                        >
                          {p.name}
                        </text>
                      </g>
                    )
                  })}
                </g>
              )
            })}
          </svg>
        </div>
      </div>

      <aside className="flex flex-col gap-3">
        <Card title={v.ok ? 'All checks pass' : `${v.errors.length} to fix`}>
          <div className="flex gap-2 text-sm font-semibold">
            <Badge n={v.errors.length} color="var(--color-bloom)" label="errors" />
            <Badge n={v.warnings.length} color="var(--color-sun)" label="warnings" />
            <Badge n={v.infos.length} color="var(--color-water)" label="notes" />
          </div>
          {v.exportBlocked && (
            <p className="mt-2 rounded-lg bg-[var(--color-bloom)] px-2 py-1 text-xs font-bold text-white">
              Unsafe: firmware export is locked until safety errors are fixed.
            </p>
          )}
        </Card>
        <ul className="flex max-h-[60vh] flex-col gap-2 overflow-auto pr-1">
          {v.all.map((i, n) => (
            <li key={`${i.code}${n}`}>
              <button
                type="button"
                onMouseEnter={() => setHot(i)}
                onMouseLeave={() => setHot(undefined)}
                onFocus={() => setHot(i)}
                onBlur={() => setHot(undefined)}
                className="w-full rounded-xl border-2 border-[var(--edge)] bg-[var(--surface)] p-2 text-left text-xs"
                style={{
                  borderLeftWidth: 8,
                  borderLeftColor:
                    i.severity === 'error'
                      ? 'var(--color-bloom)'
                      : i.severity === 'warning'
                        ? 'var(--color-sun)'
                        : 'var(--color-water)',
                }}
              >
                <span className="font-mono text-[10px] uppercase opacity-60">
                  {i.severity} · {i.code}
                  {i.safety ? ' · safety' : ''}
                </span>
                <span className="block">{i.message}</span>
                {i.fix && <span className="mt-1 block opacity-70">→ {i.fix}</span>}
              </button>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  )
}

function Badge({ n, color, label }: { n: number; color: string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <span
        className="inline-block size-3 rounded-full border border-[var(--edge)]"
        style={{ background: color }}
      />
      <span className="font-mono">{n}</span>
      <span className="opacity-70">{label}</span>
    </span>
  )
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** readable label colour on a part's body colour */
function ink(hex: string): string {
  const m = hex.replace('#', '')
  const v =
    m.length === 3
      ? m
          .split('')
          .map((c) => c + c)
          .join('')
      : m.slice(0, 6)
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(v.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ]
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return lum > 0.6 ? '#14110f' : '#fbf7ee'
}
