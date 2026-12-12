/// <reference lib="webworker" />
import type { Project } from '@rootwire/ir'
import { seasonReport, seriesWeather } from '@rootwire/sim'
import type { WeatherHour } from '@/lib/weather'

export interface SimRequest {
  project: Project
  days?: number
  seed: number
  /** real hourly weather from local midnight of the start date */
  weather?: WeatherHour[]
}

/** Runs a season off the main thread; history is thinned to ≤ 720 points. */
self.onmessage = (e: MessageEvent<SimRequest>) => {
  try {
    const t0 = performance.now()
    const weather = e.data.weather?.length ? seriesWeather(e.data.weather) : undefined
    const r = seasonReport(e.data.project, e.data.days, { seed: e.data.seed, weather })
    const step = Math.max(1, Math.ceil(r.history.length / 720))
    const history = r.history.filter((_, i) => i % step === 0)
    self.postMessage({ ok: true, report: { ...r, history }, ms: Math.round(performance.now() - t0) })
  } catch (err) {
    self.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
