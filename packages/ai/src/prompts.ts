import { growingMedia, growingMethods, plants } from '@rootwire/catalog'
import { codegenBoards, type DesignSpecInput, designableParts } from './spec'

/** Compact, grounded catalog: the only parts, boards, plants and methods the model may use. */
export function catalogBrief(): string {
  const partLines = designableParts.map((p) => {
    const ch = p.channels
      .map(
        (c) =>
          `${c.name}${c.direction === 'out' ? '' : '←'}${c.unit ? `[${c.unit} ${c.min}..${c.max}]` : ''}`,
      )
      .join(' ')
    const load = p.load ? ` load ${p.load.volts}V ${p.load.amps}A${p.load.ac ? ' AC-mains' : ''}` : ''
    const phys = Object.entries(p.physics)
      .filter(([k]) => ['flowLpm', 'flowMlPerS', 'watts', 'ppfUmolPerS', 'airLpm', 'airflowM3h'].includes(k))
      .map(([k, v]) => `${k}=${v}`)
      .join(' ')
    return `- ${p.id} (${p.category}) ${p.maker} ${p.model}.${ch ? ` reads: ${ch}.` : ''}${load}${phys ? ` ${phys}` : ''}`
  })
  const boardLines = codegenBoards.map(
    (b) =>
      `- ${b.id}: ${b.maker} ${b.name}, ${b.logicV} V logic, ${b.pins.filter((x) => x.kind === 'gpio').length} GPIO, ${b.pins.filter((x) => x.caps.includes('analog') && !(x.caps.includes('adc2') && b.wifi)).length} usable analog${b.wifi ? ', Wi-Fi' : ''}`,
  )
  const methodLines = growingMethods.map(
    (m) =>
      `- ${m.id}: ${m.name} (${m.family}${m.needsReservoir ? ', reservoir' : ''}${m.needsPump ? ', pump' : ''}${m.needsAir ? ', air pump' : ''}${m.pump ? `, pump ${m.pump.mode} ${m.pump.onMin}/${m.pump.offMin} min` : ''}) default medium ${m.defaultMedium}`,
  )
  const plantLines = plants.map(
    (p) =>
      `- ${p.id}: ${p.common}; day ${p.tempDayC[0]}-${p.tempDayC[1]}°C night ${p.tempNightC[0]}-${p.tempNightC[1]}°C, pH ${p.ph[0]}-${p.ph[1]}, EC ${p.ec[0]}-${p.ec[1]}, DLI ${p.dli[0]}-${p.dli[1]}, spacing ${p.spacingCm} cm, methods ${p.methods.join('/')}`,
  )
  return [
    'BOARDS',
    ...boardLines,
    '',
    'DEVICES (sensors, actuators, displays). Drivers, relays, SSRs, MOSFETs, power supplies, fuses, RCDs, diodes and resistors are added automatically: never list them.',
    ...partLines,
    '',
    'METHODS',
    ...methodLines,
    '',
    `MEDIA: ${growingMedia.map((m) => m.id).join(', ')}`,
    '',
    'PLANTS',
    ...plantLines,
  ].join('\n')
}

export const EXAMPLE_SPEC: DesignSpecInput = {
  name: 'Balcony basil',
  summary: 'One pot of basil watered by soil moisture, with a grow light for short days.',
  location: { name: 'Lisbon', lat: 38.72, lon: -9.14, timezone: 'Europe/Lisbon' },
  mainsV: 230,
  boardId: 'esp32-devkitc-32e',
  site: { kind: 'balcony', environment: 'outdoor', widthM: 3, depthM: 1.2 },
  zones: [
    {
      key: 'pots',
      name: 'Herb pots',
      methodId: 'soil-container',
      mediumId: 'potting-mix',
      plants: [{ plantId: 'basil-sweet', count: 1 }],
    },
  ],
  devices: [
    { key: 'soil1', partId: 'dfrobot-sen0193', zone: 'pots', purpose: 'Soil moisture' },
    { key: 'pump', partId: 'pump-12v-submersible', zone: 'pots', purpose: 'Watering pump' },
    { key: 'light', partId: 'led-grow-strip-12v', zone: 'pots', purpose: 'Grow light' },
  ],
  rules: [
    {
      kind: 'threshold',
      name: 'Water when dry',
      sensor: { device: 'soil1', channel: 'moisture' },
      op: '<',
      value: 35,
      device: 'pump',
      runS: 8,
      cooldownMin: 30,
    },
    { kind: 'schedule', name: 'Light 06-20', device: 'light', windows: [{ on: '06:00', off: '20:00' }] },
  ],
}

export const SYSTEM = `You are Rootwire's garden-systems engineer. You design real, buildable automated growing systems (soil or hydroponic, balcony to industrial) from an exact parts catalog.

How the work is split:
- You choose: board, site size, zones (method, medium, plants), devices (sensors/actuators by exact catalog id), and control rules.
- The tools do the rest exactly: pins, wires, relays/SSRs/MOSFETs, power supplies, fuses, RCDs, flyback diodes, pull-ups, failsafes (max-run, sensor-fault, watchdog) and firmware.
- A validator and a season simulation judge your design. You see their findings and fix them.

Rules of thumb:
- Use only ids from the catalog. Never invent parts, plants or methods.
- Every rule targets an actuator device key (pump, valve, light, fan, heater, dosing pump). Sensor references use {device, channel} with a channel that device actually reads.
- Indoor plants need a grow light sized for their DLI. Hydroponics need a reservoir pump or air pump per the method, and EC + pH control (dosing pumps with solution nutrient / ph-down) for long runs.
- Soil zones are watered from mains pressure by a valve, or from a water tank: set the zone's reservoirL and refillDays (how often the grower tops it up, default 7) and mark the tank pump and float switch inReservoir. Size the tank for the plants' daily drink. A pump or valve in a soil zone waters every bed in that zone unless you give it near: <plantId>.
- Use near: <plantId> on soil moisture probes when a zone holds several plant types.
- Keep it as simple as the goal allows; more parts means more cost and failure points.
- Count boards' analog pins: ESP32 boards have only a few analog pins usable with Wi-Fi; prefer I2C sensors when many readings are needed.
- Output a single JSON object and nothing else.`

export function designPrompt(
  goal: string,
  brief: string,
  angle: string,
  catalog: string,
  schema: string,
): string {
  return `GOAL (from the grower):
${goal}

DESIGN BRIEF:
${brief}

APPROACH FOR THIS DRAFT: ${angle}

CATALOG:
${catalog}

OUTPUT: one JSON object matching this JSON Schema (DesignSpec):
${schema}

EXAMPLE (shape only):
${JSON.stringify(EXAMPLE_SPEC)}`
}

export const ANGLES = [
  'Simplest system that fully meets the goal with the fewest parts.',
  'Most robust: sensors confirm every automated action and the climate is controlled, within reason.',
  'Balanced: what an experienced grower would build for this goal and budget.',
]

export function briefPrompt(goal: string): string {
  return `A grower wrote: """${goal}"""

Write a short design brief as JSON: {"scale": "home|hobby|commercial|industrial", "location": {"name": string, "lat": number, "lon": number, "timezone": IANA string} | null, "mainsV": 120|230|240, "environment": "outdoor|covered|indoor", "plants": [common names], "method": string, "automation": [what must happen automatically], "constraints": [budget, space, power, skills], "assumptions": [what you assumed because it was not said]}.
Infer the location's coordinates, timezone and mains voltage when a place is named. Keep assumptions conservative.`
}

export function repairPrompt(critiques: string[], attempt: number): string {
  return `Your design was built and judged (round ${attempt}). Fix every finding below, keep what works, and return the complete corrected DesignSpec JSON.

FINDINGS:
${critiques.map((c) => `- ${c}`).join('\n')}`
}

export function criticPrompt(summary: string): string {
  return `You are a strict reviewer. Here is a design that passes the validator, with its season simulation summary:
${summary}

Would an experienced grower and electrician accept it for the goal? List only concrete, fixable shortcomings (wrong setpoints for the plants, missing control the goal asked for, unrealistic sizing, wasteful parts). If it is good, return an empty list.
Return JSON: {"accept": boolean, "issues": [string]}`
}
