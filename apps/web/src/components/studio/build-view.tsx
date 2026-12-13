'use client'
import { bom, exportProject } from '@rootwire/codegen'
import { strToU8, zipSync } from 'fflate'
import { useMemo, useState } from 'react'
import { useStudio } from '@/lib/store'
import { Card } from './garden-view'

export function BuildView() {
  const project = useStudio((s) => s.project)
  const setTab = useStudio((s) => s.setTab)
  const ex = useMemo(() => {
    try {
      return exportProject(project)
    } catch (e) {
      return {
        ok: false as const,
        reason: 'invalid' as const,
        issues: [],
        error: e instanceof Error ? e.message : String(e),
      }
    }
  }, [project])
  const parts = useMemo(() => bom(project), [project])
  const files = ex.ok ? [...ex.files, ...ex.controllers.flatMap((c) => c.files)] : []
  const [open, setOpen] = useState<string>('BUILD.md')
  const file = files.find((f) => f.path === open) ?? files[0]

  const download = () => {
    const tree: Record<string, Uint8Array> = {}
    for (const f of files) tree[`rootwire-${slug(project.name)}/${f.path}`] = strToU8(f.content)
    const blob = new Blob([zipSync(tree, { level: 6 }) as BlobPart], { type: 'application/zip' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `rootwire-${slug(project.name)}.zip`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }

  if (!ex.ok)
    return (
      <Card title={ex.reason === 'unsafe' ? 'Locked: safety first' : 'Not ready to build'}>
        <p className="text-sm">
          {ex.reason === 'unsafe'
            ? 'This design has safety errors. Firmware and wiring guides unlock once they are fixed.'
            : ex.reason === 'no-controller'
              ? 'Add a controller board first.'
              : 'Fix the errors in Wiring and Program first.'}
        </p>
        <ul className="mt-2 flex flex-col gap-1 text-xs">
          {ex.issues.slice(0, 8).map((i) => (
            <li key={i.code + i.message}>● {i.message}</li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() => setTab('wiring')}
          className="mt-3 self-start rounded-full border-2 border-[var(--edge)] bg-[var(--color-sun)] px-4 py-1.5 text-sm font-bold text-[var(--color-ink)]"
        >
          Go to Wiring
        </button>
      </Card>
    )

  return (
    <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
      <aside className="flex flex-col gap-3">
        <button
          type="button"
          onClick={download}
          className="rounded-[var(--radius-tile)] border-2 border-[var(--edge)] bg-[var(--color-leaf)] px-4 py-4 text-left font-[family-name:var(--font-display)] text-xl font-extrabold text-[var(--color-ink)] shadow-[var(--shadow-tile)]"
        >
          Download project
          <span className="block font-sans text-xs font-normal">Firmware · wiring guide · parts list</span>
        </button>
        <Card title="Files">
          <ul className="flex flex-col font-mono text-xs">
            {files.map((f) => (
              <li key={f.path}>
                <button
                  type="button"
                  onClick={() => setOpen(f.path)}
                  className={`w-full truncate rounded px-1 py-0.5 text-left ${file?.path === f.path ? 'bg-[var(--color-sun)] text-[var(--color-ink)]' : ''}`}
                >
                  {f.path}
                </button>
              </li>
            ))}
          </ul>
        </Card>
        {ex.warnings.length > 0 && (
          <Card title="Heads-up">
            <ul className="flex flex-col gap-1 text-xs">
              {ex.warnings.map((w) => (
                <li key={w}>○ {w}</li>
              ))}
            </ul>
          </Card>
        )}
      </aside>
      <div className="flex min-w-0 flex-col gap-3">
        <Card title="Parts to buy">
          <div className="overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs opacity-70">
                <tr>
                  <th className="py-1">Qty</th>
                  <th>Maker</th>
                  <th>Model</th>
                  <th>What</th>
                </tr>
              </thead>
              <tbody>
                {parts.map((l) => (
                  <tr key={l.catalogId} className="border-t border-[var(--edge)]/15 align-top">
                    <td className="py-1 font-mono">{l.qty}</td>
                    <td>{l.maker}</td>
                    <td className="font-mono">{l.model}</td>
                    <td>
                      {l.name}
                      {l.notes.length > 0 && (
                        <span className="block text-xs opacity-70">{l.notes.join(' · ')}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        {file && (
          <section className="min-w-0 rounded-[var(--radius-tile)] border-2 border-[var(--edge)] bg-[var(--color-ink)] text-[var(--color-paper)] shadow-[var(--shadow-tile)]">
            <header className="border-b border-white/10 px-4 py-2 font-mono text-xs">{file.path}</header>
            <pre className="max-h-[60vh] overflow-auto p-4 font-mono text-xs leading-relaxed">
              {file.content}
            </pre>
          </section>
        )}
      </div>
    </div>
  )
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'garden'
