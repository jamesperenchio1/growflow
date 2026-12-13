import { describe, expect, test } from 'vitest'
import { EXAMPLE_SPEC, extractJson, MockProvider, runDesign, type StageEvent } from './index'

const now = new Date('2026-12-12T00:00:00Z')
const broken = {
  ...EXAMPLE_SPEC,
  rules: [{ kind: 'schedule', device: 'soil1', windows: [{ on: '06:00', off: '20:00' }] }],
}

describe('extractJson', () => {
  test('fences, prose and trailing commas', () => {
    expect(extractJson('Sure!\n```json\n{"a": [1, 2,], "b": "}"}\n```')).toEqual({ a: [1, 2], b: '}' })
  })
})

describe('runDesign', () => {
  test('drafts, repairs from exact findings, reviews and returns a clean design', async () => {
    const events: StageEvent[] = []
    let sawFindings = ''
    const mock = new MockProvider((req) => {
      const last = req.messages[req.messages.length - 1]
      const text = typeof last?.content === 'string' ? last.content : ''
      if (req.tag === 'brief') return '{"scale":"home","plants":["basil"]}'
      if (req.tag === 'review') return '{"accept": true, "issues": []}'
      if (req.tag === 'draft') return `Here you go: ${JSON.stringify(broken)}`
      sawFindings = text
      return JSON.stringify(EXAMPLE_SPEC)
    })
    const r = await runDesign('basil on my balcony in Lisbon', {
      provider: mock,
      candidates: 2,
      now,
      onEvent: (e) => events.push(e),
    })
    expect(r.ok).toBe(true)
    expect(r.best?.evaluation.passed).toBe(true)
    expect(sawFindings).toMatch(/not something a rule can switch/)
    expect(events.map((e) => e.stage)).toEqual(
      expect.arrayContaining(['brief', 'draft', 'build', 'judge', 'repair', 'review', 'done']),
    )
    expect(r.usage.calls).toBeGreaterThanOrEqual(4)
    expect(r.byStage.draft?.calls).toBe(2)
  })

  test('schema errors are fed back until the JSON is valid', async () => {
    let n = 0
    const mock = new MockProvider((req) => {
      if (req.tag === 'brief') return '{}'
      if (req.tag === 'review') return '{"accept": true}'
      n++
      return n === 1
        ? JSON.stringify({ ...EXAMPLE_SPEC, boardId: 'arduino-nano-every' })
        : JSON.stringify(EXAMPLE_SPEC)
    })
    const r = await runDesign('basil', { provider: mock, candidates: 1, now })
    expect(r.ok).toBe(true)
    const second = mock.calls.find((c, i) => i > 1 && c.tag === 'draft')
    expect(JSON.stringify(second?.messages)).toMatch(/boardId/)
  })

  test('reports honestly when it cannot get clean', async () => {
    const mock = new MockProvider((req) => (req.tag === 'brief' ? '{}' : JSON.stringify(broken)))
    const r = await runDesign('basil', { provider: mock, candidates: 1, maxRounds: 2, now })
    expect(r.ok).toBe(false)
    expect(r.reason).toMatch(/Still failing/)
  })

  test('stops at the spend ceiling', async () => {
    const mock = new MockProvider((req) => (req.tag === 'brief' ? '{}' : JSON.stringify(broken)))
    const r = await runDesign('basil', { provider: mock, candidates: 1, maxRounds: 50, maxUsd: 0.0005, now })
    expect(r.ok).toBe(false)
    expect(r.usage.costUsd).toBeLessThan(0.002)
  })
  test('a spent time budget skips repairs and returns the best draft honestly', async () => {
    let repairs = 0
    const mock = new MockProvider((req) => {
      if (req.tag === 'brief') return '{}'
      if (req.tag === 'repair') repairs++
      return JSON.stringify(broken)
    })
    const r = await runDesign('basil', { provider: mock, candidates: 1, now, timeBudgetMs: 0 })
    expect(repairs).toBe(0)
    expect(r.ok).toBe(false)
    expect(r.best).toBeDefined()
    expect(r.reason).toMatch(/time limit/)
  })
})
