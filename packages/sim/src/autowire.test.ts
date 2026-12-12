import { getPart } from '@rootwire/catalog'
import { fixtures, type Project, parseProject } from '@rootwire/ir'
import { describe, expect, test } from 'vitest'
import { autoSafety, autowire, validate } from './index'

const fx = Object.fromEntries(
  Object.entries(fixtures).map(([k, v]) => {
    const r = parseProject(v)
    if (!r.ok) throw new Error(r.error)
    return [k, r.project]
  }),
) as Record<string, Project>

/** strip wires and generated companions, but remember which driver switches which load */
function strip(p: Project): Project {
  const q = structuredClone(p)
  const outs = new Set(['NO', 'D', 'T2', 'VOUT'])
  const actuators = new Set(
    p.hardware.parts.filter((x) => getPart(x.partId)?.category === 'actuator').map((x) => x.id),
  )
  for (const pi of q.hardware.parts)
    for (const w of p.hardware.wires)
      for (const [a, b] of [
        [w.from, w.to],
        [w.to, w.from],
      ] as const)
        if (a.node === pi.id && outs.has(a.pin) && actuators.has(b.node)) pi.params.drives = b.node
  q.hardware.wires = []
  return q
}

describe('autowire', () => {
  test.each(Object.keys(fx))('%s rewired from scratch validates clean', (k) => {
    const src = fx[k] as Project
    const { project, problems } = autowire(strip(src))
    expect(problems).toEqual([])
    const v = validate(project)
    expect(v.errors.map((e) => `${e.code}: ${e.message}`)).toEqual([])
    expect(v.exportBlocked).toBe(false)
    const warn = v.warnings.map((w) => w.code).filter((c) => c !== 'rail-budget' && c !== 'psu-headroom')
    expect(warn).toEqual([])
  })

  test('adds drivers, PSU, diode and mains chain when only loads are given', () => {
    const p = structuredClone(fx.greenhouseTomatoes as Project)
    p.hardware.parts = p.hardware.parts.filter((x) => ['co2', 'heater', 'valve'].includes(x.id))
    p.hardware.wires = []
    const { project, control, problems } = autowire(p)
    expect(problems).toEqual([])
    const kinds = project.hardware.parts.map((x) => x.partId).sort()
    expect(kinds).toEqual(
      [
        'crydom-d2425',
        'diode-1n4007',
        'fuse-holder-inline',
        'heater-fan-2kw',
        'mains-inlet',
        'meanwell-lrs-50-12',
        'rcd-30ma',
        'relay-module-1ch-5v',
        'sensirion-scd41',
        'solenoid-valve-12v-nc',
      ].sort(),
    )
    expect(project.hardware.parts.find((x) => x.partId === 'fuse-holder-inline')?.params.ratingA).toBe(12.5)
    // re-point the program at the new drivers
    project.program.rules = project.program.rules.map((r) => ({
      ...r,
      actuator:
        r.actuator.partId === 'ssr'
          ? (control.heater as typeof r.actuator)
          : (control.valve as typeof r.actuator),
    }))
    project.program.failsafes = []
    const safe = autoSafety(project, control).project
    const v = validate(safe)
    expect(v.errors.map((e) => e.code)).toEqual([])
    expect(safe.program.failsafes.map((f) => f.kind).sort()).toEqual(
      ['interlock', 'max-run', 'sensor-fault', 'watchdog'].sort(),
    )
  })

  test('pwm request gives a MOSFET with gate pull-down and common ground', () => {
    const p = structuredClone(fx.nftStrawberries as Project)
    p.hardware.parts = p.hardware.parts.filter((x) => ['air', 'fan'].includes(x.id))
    p.hardware.wires = []
    p.program = { rules: [], failsafes: [], recipes: [] }
    const { project, control } = autowire(p, { pwm: ['fan'] })
    expect(control.fan?.channel).toBe('pwm')
    expect(project.hardware.parts.map((x) => x.partId)).toContain('resistor-10k')
    expect(validate(project).errors).toEqual([])
  })

  test('I2C address clash is resolved by the alternate address or reported', () => {
    const p = structuredClone(fx.balconyBasil as Project)
    p.hardware.parts.push(
      {
        id: 'l1',
        partId: 'rohm-bh1750',
        label: 'Lux 1',
        position: { x: 0, y: 0 },
        rotation: 0,
        binding: {},
        params: {},
      },
      {
        id: 'l2',
        partId: 'rohm-bh1750',
        label: 'Lux 2',
        position: { x: 0, y: 0 },
        rotation: 0,
        binding: {},
        params: {},
      },
    )
    const { project, problems } = autowire(strip(p))
    const second = project.hardware.parts.find((x) => x.id === 'l2')
    expect(second?.params.i2cAddress !== undefined || problems.length > 0).toBe(true)
  })

  test('running out of pins is reported, not hidden', () => {
    const p = structuredClone(fx.backyardBeds as Project)
    for (let i = 0; i < 12; i++)
      p.hardware.parts.push({
        id: `s${i}`,
        partId: 'dfrobot-sen0193',
        label: `Soil ${i}`,
        position: { x: 0, y: 0 },
        rotation: 0,
        binding: {},
        params: {},
      })
    const { problems } = autowire(strip(p))
    expect(problems.some((x) => x.includes('no free analog pin'))).toBe(true)
  })

  test('autoSafety never duplicates existing failsafes', () => {
    for (const p of Object.values(fx)) {
      const { added } = autoSafety(p)
      expect(added.filter((f) => f.kind !== 'sensor-fault')).toEqual([])
    }
  })
})
