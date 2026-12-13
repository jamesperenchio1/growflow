import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fixtures, type Project, parseProject } from '@rootwire/ir'
import { describe, expect, test } from 'vitest'
import { bom, exportProject, tzOffsetSeconds } from './index'

const load = (f: unknown): Project => {
  const r = parseProject(f)
  if (!r.ok) throw new Error(r.error)
  return r.project
}
const fx = Object.fromEntries(Object.entries(fixtures).map(([k, v]) => [k, load(v)]))

function writeOut(dir: string, files: { path: string; content: string }[]) {
  for (const f of files) {
    mkdirSync(dirname(join(dir, f.path)), { recursive: true })
    writeFileSync(join(dir, f.path), f.content)
  }
}

describe('export', () => {
  test.each(Object.keys(fx))('%s exports firmware and docs', (k) => {
    const r = exportProject(fx[k] as Project)
    if (!r.ok) throw new Error(JSON.stringify(r.issues.map((i) => i.message)))
    const paths = [...r.files, ...r.controllers.flatMap((c) => c.files)].map((f) => f.path)
    expect(paths).toContain('BUILD.md')
    expect(paths).toContain('bom.csv')
    const rt = r.controllers[0]?.runtime
    if (rt === 'arduino') expect(paths).toContain('firmware/src/main.cpp')
    else expect(paths).toContain('firmware/main.py')
    // generated Python must at least compile
    if (rt !== 'arduino') {
      const dir = mkdtempSync(join(tmpdir(), 'rw-py-'))
      writeOut(dir, r.controllers[0]?.files ?? [])
      for (const f of ['main.py', 'rootwire_engine.py', 'rootwire_program.py', 'rootwire_i2c.py'])
        execFileSync('python3', ['-m', 'py_compile', join(dir, 'firmware', f)])
    }
  })

  test('unsafe designs are refused', () => {
    const p = structuredClone(fx.greenhouseTomatoes as Project)
    p.hardware.parts = p.hardware.parts.filter((x) => x.id !== 'rcd')
    const r = exportProject(p)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('unsafe')
  })

  test('bom uses exact models', () => {
    const lines = bom(fx.dwcLettuce as Project)
    expect(lines.find((l) => l.catalogId === 'atlas-ezo-ph')?.maker).toBe('Atlas Scientific')
    expect(lines.find((l) => l.catalogId === 'esp32-s3-devkitc-1')?.qty).toBe(1)
  })

  test('posix tz offsets', () => {
    expect(tzOffsetSeconds('CET-1CEST,M3.5.0,M10.5.0/3')).toBe(3600)
    expect(tzOffsetSeconds('EST5EDT,M3.2.0,M11.1.0')).toBe(-18000)
    expect(tzOffsetSeconds('IST-5:30')).toBe(19800)
    expect(tzOffsetSeconds('<-03>3')).toBe(-10800)
  })

  // Opt-in: RW_PIO=/path/to/pio compiles generated firmware with the real toolchains and libraries.
  const pio = process.env.RW_PIO
  test.runIf(!!pio).each(['balconyBasil', 'dwcLettuce', 'greenhouseTomatoes', 'backyardBeds'])(
    'PlatformIO builds %s',
    (k) => {
      const r = exportProject(fx[k] as Project)
      if (!r.ok) throw new Error('export failed')
      const dir = join(process.env.RW_PIO_DIR ?? tmpdir(), `rw-pio-${k}`)
      writeOut(dir, r.controllers[0]?.files ?? [])
      try {
        execFileSync(pio as string, ['run', '-d', join(dir, 'firmware')], { stdio: 'pipe', timeout: 900000 })
      } catch (e) {
        const out = `${(e as { stdout?: Buffer }).stdout ?? ''}${(e as { stderr?: Buffer }).stderr ?? ''}`
        throw new Error(
          out
            .split('\n')
            .filter((l) => /error|Error/.test(l))
            .slice(0, 12)
            .join('\n'),
        )
      }
    },
    900000,
  )
})
