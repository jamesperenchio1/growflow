import { describe, expect, it } from 'vitest'
import { dayLength, dayOfYear, sunPosition } from './sun'

describe('sun', () => {
  it('equator at equinox noon is overhead; poles are dark in winter', () => {
    expect(sunPosition(0, dayOfYear('2026-03-20'), 12).elevation).toBeGreaterThan(87)
    expect(dayLength(80, dayOfYear('2026-12-21'))).toBe(0)
    expect(dayLength(80, dayOfYear('2026-06-21'))).toBe(24)
  })
  it('London midsummer noon is about 62° and the day about 16.5 h; sun is south at noon', () => {
    const s = sunPosition(51.5, dayOfYear('2026-06-21'), 12)
    expect(s.elevation).toBeGreaterThan(60)
    expect(s.elevation).toBeLessThan(64)
    expect(dayLength(51.5, dayOfYear('2026-06-21'))).toBeGreaterThan(16)
    expect(sunPosition(51.5, 172, 11.9).azimuth).toBeGreaterThan(150)
    expect(sunPosition(51.5, 172, 9).azimuth).toBeLessThan(180)
  })
})
