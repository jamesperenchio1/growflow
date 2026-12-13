# GrowFlow: agent guide

Local-first hydroponics and grow planner. Next.js App Router, TypeScript, Tailwind, shadcn/Radix,
Dexie (IndexedDB), Zustand, TanStack Query. There is no backend: user data lives only in the browser.

## Commands

```bash
npm run dev
npx tsc --noEmit && npm run build
```

`npm run lint` calls `next lint`, which this Next.js version no longer has. `npm test` and
`npm run test:e2e` have no config or tests yet. Don't report any of them as passing.

## Where things live

| Area | Path |
|---|---|
| Pages | `src/app/` |
| Database schema | `src/lib/db.ts` |
| Data access | `src/hooks/` |
| UI state | `src/store/` |
| Plant, pest, nutrient and system reference data | `src/data/` |
| Weather, moon and plant APIs | `src/lib/api/` |

## Rules

- **Never change the existing `this.version(1)` in `src/lib/db.ts`.** Add a new version with an
  upgrade, or people lose their data.
- `NEXT_PUBLIC_*` keys are visible to every visitor. Don't add a secret one.
- `garden` is a separate project with similar features. Don't copy its schema across.
