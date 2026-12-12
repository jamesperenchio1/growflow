'use client'
import { fixtures, type Project, parseProject } from '@rootwire/ir'
import { create } from 'zustand'

export type Tab = 'garden' | 'wiring' | 'program' | 'simulate' | 'build'

const load = (key: keyof typeof fixtures): Project => {
  const r = parseProject(fixtures[key])
  if (!r.ok) throw new Error(r.error)
  return r.project
}

export const templates = Object.keys(fixtures).map((k) => {
  const p = load(k as keyof typeof fixtures)
  return { key: k, name: p.name, project: p }
})

interface StudioState {
  project: Project
  tab: Tab
  past: Project[]
  future: Project[]
  selected?: string
  setTab: (t: Tab) => void
  select: (id?: string) => void
  /** replace the project (undoable) */
  commit: (next: Project) => void
  /** edit a draft copy (undoable) */
  edit: (fn: (draft: Project) => void) => void
  undo: () => void
  redo: () => void
  load: (p: Project) => void
}

const STORAGE = 'rootwire:project'

function initial(): Project {
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(STORAGE)
      if (raw) {
        const r = parseProject(JSON.parse(raw))
        if (r.ok) return r.project
      }
    } catch {
      // ignore broken saves
    }
  }
  return templates[0]?.project as Project
}

export const useStudio = create<StudioState>((set, get) => ({
  project: templates[0]?.project as Project,
  tab: 'garden',
  past: [],
  future: [],
  setTab: (tab) => set({ tab }),
  select: (selected) => set({ selected }),
  commit: (next) => {
    const { project, past } = get()
    next.updatedAt = new Date().toISOString()
    set({ project: next, past: [...past.slice(-99), project], future: [] })
    save(next)
  },
  edit: (fn) => {
    const draft = structuredClone(get().project)
    fn(draft)
    get().commit(draft)
  },
  undo: () => {
    const { past, project, future } = get()
    const prev = past[past.length - 1]
    if (!prev) return
    set({ project: prev, past: past.slice(0, -1), future: [project, ...future] })
    save(prev)
  },
  redo: () => {
    const { past, project, future } = get()
    const next = future[0]
    if (!next) return
    set({ project: next, past: [...past, project], future: future.slice(1) })
    save(next)
  },
  load: (p) => {
    set({ project: p, past: [], future: [], selected: undefined })
    save(p)
  },
}))

function save(p: Project) {
  try {
    localStorage.setItem(STORAGE, JSON.stringify(p))
  } catch {
    // storage full or blocked
  }
}

/** call once on the client to restore the last project */
export function hydrate() {
  useStudio.setState({ project: initial() })
}
