import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtures, type Project, parseProject } from '@rootwire/ir'
import { newControllerState, rng, tick } from '@rootwire/sim'
import { describe, expect, test } from 'vitest'
import { type CompiledProgram, compileProgram } from './config'
import { emitProgramH, emitProgramPy } from './emit'
import { ENGINE_H } from './runtime/engine_cpp'
import { ENGINE_PY } from './runtime/engine_py'

const load = (f: unknown): Project => {
  const r = parseProject(f)
  if (!r.ok) throw new Error(r.error)
  return r.project
}

const HOST_MAIN = String.raw`#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "rootwire_program.h"
int main() {
  int n, ticks; double t0, dt;
  if (scanf("%d %d %lf %lf", &n, &ticks, &t0, &dt) != 4) return 2;
  RwEngine e(RW_PROGRAM);
  double r[RW_MAX_SIGNALS], out[RW_MAX_SIGNALS];
  char buf[64];
  for (int k = 0; k < ticks; k++) {
    for (int i = 0; i < n; i++) { scanf("%63s", buf); r[i] = strcmp(buf, "nan") == 0 ? NAN : atof(buf); }
    e.tick(r, t0 + (k + 1) * dt, dt, out);
    for (int i = 0; i < n; i++) printf(i ? " %.6f" : "%.6f", out[i]);
    printf("\n");
  }
  return 0;
}
`

const PY_MAIN = String.raw`import sys
from rootwire_engine import Engine
from rootwire_program import PROGRAM
data = sys.stdin.read().split()
n, ticks, t0, dt = int(data[0]), int(data[1]), float(data[2]), float(data[3])
e = Engine(PROGRAM)
pos = 4
lines = []
for k in range(ticks):
    r = [float(x) for x in data[pos:pos + n]]
    pos += n
    out = e.tick(r, t0 + (k + 1) * dt, dt)
    lines.append(' '.join('%.6f' % v for v in out))
sys.stdout.write('\n'.join(lines) + '\n')
`

/** Random-walk readings that cross every rule's thresholds, with dropouts. */
function makeTrace(cp: CompiledProgram, ticks: number, seed: number): number[][] {
  const g = rng(seed)
  const cur = cp.signals.map((s) => (s.min + s.max) / 2)
  const rows: number[][] = []
  for (let k = 0; k < ticks; k++) {
    const row = cp.signals.map((s, i) => {
      if (s.dir === 'in') return Number.NaN
      const span = s.max - s.min
      if (s.unit === 'on/off') {
        if (g.next() < 0.002) cur[i] = cur[i] ? 0 : 1
        return cur[i] as number
      }
      // occasional jumps so thresholds are crossed often
      if (g.next() < 0.01) cur[i] = s.min + g.next() * span
      cur[i] = Math.min(s.max, Math.max(s.min, (cur[i] as number) + g.gauss() * span * 0.004))
      if (g.next() < 0.003) return Number.NaN
      return Math.round((cur[i] as number) * 1000) / 1000
    })
    rows.push(row)
  }
  return rows
}

function reference(p: Project, cp: CompiledProgram, trace: number[][], t0: number, dt: number): number[][] {
  const st = newControllerState()
  return trace.map((row, k) => {
    const readings = Object.fromEntries(cp.signals.map((s, i) => [s.key, row[i] as number]))
    const res = tick(p.program, st, readings, t0 + (k + 1) * dt, dt)
    return cp.signals.map((s) => res.outputs[s.key] ?? 0)
  })
}

function withPid(p: Project): Project {
  const q = structuredClone(p)
  q.program.rules = q.program.rules.filter((r) => r.kind !== 'band')
  q.program.rules.push({
    id: 'r_pid',
    name: 'Humidity PID',
    kind: 'pid',
    enabled: true,
    guards: [{ signal: { partId: 'air', channel: 'temperature' }, op: '>', value: 10 }],
    sensor: { partId: 'air', channel: 'humidity' },
    setpoint: 65,
    actuator: { partId: 'mosfet', channel: 'pwm' },
    kp: 0.05,
    ki: 0.001,
    kd: 0.2,
    reverse: true,
  })
  return q
}

const projects: [string, Project][] = [
  ...Object.entries(fixtures).map(([k, f]) => [k, load(f)] as [string, Project]),
  ['nftWithPid', withPid(load(fixtures.nftStrawberries))],
]

const hasGpp = (() => {
  try {
    execFileSync('g++', ['--version'])
    return true
  } catch {
    return false
  }
})()

describe('firmware conformance: generated engines match the simulator', () => {
  const work = mkdtempSync(join(tmpdir(), 'rw-conf-'))
  test.each(projects)(
    '%s',
    (name, p) => {
      const cp = compileProgram(p)
      const ticks = 30000
      const t0 = 20 * 3600 + 1234 // crosses midnight and several schedule edges
      const dt = 1
      const trace = makeTrace(cp, ticks, name.length * 7919)
      const ref = reference(p, cp, trace, t0, dt)
      const input = `${cp.signals.length} ${ticks} ${t0} ${dt}\n${trace.map((r) => r.map((v) => (Number.isNaN(v) ? 'nan' : v)).join(' ')).join('\n')}\n`
      const dir = join(work, name)
      mkdirSync(dir, { recursive: true })
      const parse = (s: string) =>
        s
          .trim()
          .split('\n')
          .map((l) => l.split(' ').map(Number))
      const check = (got: number[][], label: string) => {
        expect(got.length, label).toBe(ticks)
        let changes = 0
        for (let k = 0; k < ticks; k++)
          for (let i = 0; i < cp.signals.length; i++) {
            const a = ref[k]?.[i] ?? 0
            const b = got[k]?.[i] ?? Number.NaN
            if (Math.abs(a - b) > 1e-5)
              throw new Error(`${label} ${name}: tick ${k} ${cp.signals[i]?.key} sim=${a} fw=${b}`)
            if (k > 0 && (ref[k - 1]?.[i] ?? 0) > 0 !== a > 0) changes++
          }
        return changes
      }
      // Python (CPython; MicroPython runs the same module)
      writeFileSync(join(dir, 'rootwire_engine.py'), ENGINE_PY)
      writeFileSync(join(dir, 'rootwire_program.py'), emitProgramPy(cp))
      writeFileSync(join(dir, 'main.py'), PY_MAIN)
      // our own generated files: the script's directory is on sys.path, so the modules import
      const pyOut = execFileSync('python3', [join(dir, 'main.py')], { input, cwd: dir, maxBuffer: 1 << 28 })
      const changes = check(parse(pyOut.toString()), 'python')
      expect(changes).toBeGreaterThan(2) // the trace actually exercised the rules
      if (hasGpp) {
        writeFileSync(join(dir, 'rootwire_engine.h'), ENGINE_H)
        writeFileSync(join(dir, 'rootwire_program.h'), emitProgramH(cp))
        writeFileSync(join(dir, 'host.cpp'), HOST_MAIN)
        execFileSync('g++', [
          '-O1',
          '-Wall',
          '-Wextra',
          '-Werror',
          '-Wno-unused-variable',
          '-Wno-unused-result',
          '-o',
          join(dir, 'host'),
          join(dir, 'host.cpp'),
        ])
        const cOut = execFileSync(join(dir, 'host'), { input, maxBuffer: 1 << 28 })
        check(parse(cOut.toString()), 'c++')
      }
    },
    60000,
  )
})
