import { CircuitryIcon, CubeIcon, PlantIcon, SparkleIcon } from '@phosphor-icons/react/dist/ssr'
import type { ComponentType } from 'react'
import { Logo } from '@/components/logo'

type Tile = {
  title: string
  hint: string
  color: string
  Icon: ComponentType<{ size?: number; weight?: 'duotone' }>
}

const tiles: Tile[] = [
  { title: 'Garden', hint: '2D · 3D', color: 'var(--color-leaf)', Icon: PlantIcon },
  { title: 'Wiring', hint: 'Boards · Sensors', color: 'var(--color-water)', Icon: CircuitryIcon },
  { title: 'Simulate', hint: 'Days in seconds', color: 'var(--color-sun)', Icon: CubeIcon },
  { title: 'Build', hint: 'Code · Parts', color: 'var(--color-copper)', Icon: SparkleIcon },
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
        {tiles.map(({ title, hint, color, Icon }) => (
          <button
            key={title}
            type="button"
            className="group flex aspect-square flex-col justify-between rounded-[var(--radius-tile)] border-2 border-[var(--edge)] p-4 text-left shadow-[var(--shadow-tile)] transition-transform hover:-translate-y-1"
            style={{ background: color }}
          >
            <Icon size={44} weight="duotone" />
            <span>
              <span className="block font-[family-name:var(--font-display)] text-2xl font-bold">{title}</span>
              <span className="font-mono text-xs opacity-80">{hint}</span>
            </span>
          </button>
        ))}
      </section>

      <form className="mt-auto flex items-center gap-3 rounded-full border-2 border-[var(--edge)] bg-[var(--surface)] px-5 py-3 shadow-[var(--shadow-tile)]">
        <SparkleIcon size={22} weight="duotone" />
        <input
          aria-label="Tell Rootwire what to grow"
          placeholder="Tell Rootwire what to grow…"
          className="flex-1 bg-transparent outline-none placeholder:opacity-60"
        />
      </form>
    </main>
  )
}
