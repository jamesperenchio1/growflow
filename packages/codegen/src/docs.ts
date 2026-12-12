import { getBoard, getPart } from '@rootwire/catalog'
import type { Project } from '@rootwire/ir'
import type { Validation } from '@rootwire/sim'

export interface BomLine {
  qty: number
  maker: string
  model: string
  name: string
  catalogId: string
  notes: string[]
}

/** Exact bill of materials: maker + model number, no shop links. Wires and breadboard summarised. */
export function bom(p: Project): BomLine[] {
  const lines = new Map<string, BomLine>()
  const add = (catalogId: string, maker: string, model: string, name: string, note?: string) => {
    const l = lines.get(catalogId) ?? { qty: 0, maker, model, name, catalogId, notes: [] }
    l.qty++
    if (note && !l.notes.includes(note)) l.notes.push(note)
    lines.set(catalogId, l)
  }
  for (const c of p.hardware.controllers) {
    const b = getBoard(c.boardId)
    if (b) add(b.id, b.maker, b.model, b.name)
  }
  for (const pi of p.hardware.parts) {
    const part = getPart(pi.partId)
    if (!part) continue
    const note = typeof pi.params.ratingA === 'number' ? `${pi.params.ratingA} A fuse` : undefined
    add(part.id, part.generic ? 'Generic' : part.maker, part.model, part.name, note)
  }
  const out = [...lines.values()].sort((a, b) => a.name.localeCompare(b.name))
  const lv = p.hardware.wires.length
  if (lv)
    out.push({
      qty: lv,
      maker: 'Generic',
      model: '22 AWG solid / Dupont',
      name: 'Hook-up wires',
      catalogId: 'wire',
      notes: ['Red = V+, black = GND'],
    })
  const mains = p.hardware.parts.some((x) => getPart(x.partId)?.pins.some((pp) => pp.mains))
  if (mains)
    out.push({
      qty: 1,
      maker: 'Generic',
      model: 'IP65, earthed',
      name: 'Enclosure for mains parts',
      catalogId: 'enclosure',
      notes: ['Mains parts must be enclosed'],
    })
  return out
}

export function bomCsv(lines: BomLine[]): string {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
  return (
    [
      'Qty,Maker,Model,Part,Notes',
      ...lines.map((l) => [String(l.qty), l.maker, l.model, l.name, l.notes.join('; ')].map(esc).join(',')),
    ].join('\n') + '\n'
  )
}

/** One row per wire, in build order: power first, then ground, then signals, then loads. */
export function wiringSteps(
  p: Project,
): { step: number; from: string; to: string; color: string; note?: string }[] {
  const label = (node: string) =>
    p.hardware.controllers.find((c) => c.id === node)?.label ||
    p.hardware.parts.find((x) => x.id === node)?.label ||
    node
  const roleOf = (node: string, pin: string) =>
    getPart(p.hardware.parts.find((x) => x.id === node)?.partId ?? '')?.pins.find((x) => x.name === pin)
  const rank = (w: Project['hardware']['wires'][number]) => {
    const roles = [roleOf(w.from.node, w.from.pin), roleOf(w.to.node, w.to.pin)]
    if (roles.some((r) => r?.mains)) return 4
    if (roles.some((r) => r?.role === 'gnd' || r?.role === 'supply-')) return 1
    if (roles.some((r) => r?.role === 'vcc')) return 0
    if (
      roles.some(
        (r) => r?.role?.startsWith('load') || r?.role?.startsWith('contact') || r?.role === 'supply+',
      )
    )
      return 3
    return 2
  }
  return [...p.hardware.wires]
    .sort((a, b) => rank(a) - rank(b))
    .map((w, i) => ({
      step: i + 1,
      from: `${label(w.from.node)} ${w.from.pin}`,
      to: `${label(w.to.node)} ${w.to.pin}`,
      color: w.color,
      note: rank(w) === 4 ? 'MAINS: power off, licensed electrician' : undefined,
    }))
}

export function pinTable(p: Project): { controller: string; pin: string; to: string }[] {
  const rows: { controller: string; pin: string; to: string }[] = []
  for (const c of p.hardware.controllers)
    for (const w of p.hardware.wires) {
      const [mine, other] =
        w.from.node === c.id ? [w.from, w.to] : w.to.node === c.id ? [w.to, w.from] : [undefined, undefined]
      if (!mine || !other) continue
      const label = p.hardware.parts.find((x) => x.id === other.node)?.label ?? other.node
      rows.push({ controller: c.label || c.boardId, pin: mine.pin, to: `${label} ${other.pin}` })
    }
  return rows
}

export function buildGuide(p: Project, v: Validation, warnings: string[], runtime: string): string {
  const board = getBoard(p.hardware.controllers[0]?.boardId ?? '')
  const lines = bom(p)
  const steps = wiringSteps(p)
  const flash =
    runtime === 'arduino'
      ? `1. Install PlatformIO (VS Code extension or \`pip install platformio\`).
2. Put your Wi-Fi name and password in \`include/secrets.h\`.
3. Plug the board in by USB and run \`pio run -t upload\`, then \`pio device monitor\`.
   Or use **Flash** in Rootwire (Chrome or Edge) to do this from the browser.`
      : runtime === 'micropython'
        ? `1. Hold BOOTSEL, plug in the ${board?.name ?? 'board'}, and drop the MicroPython UF2 for it onto the drive.
2. Edit \`secrets.py\` with your Wi-Fi.
3. Copy every \`.py\` file to the board (Thonny, or \`mpremote cp *.py :\`). It starts on power-up.`
        : `1. Flash Raspberry Pi OS Lite and enable SSH.
2. Copy this folder to the Pi and run \`sh install.sh\`. It enables I2C and installs a service that starts on boot.
3. Watch it with \`journalctl -u rootwire -f\`.`
  const md = `# ${p.name}: build guide

Controller: **${board?.name ?? '?'}** (${board?.maker ?? ''} ${board?.model ?? ''})

## Parts
| Qty | Maker | Model | Part | Notes |
|---:|---|---|---|---|
${lines.map((l) => `| ${l.qty} | ${l.maker} | ${l.model} | ${l.name} | ${l.notes.join('; ')} |`).join('\n')}

## Wire it (power off)
| # | From | To | Colour | |
|---:|---|---|---|---|
${steps.map((s) => `| ${s.step} | ${s.from} | ${s.to} | ${s.color} | ${s.note ?? ''} |`).join('\n')}

## Flash it
${flash}

## Check it
- Open the serial monitor: one line of readings every 10 s.
- Compare with the Rootwire simulator: the same rules switch the same outputs.
- Test each failsafe once (unplug the sensor, lift the float) before leaving it alone.
${
  warnings.length || v.warnings.length
    ? `\n## Heads-up\n${[...warnings, ...v.warnings.map((w) => w.message)].map((w) => `- ${w}`).join('\n')}\n`
    : ''
}${
  v.infos.some((i) => i.code === 'electrician')
    ? '\n## Mains safety\nThis build switches mains voltage. Have a licensed electrician install and test the mains side, inside an earthed enclosure, behind a fuse and a 30 mA RCD/GFCI. Rootwire is not responsible for electrical installation.\n'
    : ''
}`
  return md
}
