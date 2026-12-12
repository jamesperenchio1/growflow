import type { NextConfig } from 'next'
const config: NextConfig = { transpilePackages: ['@growflow/ui', '@growflow/ir', '@growflow/catalog', '@growflow/sim', '@growflow/codegen', '@growflow/ai'] }
export default config
