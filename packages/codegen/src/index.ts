import type { Project } from '@rootwire/ir'
import { type Issue, validate } from '@rootwire/sim'
import { type CompiledProgram, compileProgram } from './config'
import { bom, bomCsv, buildGuide, pinTable, wiringSteps } from './docs'
import { type GeneratedFile, targetFor } from './targets'

export * from './config'
export * from './docs'
export * from './drivers'
export * from './emit'
export * from './runtime/engine_cpp'
export * from './runtime/engine_py'
export * from './targets'

export type ExportResult =
  | {
      ok: true
      controllers: {
        controllerId: string
        runtime: string
        program: CompiledProgram
        files: GeneratedFile[]
      }[]
      /** shared docs: BUILD.md, bom.csv, project.json */
      files: GeneratedFile[]
      warnings: string[]
      issues: Issue[]
    }
  | { ok: false; reason: 'unsafe' | 'invalid' | 'no-controller'; issues: Issue[] }

/**
 * Export firmware + docs for every controller. Refuses designs that fail validation:
 * unsafe designs are never exported, whatever the caller asks.
 */
export function exportProject(p: Project): ExportResult {
  const v = validate(p)
  if (v.exportBlocked) return { ok: false, reason: 'unsafe', issues: v.errors }
  if (!v.ok) return { ok: false, reason: 'invalid', issues: v.errors }
  if (!p.hardware.controllers.length) return { ok: false, reason: 'no-controller', issues: [] }
  const warnings: string[] = []
  const controllers = p.hardware.controllers.map((c) => {
    const program = compileProgram(p, c.id)
    const t = targetFor(p, program)
    warnings.push(...t.warnings)
    const prefix = p.hardware.controllers.length > 1 ? `${c.id}/` : 'firmware/'
    return {
      controllerId: c.id,
      runtime: t.runtime,
      program,
      files: t.files.map((f) => ({ path: prefix + f.path, content: f.content })),
    }
  })
  const runtime = controllers[0]?.runtime ?? 'arduino'
  const files: GeneratedFile[] = [
    { path: 'BUILD.md', content: buildGuide(p, v, [...new Set(warnings)], runtime) },
    { path: 'bom.csv', content: bomCsv(bom(p)) },
    { path: 'project.json', content: `${JSON.stringify(p, null, 2)}\n` },
  ]
  return { ok: true, controllers, files, warnings: [...new Set(warnings)], issues: v.all }
}

export { bom, pinTable, wiringSteps }
