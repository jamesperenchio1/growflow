import type { Project } from '@rootwire/ir'
import { type Issue, runErc } from './erc'
import { buildNetlist } from './netlist'
import { checkProgram } from './program'
import { resolveSignals } from './signals'

export * from './autowire'
export * from './controller'
export * from './erc'
export * from './netlist'
export * from './program'
export * from './report'
export * from './sensors'
export * from './signals'
export * from './simulation'
export * from './weather'
export * from './world'

export interface Validation {
  ok: boolean
  /** true when any safety issue exists: firmware/export is refused */
  exportBlocked: boolean
  errors: Issue[]
  warnings: Issue[]
  infos: Issue[]
  all: Issue[]
}

/** Full deterministic validation: ERC + program checks + safety gate. */
export function validate(p: Project): Validation {
  const nl = buildNetlist(p)
  const signals = resolveSignals(p, nl)
  const all = [...runErc(p, nl), ...checkProgram(p, signals)]
  const errors = all.filter((i) => i.severity === 'error')
  return {
    ok: errors.length === 0,
    exportBlocked: errors.length > 0 && all.some((i) => i.safety && i.severity === 'error'),
    errors,
    warnings: all.filter((i) => i.severity === 'warning'),
    infos: all.filter((i) => i.severity === 'info'),
    all,
  }
}
