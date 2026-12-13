import type { z } from 'zod'
import type { ChatMessage, ChatProvider } from './provider'
import { formatIssues } from './spec'

/** Pull the first complete JSON object out of model text (fences, prose and trailing commas tolerated). */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const src = fenced?.[1] ?? text
  const start = src.indexOf('{')
  if (start < 0) throw new Error('no JSON object found')
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < src.length; i++) {
    const ch = src[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) {
      const body = src.slice(start, i + 1)
      try {
        return JSON.parse(body)
      } catch {
        return JSON.parse(body.replace(/,\s*([}\]])/g, '$1'))
      }
    }
  }
  throw new Error('unterminated JSON object')
}

export interface StructuredOptions {
  temperature?: number
  tag?: string
  /** extra repair rounds when the reply does not parse or validate */
  repairs?: number
  maxTokens?: number
  signal?: AbortSignal
  /** reasoning on the first attempt; fix-up rounds never think */
  thinking?: boolean
}

/**
 * Ask for JSON matching a Zod schema; on a parse or schema failure, show the model its
 * exact errors and ask again. Returns the parsed value and the full conversation.
 */
export async function structured<T extends z.ZodType>(
  provider: ChatProvider,
  schema: T,
  messages: ChatMessage[],
  opts: StructuredOptions = {},
): Promise<{ value: z.infer<T>; messages: ChatMessage[] }> {
  const convo = [...messages]
  const rounds = (opts.repairs ?? 2) + 1
  let lastError = ''
  for (let i = 0; i < rounds; i++) {
    const r = await provider.chat({
      messages: convo,
      json: true,
      temperature: i === 0 ? opts.temperature : 0.2,
      thinking: i === 0 ? opts.thinking : false,
      tag: opts.tag,
      maxTokens: opts.maxTokens,
      signal: opts.signal,
    })
    convo.push({ role: 'assistant', content: r.text })
    let raw: unknown
    try {
      raw = extractJson(r.text)
    } catch (e) {
      lastError = `Your reply was not valid JSON (${e instanceof Error ? e.message : e}).`
      convo.push({ role: 'user', content: `${lastError} Reply with only the JSON object.` })
      continue
    }
    const parsed = schema.safeParse(raw)
    if (parsed.success) return { value: parsed.data, messages: convo }
    const issues = formatIssues(parsed.error)
    lastError = `Schema errors: ${issues.join('; ')}`
    convo.push({
      role: 'user',
      content: `The JSON does not match the schema:\n${issues.map((x) => `- ${x}`).join('\n')}\nReturn the full corrected JSON object only.`,
    })
  }
  throw new Error(`model could not produce valid JSON: ${lastError}`)
}
