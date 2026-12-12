import './globals.css'
import type { ReactNode } from 'react'
export const metadata = { title: 'GrowFlow', description: 'Design, simulate and build smart gardens' }
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>
}
