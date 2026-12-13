import { fixtures, type Project, type ProjectInput, parseProject } from '@rootwire/ir'
import { describe, expect, test } from 'vitest'
import { createSimulation, inWindow, newControllerState, syntheticWeather, tick, validate } from './index'

const load = (f: ProjectInput): Project => {
  const r = parseProject(f)
  if (!r.ok) throw new Error(r.error)
  return r.project
}
const clone = (p: Project): Project => structuredClone(p)
const fx = Object.fromEntries(Object.entries(fixtures).map(([k, v]) => [k, load(v)])) as Record<
  keyof typeof fixtures,
  Project
>

const wire = (p: Project, a: string, pa: string, b: string, pb: string) =>
  p.hardware.wires.push({
    id: `t${p.hardware.wires.length}`,
    from: { node: a, pin: pa },
    to: { node: b, pin: pb },
    color: '#000',
    waypoints: [],
  })
const unwire = (p: Project, pred: (from: string, to: string) => boolean) => {
  p.hardware.wires = p.hardware.wires.filter(
    (w) => !pred(`${w.from.node}.${w.from.pin}`, `${w.to.node}.${w.to.pin}`),
  )
}
const rewire = (p: Project, oldEnd: string, newEnd: string) => {
  for (const w of p.hardware.wires)
    for (const e of [w.from, w.to])
      if (`${e.node}.${e.pin}` === oldEnd) {
        const [n, pin] = newEnd.split('.') as [string, string]
        e.node = n
        e.pin = pin
      }
}
const codes = (p: Project) => validate(p).all.map((i) => `${i.severity}:${i.code}`)

describe('validation', () => {
  test.each(Object.keys(fx))('fixture %s has no errors', (k) => {
    const v = validate(fx[k as keyof typeof fx])
    expect(v.errors.map((e) => e.message)).toEqual([])
    expect(v.exportBlocked).toBe(false)
  })

  const faults: [string, keyof typeof fx, (p: Project) => void, string, boolean?][] = [
    [
      'sensor ground removed',
      'balconyBasil',
      (p) => unwire(p, (_a, b) => b === 'soil1.GND'),
      'error:unconnected',
    ],
    [
      'analog on ADC2 with Wi-Fi',
      'balconyBasil',
      (p) => rewire(p, 'mcu.GPIO34', 'mcu.GPIO25'),
      'error:adc2-wifi',
    ],
    ['flash pin used', 'balconyBasil', (p) => rewire(p, 'mcu.GPIO26', 'mcu.GPIO6'), 'error:reserved-pin'],
    [
      'relay on input-only pin',
      'balconyBasil',
      (p) => rewire(p, 'mcu.GPIO26', 'mcu.GPIO35'),
      'error:input-only',
    ],
    [
      '5 V sensor into 3.3 V ADC',
      'balconyBasil',
      (p) => {
        unwire(p, (_a, b) => b === 'soil1.VCC')
        wire(p, 'mcu', '5V', 'soil1', 'VCC')
      },
      'error:logic-level',
    ],
    ['3V3 shorted to GND', 'balconyBasil', (p) => wire(p, 'mcu', '3V3', 'mcu', 'GND'), 'error:short', true],
    [
      'pump straight on a GPIO',
      'balconyBasil',
      (p) => wire(p, 'mcu', 'GPIO26', 'pump', '+'),
      'error:gpio-overcurrent',
      true,
    ],
    [
      'LED strip on 24 V',
      'balconyBasil',
      (p) => {
        const psu = p.hardware.parts.find((x) => x.id === 'psu')
        if (psu) psu.partId = 'meanwell-lrs-100-24'
      },
      'error:load-voltage',
      true,
    ],
    [
      'PSU overloaded',
      'balconyBasil',
      (p) => {
        for (const i of [2, 3]) {
          p.hardware.parts.push({
            id: `l${i}`,
            partId: 'led-grow-strip-12v',
            label: `L${i}`,
            position: { x: 0, y: 0 },
            rotation: 0,
            binding: {},
            params: {},
          })
          wire(p, 'psu', 'V+', `l${i}`, '+')
          wire(p, `l${i}`, '-', 'psu', 'V-')
        }
      },
      'error:psu-overload',
      true,
    ],
    [
      'pump max-run removed',
      'balconyBasil',
      (p) => {
        p.program.failsafes = p.program.failsafes.filter((f) => f.kind !== 'max-run')
      },
      'error:missing-max-run',
      true,
    ],
    [
      'rule on missing part',
      'balconyBasil',
      (p) => {
        const r = p.program.rules[0]
        if (r && 'sensor' in r) r.sensor = { partId: 'ghost', channel: 'moisture' }
      },
      'error:unknown-signal',
    ],
    [
      'wire to a pin that does not exist',
      'balconyBasil',
      (p) => wire(p, 'mcu', 'GPIO99', 'soil1', 'AOUT'),
      'error:bad-wire',
    ],
    [
      'hobby relay switching mains heater',
      'greenhouseTomatoes',
      (p) => {
        const ssr = p.hardware.parts.find((x) => x.id === 'ssr')
        if (ssr) ssr.partId = 'relay-module-1ch-5v'
        rewire(p, 'ssr.IN+', 'ssr.IN')
        rewire(p, 'ssr.IN-', 'ssr.GND')
        rewire(p, 'ssr.L1', 'ssr.COM')
        rewire(p, 'ssr.T2', 'ssr.NO')
        wire(p, 'mcu', '5V', 'ssr', 'VCC')
      },
      'error:hobby-relay-mains',
      true,
    ],
    [
      'RCD missing',
      'greenhouseTomatoes',
      (p) => {
        p.hardware.parts = p.hardware.parts.filter((x) => x.id !== 'rcd')
        unwire(p, (a, b) => a.startsWith('rcd.') || b.startsWith('rcd.'))
        wire(p, 'mains', 'L', 'fuse', '1')
        wire(p, 'heater', 'N', 'mains', 'N')
      },
      'error:mains-rcd',
      true,
    ],
    [
      'fuse missing',
      'greenhouseTomatoes',
      (p) => {
        p.hardware.parts = p.hardware.parts.filter((x) => x.id !== 'fuse')
        unwire(p, (a, b) => a.startsWith('fuse.') || b.startsWith('fuse.'))
        wire(p, 'rcd', 'L_OUT', 'ssr', 'L1')
      },
      'error:mains-fuse',
      true,
    ],
    [
      'heater not earthed',
      'greenhouseTomatoes',
      (p) => unwire(p, (a) => a === 'heater.PE'),
      'error:no-earth',
      true,
    ],
    [
      'heater without cut-out',
      'greenhouseTomatoes',
      (p) => {
        p.program.failsafes = p.program.failsafes.filter((f) => f.kind !== 'interlock')
      },
      'error:missing-overheat',
      true,
    ],
    [
      'two SHT45 at 0x44 on one bus',
      'nftStrawberries',
      (p) => {
        p.hardware.parts.push({
          id: 'air2',
          partId: 'sensirion-sht45',
          label: 'Air 2',
          position: { x: 0, y: 0 },
          rotation: 0,
          binding: {},
          params: {},
        })
        wire(p, 'mcu', '3V3', 'air2', 'VCC')
        wire(p, 'mcu', 'GND', 'air2', 'GND')
        wire(p, 'mcu', 'GP4', 'air2', 'SDA')
        wire(p, 'mcu', 'GP5', 'air2', 'SCL')
      },
      'error:i2c-address',
    ],
    [
      'SHT45 on 5 V',
      'nftStrawberries',
      (p) => {
        unwire(p, (_a, b) => b === 'air.VCC')
        wire(p, 'mcu', 'VBUS', 'air', 'VCC')
      },
      'error:overvoltage',
    ],
    [
      'MOSFET fan without flyback diode',
      'nftStrawberries',
      (p) => {
        p.hardware.parts = p.hardware.parts.filter((x) => x.id !== 'diode')
        unwire(p, (a) => a.startsWith('diode.'))
      },
      'error:flyback',
    ],
    [
      'MOSFET gate pull-down missing',
      'nftStrawberries',
      (p) => {
        p.hardware.parts = p.hardware.parts.filter((x) => x.id !== 'gateR')
        unwire(p, (a) => a.startsWith('gateR.'))
      },
      'warning:gate-pulldown',
    ],
    [
      '1-Wire pull-up missing',
      'dwcLettuce',
      (p) => {
        p.hardware.parts = p.hardware.parts.filter((x) => x.id !== 'pullup')
        unwire(p, (a) => a.startsWith('pullup.'))
      },
      'error:missing-pullup',
    ],
    [
      'band low above high',
      'nftStrawberries',
      (p) => {
        const r = p.program.rules.find((x) => x.kind === 'band')
        if (r && r.kind === 'band') [r.low, r.high] = [r.high, r.low]
      },
      'error:band-order',
    ],
    [
      'indoor zone without light',
      'nftStrawberries',
      (p) => {
        p.hardware.parts = p.hardware.parts.filter((x) => x.id !== 'light')
        unwire(p, (a, b) => a.startsWith('light.') || b.startsWith('light.'))
      },
      'warning:no-light',
    ],
  ]

  test(`catches ${faults.length} seeded faults`, () => expect(faults.length).toBeGreaterThanOrEqual(20))

  test.each(faults)('catches: %s', (_name, key, mutate, code, safety) => {
    const p = clone(fx[key])
    mutate(p)
    expect(codes(p)).toContain(code)
    if (safety) expect(validate(p).exportBlocked).toBe(true)
  })
})

describe('controller', () => {
  test('schedule windows wrap midnight', () => {
    expect(inWindow(23 * 3600, '22:00', '06:00')).toBe(true)
    expect(inWindow(5 * 3600, '22:00', '06:00')).toBe(true)
    expect(inWindow(12 * 3600, '22:00', '06:00')).toBe(false)
    expect(inWindow(6 * 3600, '06:00', '20:00')).toBe(true)
    expect(inWindow(20 * 3600, '06:00', '20:00')).toBe(false)
  })

  test('interval duty is exact regardless of step size', () => {
    const p = fx.nftStrawberries
    for (const dt of [1, 60, 600]) {
      const st = newControllerState()
      let onS = 0
      for (let t = dt; t <= 86400; t += dt)
        onS += (tick(p.program, st, { 'air.humidity': 65 }, t, dt).outputs['relayPump.switch'] ?? 0) * dt
      expect(onS).toBeCloseTo(43200, 0)
    }
  })

  test('band rule has hysteresis', () => {
    const p = fx.nftStrawberries
    const st = newControllerState()
    const fan = (rh: number, t: number) =>
      tick(p.program, st, { 'air.humidity': rh }, t, 60).outputs['mosfet.pwm']
    expect(fan(70, 60)).toBe(0)
    expect(fan(76, 120)).toBe(1)
    expect(fan(70, 180)).toBe(1) // still above low
    expect(fan(59, 240)).toBe(0)
    expect(fan(70, 300)).toBe(0)
  })

  test('threshold runs once then cools down', () => {
    const p = fx.balconyBasil
    const st = newControllerState()
    const pump: number[] = []
    for (let t = 1; t <= 120; t++)
      pump.push(tick(p.program, st, { 'soil1.moisture': 20 }, t, 1).outputs['relayPump.switch'] ?? 0)
    expect(pump.filter((x) => x > 0).length).toBe(8)
    expect(pump.slice(0, 8).every((x) => x === 1)).toBe(true)
  })

  test('sensor fault and max-run force outputs off', () => {
    const p = clone(fx.balconyBasil)
    const st = newControllerState()
    expect(tick(p.program, st, { 'soil1.moisture': Number.NaN }, 60, 1).outputs['relayPump.switch']).toBe(0)
    // a rule that would run 60 s is cut at the 30 s max-run
    const r = p.program.rules[0]
    if (r?.kind === 'threshold') r.runS = 60
    const st2 = newControllerState()
    let on = 0
    for (let t = 1; t <= 120; t++)
      on += tick(p.program, st2, { 'soil1.moisture': 20 }, t, 1).outputs['relayPump.switch'] ?? 0
    expect(on).toBe(30)
    expect(st2.trips.f1).toBe(1)
  })

  test('interlock blocks dosing when the reservoir is low', () => {
    const p = fx.dwcLettuce
    const res = tick(
      p.program,
      newControllerState(),
      { 'ec.ec': 0.5, 'ph.ph': 7, 'float.level': 0, 'wtemp.temperature': 20 },
      3600,
      1,
    )
    expect(res.outputs['relayDoseA.switch']).toBe(0)
    expect(res.outputs['relayPhDown.switch']).toBe(0)
    expect(res.active).toContain('f1')
  })
})

describe('simulation', () => {
  test('dry → pump → wet → stop', () => {
    const sim = createSimulation(fx.balconyBasil, { seed: 7, noise: false })
    const bed = sim.world.beds.get('b1')
    if (!bed) throw new Error('bed')
    bed.waterL = bed.wiltL * 1.6 // dry
    const before = (bed.waterL / bed.satL) * 100
    expect(before).toBeLessThan(35)
    sim.runFor(60, 1)
    const on = sim.events.filter((e) => e.kind === 'actuator' && e.signal === 'relayPump.switch')
    expect(on[0]).toMatchObject({ on: true, why: 'r_water' })
    expect(on[1]).toMatchObject({ on: false })
    expect((on[1]?.t ?? 0) - (on[0]?.t ?? 0)).toBe(8)
    expect((bed.waterL / bed.satL) * 100).toBeGreaterThan(before + 5)
    // the pump keeps watering in cool-down cycles until the medium is wet, then stays off
    sim.runFor(6 * 3600, 10)
    expect(sim.readings['soil1.moisture']).toBeGreaterThan(35)
    const n = sim.events.filter((e) => e.kind === 'actuator' && e.signal === 'relayPump.switch').length
    sim.runFor(3600, 10)
    expect(sim.events.filter((e) => e.kind === 'actuator' && e.signal === 'relayPump.switch').length).toBe(n)
  })

  test('is deterministic for a seed', () => {
    const a = createSimulation(fx.dwcLettuce, { seed: 3 })
    const b = createSimulation(fx.dwcLettuce, { seed: 3 })
    a.runFor(3 * 86400, 120)
    b.runFor(3 * 86400, 120)
    expect(a.snapshot()).toEqual(b.snapshot())
    expect(a.events).toEqual(b.events)
  })

  test('dosing holds EC and pH near target for two weeks', () => {
    const sim = createSimulation(fx.dwcLettuce, { seed: 5 })
    sim.runFor(14 * 86400, 60)
    const r = sim.world.reservoirs.get('res1')
    expect(r?.ec).toBeGreaterThan(1.0)
    expect(r?.ec).toBeLessThan(1.4)
    expect(r?.ph).toBeGreaterThan(5.7)
    expect(r?.ph).toBeLessThan(6.3)
  })

  test('greenhouse heater keeps nights above the band floor', () => {
    const sim = createSimulation(fx.greenhouseTomatoes, { seed: 1, startDate: '2026-11-15' })
    let min = 99
    sim.runFor(86400, 60)
    for (let i = 0; i < 7 * 24 * 12; i++) {
      sim.step(300)
      min = Math.min(min, sim.world.zones.get('z1')?.tempC ?? 99)
    }
    expect(min).toBeGreaterThan(13.5)
  })

  test('plants grow over a season, and an NFT without pH control drifts', () => {
    const sim = createSimulation(fx.nftStrawberries, { seed: 2 })
    sim.runFor(40 * 86400, 300)
    const ps = sim.world.plants[0]
    expect(ps?.stage).not.toBe('dead')
    expect(ps?.biomassG).toBeGreaterThan(4)
    expect(ps?.health).toBeGreaterThan(0.6)
    sim.runFor(25 * 86400, 300)
    // no pH dosing and no top-up in this design: the sim shows the drift a real system would have
    expect(sim.world.reservoirs.get('res1')?.ph).toBeGreaterThan(6.5)
  })

  test('without water a potted plant dies', () => {
    const p = clone(fx.balconyBasil)
    p.program.rules = p.program.rules.filter((r) => r.id !== 'r_water')
    const sim = createSimulation(p, { seed: 4, startDate: '2026-07-01' })
    sim.runFor(70 * 86400, 600)
    expect(sim.world.plants[0]?.stage).toBe('dead')
  })

  test('faults: dead sensor stops watering, power cut blanks readings, leak trips interlock', () => {
    const dead = createSimulation(fx.balconyBasil, {
      seed: 1,
      faults: [{ kind: 'sensor-dead', signal: 'soil1.moisture', atS: 0 }],
    })
    const bed = dead.world.beds.get('b1')
    if (bed) bed.waterL = bed.wiltL * 1.5
    dead.runFor(3600, 10)
    expect(dead.events.some((e) => e.kind === 'actuator' && e.signal === 'relayPump.switch' && e.on)).toBe(
      false,
    )
    expect(dead.events.some((e) => e.kind === 'failsafe' && e.id === 'f2')).toBe(true)

    const cut = createSimulation(fx.balconyBasil, {
      seed: 1,
      faults: [{ kind: 'power-cut', atS: 10 * 3600, forS: 3600 }],
    })
    cut.runFor(10.5 * 3600, 60)
    expect(Number.isNaN(cut.readings['soil1.moisture'])).toBe(true)
    expect(cut.outputs['relayLight.switch']).toBe(0)
    cut.runFor(3600, 60)
    expect(cut.outputs['relayLight.switch']).toBe(1)

    const leak = createSimulation(fx.dwcLettuce, {
      seed: 1,
      faults: [{ kind: 'leak', reservoirId: 'res1', litresPerHour: 10, atS: 0 }],
    })
    leak.runFor(4 * 3600, 60)
    expect(leak.readings['float.level']).toBe(0)
    expect(leak.events.some((e) => e.kind === 'failsafe' && e.id === 'f1')).toBe(true)
    expect(leak.events.some((e) => e.kind === 'alert' && e.code === 'reservoir-low')).toBe(true)
  })
})

describe('weather', () => {
  test('seasons and hemispheres', () => {
    const north = syntheticWeather({ lat: 52, startDate: '2026-01-01' })
    const south = syntheticWeather({ lat: -34, startDate: '2026-01-01' })
    const meanAt = (w: typeof north, day: number) => {
      let s = 0
      for (let h = 0; h < 24; h++) s += w.at(day * 86400 + h * 3600).tempC
      return s / 24
    }
    let jul = 0
    let jan = 0
    for (let d = 0; d < 14; d++) {
      jan += meanAt(north, d)
      jul += meanAt(north, 181 + d)
    }
    expect(jul / 14).toBeGreaterThan(jan / 14 + 8)
    expect(meanAt(south, 5)).toBeGreaterThan(meanAt(south, 186))
    expect(north.at(12 * 3600 + 181 * 86400).solarWm2).toBeGreaterThan(north.at(12 * 3600).solarWm2)
    expect(north.at(0).solarWm2).toBe(0)
  })
})

describe('season report', () => {
  test('basil season gives yield, water and energy', async () => {
    const { seasonReport } = await import('./report')
    const r = seasonReport(fx.balconyBasil, 90, { seed: 1 })
    expect(r.deaths).toBe(0)
    expect(r.yieldG).toBeGreaterThan(50)
    expect(r.energyKWh).toBeGreaterThan(30)
    expect(r.history.length).toBeGreaterThan(24 * 80)
  })
  test('NFT report advises pH dosing', async () => {
    const { seasonReport } = await import('./report')
    const r = seasonReport(fx.nftStrawberries, 90, { seed: 1 })
    expect(r.advice.map((a) => a.code)).toContain('res-ph')
  })
})
