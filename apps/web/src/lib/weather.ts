/**
 * Location search and real weather from Open-Meteo (free for non-commercial use;
 * production needs their commercial plan or a self-hosted instance).
 */

export interface Place {
  name: string
  country?: string
  countryCode?: string
  lat: number
  lon: number
  elevationM?: number
  timezone: string
}

export async function searchPlaces(q: string, signal?: AbortSignal): Promise<Place[]> {
  if (q.trim().length < 2) return []
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q.trim())}&count=6&language=en&format=json`
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error(`Place search failed (${res.status})`)
  const j = (await res.json()) as {
    results?: {
      name: string
      country?: string
      country_code?: string
      latitude: number
      longitude: number
      elevation?: number
      timezone?: string
      admin1?: string
    }[]
  }
  return (j.results ?? []).map((r) => ({
    name: [r.name, r.admin1, r.country].filter(Boolean).join(', '),
    country: r.country,
    countryCode: r.country_code,
    lat: r.latitude,
    lon: r.longitude,
    elevationM: r.elevation,
    timezone: r.timezone ?? 'UTC',
  }))
}

/** Grid mains by country (nominal); default 230 V / 50 Hz. */
export function mainsFor(countryCode?: string): { voltage: 100 | 120 | 230; hz: 50 | 60 } {
  const cc = (countryCode ?? '').toUpperCase()
  if (cc === 'JP') return { voltage: 100, hz: 60 }
  if (
    [
      'US',
      'CA',
      'MX',
      'TW',
      'PH',
      'CO',
      'VE',
      'EC',
      'PR',
      'DO',
      'GT',
      'HN',
      'NI',
      'CR',
      'PA',
      'SV',
      'CU',
      'JM',
      'HT',
    ].includes(cc)
  )
    return { voltage: 120, hz: 60 }
  if (['BR', 'KR', 'SA', 'PE'].includes(cc)) return { voltage: 230, hz: 60 }
  return { voltage: 230, hz: 50 }
}

export interface WeatherHour {
  tempC: number
  rhPct: number
  solarWm2: number
  windMs: number
  rainMmH: number
}

export interface RealWeather {
  /** dates actually fetched (the most recent past year with the same calendar dates) */
  from: string
  to: string
  hours: WeatherHour[]
}

const iso = (d: Date) => d.toISOString().slice(0, 10)

/**
 * Hourly weather for `days` days from `startDate` (month/day), replayed from the most
 * recent year that is fully in the archive.
 */
export async function realWeather(
  lat: number,
  lon: number,
  startDate: string,
  days: number,
  signal?: AbortSignal,
): Promise<RealWeather> {
  const start = new Date(`${startDate}T00:00:00Z`)
  const latest = new Date(Date.now() - 7 * 86400_000)
  const s = new Date(start)
  while (new Date(s.getTime() + days * 86400_000) > latest) s.setUTCFullYear(s.getUTCFullYear() - 1)
  const e = new Date(s.getTime() + (days - 1) * 86400_000)
  const url =
    `https://archive-api.open-meteo.com/v1/archive?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&start_date=${iso(s)}&end_date=${iso(e)}` +
    '&hourly=temperature_2m,relative_humidity_2m,shortwave_radiation,wind_speed_10m,precipitation&timezone=auto&wind_speed_unit=ms'
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error(`Weather download failed (${res.status})`)
  const j = (await res.json()) as {
    hourly: {
      temperature_2m: (number | null)[]
      relative_humidity_2m: (number | null)[]
      shortwave_radiation: (number | null)[]
      wind_speed_10m: (number | null)[]
      precipitation: (number | null)[]
    }
  }
  const h = j.hourly
  const hours: WeatherHour[] = []
  let last: WeatherHour = { tempC: 15, rhPct: 60, solarWm2: 0, windMs: 2, rainMmH: 0 }
  for (let i = 0; i < h.temperature_2m.length; i++) {
    const cur: WeatherHour = {
      tempC: h.temperature_2m[i] ?? last.tempC,
      rhPct: h.relative_humidity_2m[i] ?? last.rhPct,
      solarWm2: h.shortwave_radiation[i] ?? 0,
      windMs: h.wind_speed_10m[i] ?? last.windMs,
      rainMmH: h.precipitation[i] ?? 0,
    }
    hours.push(cur)
    last = cur
  }
  if (!hours.length) throw new Error('No weather data for this place')
  return { from: iso(s), to: iso(e), hours }
}
