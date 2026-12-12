import { palette } from '@growflow/ui'
export default function Home() {
  return (
    <main className="min-h-screen grid place-items-center">
      <div className="text-center">
        <div className="flex justify-center gap-2 mb-6">
          {Object.values(palette).slice(0, 5).map((c) => <span key={c} className="size-6 rounded-full" style={{ background: c }} />)}
        </div>
        <h1 className="text-6xl font-black tracking-tight">GrowFlow</h1>
        <p className="mt-3 text-lg opacity-70">Design it. Simulate it. Grow it.</p>
      </div>
    </main>
  )
}
