export const palette = {
  soil: '#2B1D14',
  loam: '#5A3E2B',
  paper: '#FBF7EE',
  ink: '#14110F',
  leaf: '#1FBF5B',
  sprout: '#B8F35A',
  sun: '#FFC21A',
  water: '#1A8CFF',
  bloom: '#FF4D6D',
  copper: '#D9822B',
} as const

export type PaletteName = keyof typeof palette

/** Wire colours follow real-world convention. */
export const wireColors = {
  power: '#D7263D',
  ground: '#14110F',
  signal: '#1A8CFF',
  i2cSda: '#1FBF5B',
  i2cScl: '#FFC21A',
  pwm: '#8E5CF7',
} as const
