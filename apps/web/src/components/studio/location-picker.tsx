'use client'
import { MapPinIcon } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'
import { useStudio } from '@/lib/store'
import { mainsFor, type Place, searchPlaces } from '@/lib/weather'

export function LocationPicker() {
  const loc = useStudio((s) => s.project.site.location)
  const mains = useStudio((s) => s.project.site.mains)
  const edit = useStudio((s) => s.edit)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Place[]>([])
  const [err, setErr] = useState<string>()

  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([])
      return
    }
    const ctl = new AbortController()
    const t = setTimeout(() => {
      searchPlaces(q, ctl.signal)
        .then((r) => {
          setHits(r)
          setErr(undefined)
        })
        .catch((e) => !ctl.signal.aborted && setErr(String(e.message ?? e)))
    }, 250)
    return () => {
      clearTimeout(t)
      ctl.abort()
    }
  }, [q])

  const pick = (p: Place) => {
    const m = mainsFor(p.countryCode)
    edit((d) => {
      d.site.location = {
        name: p.name,
        lat: p.lat,
        lon: p.lon,
        elevationM: p.elevationM,
        timezone: p.timezone,
      }
      d.site.mains = { voltage: m.voltage, hz: m.hz }
    })
    setQ('')
    setHits([])
  }

  return (
    <section className="rounded-[var(--radius-tile)] border-2 border-[var(--edge)] bg-[var(--surface)] p-4 shadow-[var(--shadow-tile)]">
      <h3 className="mb-1 flex items-center gap-2 font-[family-name:var(--font-display)] text-lg font-bold">
        <MapPinIcon size={20} weight="duotone" /> Where
      </h3>
      {loc ? (
        <p className="text-sm">
          {loc.name ?? `${loc.lat.toFixed(2)}, ${loc.lon.toFixed(2)}`}
          <span className="block font-mono text-xs opacity-70">
            {loc.lat.toFixed(2)}, {loc.lon.toFixed(2)} · {loc.timezone} · {mains.voltage} V {mains.hz} Hz
          </span>
        </p>
      ) : (
        <p className="text-xs opacity-70">Pick a place for real weather and sun.</p>
      )}
      <div className="relative mt-2">
        <input
          aria-label="Search a place"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search a town…"
          className="w-full rounded-full border-2 border-[var(--edge)] bg-transparent px-3 py-1.5 text-sm outline-none"
        />
        {hits.length > 0 && (
          <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-xl border-2 border-[var(--edge)] bg-[var(--surface)] shadow-[var(--shadow-tile)]">
            {hits.map((h) => (
              <li key={`${h.lat},${h.lon}`}>
                <button
                  type="button"
                  onClick={() => pick(h)}
                  className="w-full px-3 py-1.5 text-left text-sm hover:bg-[var(--color-sun)] hover:text-[var(--color-ink)]"
                >
                  {h.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {err && <p className="mt-1 text-xs text-[var(--color-bloom)]">{err}</p>}
    </section>
  )
}
