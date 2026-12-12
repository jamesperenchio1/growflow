import type { NextConfig } from 'next'

const config: NextConfig = {
  transpilePackages: [
    '@rootwire/ui',
    '@rootwire/ir',
    '@rootwire/catalog',
    '@rootwire/sim',
    '@rootwire/codegen',
    '@rootwire/ai',
  ],
}
export default config
