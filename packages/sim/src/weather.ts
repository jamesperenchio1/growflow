/** Deterministic RNG (mulberry32). Same seed → same sequence, in every runtime. */
export function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const gauss = () => {
    const u = Math.max(1e-12, next())
    const v = next()
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
  }
  return { next, gauss }
}

/** Hash a list of numbers/strings into a 32-bit seed. */
export function hashSeed(...parts: (number | string)[]): number {
  let h = 2166136261
  for (const p of parts) {
    const s = String(p)
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    h ^= 0x9e3779b9
  }
  return h >>> 0
}

export interface WeatherNow {
  tempC: number
  rhPct: number
  /** global horizontal irradiance, W/m² */
  solarWm2: number
  windMs: number
  /** rain falling this hour, mm/h */
  rainMmH: number
  /** reference evapotranspiration this hour, mm/h (FAO-56 short grass) */
  et0MmH: number
}

export interface WeatherSource {
  /** weather at `t` seconds after local midnight of the start date */
  at(t: number): WeatherNow
}

export const DEG = Math.PI / 180

export function dayOfYear(date: Date): number {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0)
  return Math.floor((date.getTime() - start) / 86400000)
}

/** Solar declination (rad), FAO-56 eq. 24 */
export const declination = (doy: number) => 0.409 * Math.sin(((2 * Math.PI) / 365) * doy - 1.39)

/** Sine of solar elevation at local solar time (hours) */
export function sinElevation(latDeg: number, doy: number, solarHour: number): number {
  const lat = latDeg * DEG
  const d = declination(doy)
  const h = (solarHour - 12) * 15 * DEG
  return Math.sin(lat) * Math.sin(d) + Math.cos(lat) * Math.cos(d) * Math.cos(h)
}

/** Day length in hours */
export function dayLengthH(latDeg: number, doy: number): number {
  const x = -Math.tan(latDeg * DEG) * Math.tan(declination(doy))
  if (x <= -1) return 24
  if (x >= 1) return 0
  return (24 / Math.PI) * Math.acos(x)
}

/** Saturation vapour pressure, kPa (Tetens) */
export const satVp = (tC: number) => 0.6108 * Math.exp((17.27 * tC) / (tC + 237.3))

/** Vapour pressure deficit, kPa */
export const vpd = (tC: number, rhPct: number) => satVp(tC) * (1 - Math.min(100, Math.max(0, rhPct)) / 100)

/** Priestley–Taylor reference ET for one hour, mm, from shortwave W/m² and air temperature, plus a small VPD term. */
export function et0Hourly(solarWm2: number, tC: number, rhPct: number): number {
  const es = satVp(tC)
  const delta = (4098 * es) / (tC + 237.3) ** 2
  const gamma = 0.066
  const rnMJ = Math.max(0, 0.6 * solarWm2) * 0.0036
  const radiative = (1.26 * (delta / (delta + gamma)) * rnMJ) / 2.45
  const aero = 0.02 * vpd(tC, rhPct)
  return Math.max(0, radiative + aero)
}

/**
 * Synthetic climate from latitude and day-of-year: seasonal and diurnal temperature cycles,
 * clear-sky radiation scaled by a seeded daily cloudiness, seeded rain days.
 * Stand-in until Open-Meteo history/forecast is loaded (see `seriesWeather`).
 */
export function syntheticWeather(opts: {
  lat: number
  startDate: string
  seed?: number
  elevationM?: number
}): WeatherSource {
  const { lat } = opts
  const seed = opts.seed ?? 1
  const start = new Date(`${opts.startDate}T00:00:00Z`)
  const absLat = Math.abs(lat)
  // fits: equator ~27 °C, Lisbon (39°) ~17 °C, Amsterdam (52°) ~10 °C, Helsinki (60°) ~5 °C
  const annualMean = 27 - 0.55 * Math.max(0, absLat - 20) - 0.0065 * (opts.elevationM ?? 0)
  const amp = Math.min(20, 1 + 0.14 * absLat)
  const south = lat < 0
  const dayCache = new Map<
    number,
    { cloud: number; rain: number; tShift: number; diurnal: number; windBase: number }
  >()

  const daily = (dayIndex: number) => {
    let d = dayCache.get(dayIndex)
    if (!d) {
      const r = rng(hashSeed(seed, dayIndex, Math.round(lat * 100)))
      const doy = dayOfYear(new Date(start.getTime() + dayIndex * 86400000))
      const summer = Math.cos(((2 * Math.PI) / 365) * (doy - (south ? 20 : 200)))
      // tropics: wet summers; 30–45°: dry (Mediterranean) summers; elsewhere: even
      const pWet =
        absLat < 23 ? 0.3 + 0.25 * summer : absLat >= 30 && absLat <= 45 ? 0.22 - 0.18 * summer : 0.3
      const wet = r.next() < pWet
      d = {
        cloud: wet ? 0.35 + 0.35 * r.next() : 0.05 + 0.3 * r.next(),
        rain: wet ? -Math.log(Math.max(1e-6, r.next())) * 6 : 0,
        tShift: r.gauss() * 2.2,
        diurnal: 7 + 5 * r.next(),
        windBase: 1 + 3 * r.next(),
      }
      dayCache.set(dayIndex, d)
    }
    return d
  }

  return {
    at(t: number) {
      const dayIndex = Math.floor(t / 86400)
      const hour = (t - dayIndex * 86400) / 3600
      const date = new Date(start.getTime() + dayIndex * 86400000)
      const doy = dayOfYear(date)
      const d = daily(dayIndex)
      // warmest ~day 200 in the north, ~day 20 in the south
      const season = Math.cos(((2 * Math.PI) / 365) * (doy - (south ? 20 : 200)))
      const mean = annualMean + amp * season + d.tShift
      // min near sunrise (~6h), max ~15h
      const diurnal = (d.diurnal * (1 - d.cloud * 0.6)) / 2
      const tempC = mean + diurnal * Math.sin(((hour - 9) / 24) * 2 * Math.PI)
      const se = Math.max(0, sinElevation(lat, doy, hour))
      const clear = 1361 * 0.75 * se ** 1.15
      const solarWm2 = clear * (1 - 0.75 * d.cloud)
      const dew = mean - diurnal - 2 - (d.cloud > 0.4 ? -1.5 : 1.5)
      const rhPct = Math.min(100, Math.max(15, (100 * satVp(Math.min(dew, tempC))) / satVp(tempC)))
      const rainMmH = d.rain > 0 && hour >= 13 && hour < 17 ? d.rain / 4 : 0
      const windMs = d.windBase * (0.6 + 0.6 * Math.max(0, Math.sin(((hour - 6) / 24) * 2 * Math.PI)))
      return { tempC, rhPct, solarWm2, windMs, rainMmH, et0MmH: et0Hourly(solarWm2, tempC, rhPct) }
    },
  }
}

/** Hourly series (e.g. from Open-Meteo), linearly interpolated. Index 0 = local midnight of the start date. */
export function seriesWeather(hours: Omit<WeatherNow, 'et0MmH'>[]): WeatherSource {
  if (hours.length === 0) throw new Error('empty weather series')
  return {
    at(t: number) {
      const h = Math.max(0, t / 3600)
      const i = Math.min(hours.length - 1, Math.floor(h))
      const j = Math.min(hours.length - 1, i + 1)
      const f = h - i
      const a = hours[i] as WeatherNow
      const b = hours[j] as WeatherNow
      const mix = (x: number, y: number) => x + (y - x) * f
      const tempC = mix(a.tempC, b.tempC)
      const rhPct = mix(a.rhPct, b.rhPct)
      const solarWm2 = mix(a.solarWm2, b.solarWm2)
      return {
        tempC,
        rhPct,
        solarWm2,
        windMs: mix(a.windMs, b.windMs),
        rainMmH: a.rainMmH,
        et0MmH: et0Hourly(solarWm2, tempC, rhPct),
      }
    },
  }
}
