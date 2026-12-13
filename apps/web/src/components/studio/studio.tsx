'use client'
import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  CircuitryIcon,
  CodeIcon,
  FlowArrowIcon,
  MoonIcon,
  PlantIcon,
  PlayIcon,
  SunIcon,
} from '@phosphor-icons/react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { type ComponentType, useEffect, useState } from 'react'
import { Logo } from '@/components/logo'
import { hydrate, type Tab, templates, useStudio } from '@/lib/store'
import { AiBar } from './ai-bar'
import { BuildView } from './build-view'
import { GardenView } from './garden-view'
import { ProgramView } from './program-view'
import { SimulateView } from './simulate-view'
import { WiringView } from './wiring-view'

const TABS: {
  id: Tab
  label: string
  color: string
  Icon: ComponentType<{ size?: number; weight?: 'duotone' }>
}[] = [
  { id: 'garden', label: 'Garden', color: 'var(--color-leaf)', Icon: PlantIcon },
  { id: 'wiring', label: 'Wiring', color: 'var(--color-water)', Icon: CircuitryIcon },
  { id: 'program', label: 'Program', color: 'var(--color-bloom)', Icon: FlowArrowIcon },
  { id: 'simulate', label: 'Simulate', color: 'var(--color-sun)', Icon: PlayIcon },
  { id: 'build', label: 'Build', color: 'var(--color-copper)', Icon: CodeIcon },
]

export function Studio() {
  const { project, tab, setTab, undo, redo, past, future, load, edit } = useStudio()
  const params = useSearchParams()
  const [night, setNight] = useState(false)

  useEffect(() => {
    hydrate()
    const t = params.get('tab') as Tab | null
    if (t && TABS.some((x) => x.id === t)) setTab(t)
    setNight(document.documentElement.dataset.theme === 'night')
  }, [params, setTab])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || (e.target as HTMLElement).tagName === 'INPUT') return
      if (e.key === 'z' && !e.shiftKey) {
        e.preventDefault()
        undo()
      } else if ((e.key === 'z' && e.shiftKey) || e.key === 'y') {
        e.preventDefault()
        redo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo])

  const toggleTheme = () => {
    const next = !night
    setNight(next)
    if (next) document.documentElement.dataset.theme = 'night'
    else delete document.documentElement.dataset.theme
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-[1500px] flex-col gap-4 px-4 py-4">
      <header className="flex flex-wrap items-center gap-3">
        <Link href="/" className="flex items-center gap-2" aria-label="Rootwire home">
          <Logo />
        </Link>
        <input
          aria-label="Project name"
          value={project.name}
          onChange={(e) =>
            edit((d) => {
              d.name = e.target.value || 'Untitled'
            })
          }
          className="min-w-0 flex-1 bg-transparent font-[family-name:var(--font-display)] text-2xl font-extrabold tracking-tight outline-none sm:flex-none"
        />
        <select
          aria-label="Start from a template"
          className="rounded-full border-2 border-[var(--edge)] bg-[var(--surface)] px-3 py-1.5 text-sm"
          value=""
          onChange={(e) => {
            const t = templates.find((x) => x.key === e.target.value)
            if (t) load(structuredClone(t.project))
          }}
        >
          <option value="">Templates…</option>
          {templates.map((t) => (
            <option key={t.key} value={t.key}>
              {t.name}
            </option>
          ))}
        </select>
        <div className="ml-auto flex items-center gap-1">
          <IconBtn label="Undo" onClick={undo} disabled={!past.length}>
            <ArrowCounterClockwiseIcon size={18} />
          </IconBtn>
          <IconBtn label="Redo" onClick={redo} disabled={!future.length}>
            <ArrowClockwiseIcon size={18} />
          </IconBtn>
          <IconBtn label={night ? 'Day theme' : 'Night theme'} onClick={toggleTheme}>
            {night ? <SunIcon size={18} /> : <MoonIcon size={18} />}
          </IconBtn>
        </div>
      </header>

      <nav className="flex gap-2 overflow-x-auto pb-1" aria-label="Studio">
        {TABS.map(({ id, label, color, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            aria-current={tab === id ? 'page' : undefined}
            className={`flex shrink-0 items-center gap-2 rounded-full border-2 border-[var(--edge)] px-4 py-2 font-bold transition-transform ${
              tab === id
                ? '-translate-y-0.5 text-[var(--color-ink)] shadow-[var(--shadow-tile)]'
                : 'opacity-75 hover:opacity-100'
            }`}
            style={{ background: tab === id ? color : 'transparent' }}
          >
            <Icon size={20} weight="duotone" />
            {label}
          </button>
        ))}
      </nav>

      <section className="flex-1">
        {tab === 'garden' && <GardenView />}
        {tab === 'wiring' && <WiringView />}
        {tab === 'program' && <ProgramView />}
        {tab === 'simulate' && <SimulateView />}
        {tab === 'build' && <BuildView />}
      </section>

      <AiBar />
    </main>
  )
}

function IconBtn({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="rounded-full border-2 border-[var(--edge)] p-2 disabled:opacity-30"
    >
      {children}
    </button>
  )
}
