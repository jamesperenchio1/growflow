import { type Board, getBoard, getPart, type Part, type PartPin } from '@rootwire/catalog'
import type { Project } from '@rootwire/ir'

/** A pin endpoint key: `${nodeId}.${pinName}` */
export type PinKey = string
export const pinKey = (node: string, pin: string): PinKey => `${node}.${pin}`

export interface NodeInfo {
  id: string
  kind: 'controller' | 'part'
  catalogId: string
  board?: Board
  part?: Part
  label: string
}

export interface Net {
  id: number
  pins: PinKey[]
}

export interface Netlist {
  nodes: Map<string, NodeInfo>
  nets: Net[]
  netOf: Map<PinKey, number>
  /** wires that reference unknown nodes or pins */
  dangling: { wireId: string; end: string; reason: string }[]
  /** pins that have at least one wire */
  wired: Set<PinKey>
}

class UnionFind {
  parent = new Map<string, string>()
  find(a: string): string {
    if (!this.parent.has(a)) this.parent.set(a, a)
    let r = a
    while (this.parent.get(r) !== r) r = this.parent.get(r) as string
    let x = a
    while (this.parent.get(x) !== r) {
      const n = this.parent.get(x) as string
      this.parent.set(x, r)
      x = n
    }
    return r
  }
  union(a: string, b: string) {
    const ra = this.find(a)
    const rb = this.find(b)
    if (ra !== rb) this.parent.set(ra, rb)
  }
}

export function buildNetlist(p: Project): Netlist {
  const nodes = new Map<string, NodeInfo>()
  for (const c of p.hardware.controllers) {
    const board = getBoard(c.boardId)
    nodes.set(c.id, {
      id: c.id,
      kind: 'controller',
      catalogId: c.boardId,
      board,
      label: c.label || board?.name || c.id,
    })
  }
  for (const pi of p.hardware.parts) {
    const part = getPart(pi.partId)
    nodes.set(pi.id, {
      id: pi.id,
      kind: 'part',
      catalogId: pi.partId,
      part,
      label: pi.label || part?.name || pi.id,
    })
  }

  const uf = new UnionFind()
  const dangling: Netlist['dangling'] = []
  const wired = new Set<PinKey>()

  const pinExists = (node: NodeInfo, pin: string) =>
    node.board
      ? node.board.pins.some((x) => x.name === pin)
      : (node.part?.pins.some((x) => x.name === pin) ?? false)

  for (const w of p.hardware.wires) {
    let ok = true
    for (const [label, end] of [
      ['from', w.from],
      ['to', w.to],
    ] as const) {
      const node = nodes.get(end.node)
      if (!node) {
        dangling.push({ wireId: w.id, end: label, reason: `unknown node "${end.node}"` })
        ok = false
      } else if (!node.board && !node.part) {
        dangling.push({
          wireId: w.id,
          end: label,
          reason: `"${end.node}" uses unknown catalog id ${node.catalogId}`,
        })
        ok = false
      } else if (!pinExists(node, end.pin)) {
        dangling.push({ wireId: w.id, end: label, reason: `${node.label} has no pin "${end.pin}"` })
        ok = false
      }
    }
    if (!ok) continue
    const a = pinKey(w.from.node, w.from.pin)
    const b = pinKey(w.to.node, w.to.pin)
    wired.add(a)
    wired.add(b)
    uf.union(a, b)
  }

  // On boards, all GND pins are one net already (dedupe in catalog). Nothing else is internally joined.
  const groups = new Map<string, PinKey[]>()
  for (const k of wired) {
    const r = uf.find(k)
    const g = groups.get(r)
    if (g) g.push(k)
    else groups.set(r, [k])
  }
  const nets: Net[] = []
  const netOf = new Map<PinKey, number>()
  let i = 0
  for (const pins of groups.values()) {
    const net = { id: i++, pins: pins.sort() }
    nets.push(net)
    for (const k of pins) netOf.set(k, net.id)
  }
  return { nodes, nets, netOf, dangling, wired }
}

export function splitKey(k: PinKey): { node: string; pin: string } {
  const i = k.indexOf('.')
  return { node: k.slice(0, i), pin: k.slice(i + 1) }
}

/** Catalog pin definition for a key. */
export function pinDef(nl: Netlist, k: PinKey) {
  const { node, pin } = splitKey(k)
  const n = nl.nodes.get(node)
  if (!n) return undefined
  if (n.board) {
    const bp = n.board.pins.find((x) => x.name === pin)
    return bp ? { node: n, boardPin: bp } : undefined
  }
  const pp = n.part?.pins.find((x) => x.name === pin)
  return pp ? { node: n, partPin: pp as PartPin } : undefined
}

/** All pin keys on the same net as `k` (including k), or just [k] if unwired. */
export function peers(nl: Netlist, k: PinKey): PinKey[] {
  const id = nl.netOf.get(k)
  return id === undefined ? [k] : (nl.nets[id]?.pins ?? [k])
}

export type NetClass =
  | { kind: 'supply'; volts: number; source: PinKey }
  | { kind: 'ground' }
  | { kind: 'mains-l' | 'mains-n' | 'mains-pe' }
  | { kind: 'signal' }

/**
 * Classify what a net carries, from the sources on it: board power pins, PSU outputs, grounds, mains.
 * Returns every class seen so the ERC can detect conflicts (shorts).
 */
export function classifyNet(nl: Netlist, net: Net): NetClass[] {
  const out: NetClass[] = []
  for (const k of net.pins) {
    const d = pinDef(nl, k)
    if (!d) continue
    if (d.boardPin) {
      if (d.boardPin.kind === 'power' && d.boardPin.supplyV !== undefined)
        out.push({ kind: 'supply', volts: d.boardPin.supplyV, source: k })
      if (d.boardPin.kind === 'ground') out.push({ kind: 'ground' })
    } else if (d.partPin) {
      const role = d.partPin.role
      const part = d.node.part
      if (role === 'supply+' && part?.output)
        out.push({ kind: 'supply', volts: part.output.volts, source: k })
      if (role === 'supply-') out.push({ kind: 'ground' })
      if (role === 'ac-l' && part?.category === 'power') out.push({ kind: 'mains-l' })
      if (role === 'ac-n' && part?.category === 'power') out.push({ kind: 'mains-n' })
      if (role === 'ac-pe') out.push({ kind: 'mains-pe' })
    }
  }
  return out
}
