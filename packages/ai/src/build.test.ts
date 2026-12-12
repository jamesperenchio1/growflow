import { describe, expect, test } from 'vitest'
import { buildProjectFromSpec, DesignSpec, type DesignSpecInput, EXAMPLE_SPEC, evaluate } from './index'

const now = new Date('2026-12-12T00:00:00Z')

const indoorLettuce: DesignSpecInput = {
  name: 'Kitchen DWC lettuce',
  location: { name: 'Berlin', lat: 52.52, lon: 13.4, timezone: 'Europe/Berlin' },
  boardId: 'esp32-s3-devkitc-1',
  site: { kind: 'grow-tent', environment: 'indoor', widthM: 1.2, depthM: 0.6 },
  zones: [
    {
      key: 'tent',
      name: 'Tent',
      methodId: 'dwc',
      plants: [{ plantId: 'lettuce-butterhead', count: 6 }],
      reservoirL: 40,
    },
  ],
  devices: [
    { key: 'ec', partId: 'atlas-ezo-ec', zone: 'tent', purpose: 'EC' },
    { key: 'ph', partId: 'atlas-ezo-ph', zone: 'tent', purpose: 'pH' },
    { key: 'air', partId: 'air-pump-12v', zone: 'tent', purpose: 'Air pump' },
    { key: 'doseA', partId: 'kamoer-nkp-12v', zone: 'tent', purpose: 'Nutrient', solution: 'nutrient' },
    { key: 'phDown', partId: 'kamoer-nkp-12v', zone: 'tent', purpose: 'pH down', solution: 'ph-down' },
    { key: 'light', partId: 'led-grow-strip-12v', zone: 'tent', purpose: 'Light' },
    { key: 'light2', partId: 'led-grow-strip-12v', zone: 'tent', purpose: 'Light 2' },
  ],
  rules: [
    { kind: 'schedule', device: 'air', windows: [{ on: '00:00', off: '23:59' }] },
    { kind: 'schedule', device: 'light', windows: [{ on: '06:00', off: '22:00' }] },
    { kind: 'schedule', device: 'light2', windows: [{ on: '06:00', off: '22:00' }] },
    {
      kind: 'dose',
      sensor: { device: 'ec', channel: 'ec' },
      target: 1.2,
      tolerance: 0.2,
      direction: 'raise',
      device: 'doseA',
      doseS: 3,
    },
    {
      kind: 'dose',
      sensor: { device: 'ph', channel: 'ph' },
      target: 6.0,
      tolerance: 0.3,
      direction: 'lower',
      device: 'phDown',
      doseS: 2,
    },
  ],
}

const greenhouse: DesignSpecInput = {
  name: 'Heated greenhouse tomatoes',
  location: { name: 'Leeds', lat: 53.8, lon: -1.55, timezone: 'Europe/London' },
  boardId: 'esp32-devkitc-32e',
  site: { kind: 'greenhouse', environment: 'covered', widthM: 3, depthM: 2 },
  plantedAt: '2027-04-01',
  zones: [
    {
      key: 'beds',
      name: 'Beds',
      methodId: 'raised-bed',
      mediumId: 'garden-soil',
      plants: [{ plantId: 'tomato-indeterminate', count: 4 }],
    },
  ],
  devices: [
    { key: 'climate', partId: 'sensirion-scd41', purpose: 'Climate' },
    { key: 'soil', partId: 'dfrobot-sen0193', purpose: 'Soil' },
    { key: 'heater', partId: 'heater-fan-2kw', purpose: 'Heater' },
    { key: 'valve', partId: 'solenoid-valve-12v-nc', purpose: 'Drip valve' },
  ],
  rules: [
    {
      kind: 'band',
      sensor: { device: 'climate', channel: 'temperature' },
      low: 12,
      high: 15,
      device: 'heater',
      mode: 'raise',
    },
    {
      kind: 'threshold',
      sensor: { device: 'soil', channel: 'moisture' },
      op: '<',
      value: 35,
      device: 'valve',
      runS: 300,
    },
  ],
}

describe('buildProjectFromSpec', () => {
  test.each([
    ['example', EXAMPLE_SPEC],
    ['indoor DWC', indoorLettuce],
    ['greenhouse with mains heater', greenhouse],
  ] as const)('%s builds, validates, simulates and exports', (_n, input) => {
    const spec = DesignSpec.parse(input)
    const b = buildProjectFromSpec(spec, { now })
    expect(b.problems).toEqual([])
    const ev = evaluate(b.project, { buildProblems: b.problems })
    expect(ev.validation.errors.map((e) => e.message)).toEqual([])
    expect(ev.exportOk).toBe(true)
    expect(ev.report?.deaths).toBe(0)
    expect(ev.passed).toBe(true)
  })

  test('spec mistakes become specific findings', () => {
    const spec = DesignSpec.parse({
      ...EXAMPLE_SPEC,
      rules: [
        {
          kind: 'threshold',
          sensor: { device: 'soil1', channel: 'humidity' },
          op: '<',
          value: 30,
          device: 'pump',
          runS: 5,
        },
        { kind: 'schedule', device: 'soil1', windows: [{ on: '06:00', off: '20:00' }] },
        { kind: 'schedule', device: 'ghost', windows: [{ on: '06:00', off: '20:00' }] },
      ],
    })
    const b = buildProjectFromSpec(spec, { now })
    expect(b.problems.join('\n')).toMatch(/no "humidity" reading. It has: moisture/)
    expect(b.problems.join('\n')).toMatch(/not something a rule can switch/)
    expect(b.problems.join('\n')).toMatch(/unknown device "ghost"/)
    expect(evaluate(b.project, { buildProblems: b.problems }).passed).toBe(false)
  })

  test('deterministic', () => {
    const spec = DesignSpec.parse(indoorLettuce)
    expect(buildProjectFromSpec(spec, { now }).project).toEqual(buildProjectFromSpec(spec, { now }).project)
  })
})
