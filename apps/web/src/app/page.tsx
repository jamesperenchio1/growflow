import { CircuitryIcon, CubeIcon, PlantIcon, SparkleIcon } from '@phosphor-icons/react/dist/ssr'
import Link from 'next/link'
import type { ComponentType } from 'react'
import { Logo } from '@/components/logo'

type Tile = {
  tab: string
  title: string
  hint: string
  color: string
  Icon: ComponentType<{ size?: number; weight?: 'duotone' }>
}

const tiles: Tile[] = [
  { tab: 'garden', title: 'Garden', hint: '2D · 3D', color: 'var(--color-leaf)', Icon: PlantIcon },
  {
    tab: 'wiring',
    title: 'Wiring',
    hint: 'Boards · Sensors',
    color: 'var(--color-water)',
    Icon: CircuitryIcon,
  },
  { tab: 'simulate', title: 'Simulate', hint: 'Days in seconds', color: 'var(--color-sun)', Icon: CubeIcon },
  { tab: 'build', title: 'Build', hint: 'Code · Parts', color: 'var(--color-copper)', Icon: SparkleIcon },
]

export default function Home() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-5xl flex-col gap-10 px-5 py-8">
      <header className="flex items-center gap-3">
        <Logo />
        <span className="font-[family-name:var(--font-display)] text-2xl font-extrabold tracking-tight">
          Rootwire
        </span>
      </header>

      <section>
        <h1 className="font-[family-name:var(--font-display)] text-5xl leading-[0.95] font-extrabold tracking-tight sm:text-7xl">
          Wire it.
          <br />
          <span className="text-leaf">Grow it.</span>
        </h1>
      </section>

      <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {tiles.map(({ tab, title, hint, color, Icon }) => (
          <Link
            key={title}
            href={`/studio?tab=${tab}`}
            className="group flex aspect-square flex-col justify-between rounded-[var(--radius-tile)] border-2 border-[var(--edge)] p-4 text-left shadow-[var(--shadow-tile)] transition-transform hover:-translate-y-1"
            style={{ background: color }}
          >
            <Icon size={44} weight="duotone" />
            <span>
              <span className="block font-[family-name:var(--font-display)] text-2xl font-bold">{title}</span>
              <span className="font-mono text-xs opacity-80">{hint}</span>
            </span>
          </Link>
        ))}
      </section>

      <Link
        href="/studio"
        className="mt-auto flex items-center gap-3 rounded-full border-2 border-[var(--edge)] bg-[var(--surface)] px-5 py-3 shadow-[var(--shadow-tile)]"
      >
        <SparkleIcon size={22} weight="duotone" />
        <span className="flex-1 opacity-60">Tell Rootwire what to grow…</span>
        <span className="rounded-full bg-[var(--color-ink)] px-4 py-1.5 text-sm font-bold text-[var(--color-paper)]">
          Open Studio
        </span>
      </Link>
    </main>
  )
}
