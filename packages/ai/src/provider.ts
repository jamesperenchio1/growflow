/**
 * Chat providers. One model does everything: DeepSeek V4.1 Flash through the OpenCode
 * gateway. The harness, not a bigger model, makes it reliable.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | ChatPart[]
}

export type ChatPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export interface ChatRequest {
  messages: ChatMessage[]
  temperature?: number
  maxTokens?: number
  /** ask for a JSON object back */
  json?: boolean
  /** model reasoning before answering (DeepSeek thinking mode); default on */
  thinking?: boolean
  /** label for usage accounting (stage name) */
  tag?: string
  signal?: AbortSignal
}

export interface Usage {
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  calls: number
  costUsd: number
}

export interface ChatResponse {
  text: string
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number }
  model: string
}

export interface ChatProvider {
  readonly model: string
  chat(req: ChatRequest): Promise<ChatResponse>
}

export const emptyUsage = (): Usage => ({
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  calls: 0,
  costUsd: 0,
})

/** USD per 1M tokens. Promo prices change: keep them in config, recheck each milestone. */
export interface Pricing {
  input: number
  cachedInput: number
  output: number
}

export const MODELS = {
  'deepseek-v4.1-flash': { input: 0.12, cachedInput: 0.012, output: 0.48 },
} satisfies Record<string, Pricing>

export const DEFAULT_MODEL = 'deepseek-v4.1-flash'
export const OPENCODE_GO_URL = 'https://opencode.ai/inference/go/openai/v1/chat/completions'

export interface OpenCodeOptions {
  apiKey?: string
  model?: string
  url?: string
  /** groups requests in the OpenCode console */
  session?: string
  pricing?: Pricing
  retries?: number
  timeoutMs?: number
  fetch?: typeof fetch
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = false,
  ) {
    super(message)
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** OpenAI-compatible chat completions on the OpenCode gateway. */
export class OpenCodeProvider implements ChatProvider {
  readonly model: string
  private readonly url: string
  private readonly apiKey: string
  private readonly session: string
  private readonly retries: number
  private readonly timeoutMs: number
  private readonly doFetch: typeof fetch
  private jsonModeOk = true

  constructor(opts: OpenCodeOptions = {}) {
    this.model = opts.model ?? process.env.OPENCODE_MODEL ?? DEFAULT_MODEL
    this.url = opts.url ?? process.env.OPENCODE_URL ?? OPENCODE_GO_URL
    // In cloud sessions the network proxy injects the real key; a placeholder is enough there.
    this.apiKey = opts.apiKey ?? process.env.OPENCODE_API_KEY ?? 'proxy-injected'
    this.session =
      opts.session ?? `rootwire-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    this.retries = opts.retries ?? 4
    this.timeoutMs = opts.timeoutMs ?? 120_000
    this.doFetch = opts.fetch ?? fetch
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    let lastErr: unknown
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        return await this.once(req)
      } catch (e) {
        lastErr = e
        const retryable = e instanceof ProviderError ? e.retryable : true
        if (!retryable || attempt === this.retries || req.signal?.aborted) throw e
        await sleep(Math.min(30_000, 800 * 2 ** attempt + Math.random() * 400))
      }
    }
    throw lastErr
  }

  private async once(req: ChatRequest): Promise<ChatResponse> {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs)
    const onAbort = () => ctl.abort()
    req.signal?.addEventListener('abort', onAbort)
    const body: Record<string, unknown> = {
      model: this.model,
      messages: req.messages,
      temperature: req.temperature ?? 0.4,
      max_tokens: req.maxTokens ?? 8000,
      stream: false,
    }
    if (req.thinking === false) body.thinking = { type: 'disabled' }
    if (req.json && this.jsonModeOk) body.response_format = { type: 'json_object' }
    try {
      const res = await this.doFetch(this.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
          'x-opencode-session': this.session,
        },
        body: JSON.stringify(body),
        signal: ctl.signal,
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        if (res.status === 400 && body.response_format && /response_format|json/i.test(text)) {
          this.jsonModeOk = false
          throw new ProviderError('JSON mode unsupported; retrying without it', 400, true)
        }
        const retryable = res.status === 429 || res.status >= 500 || res.status === 408
        throw new ProviderError(`${res.status} ${text.slice(0, 300)}`, res.status, retryable)
      }
      const data = (await res.json()) as {
        model?: string
        choices?: { message?: { content?: string | null } }[]
        usage?: {
          prompt_tokens?: number
          completion_tokens?: number
          prompt_cache_hit_tokens?: number
          prompt_tokens_details?: { cached_tokens?: number }
        }
      }
      const text = data.choices?.[0]?.message?.content ?? ''
      if (!text) throw new ProviderError('empty completion', res.status, true)
      return {
        text,
        model: data.model ?? this.model,
        usage: {
          inputTokens: data.usage?.prompt_tokens ?? 0,
          outputTokens: data.usage?.completion_tokens ?? 0,
          cachedTokens:
            data.usage?.prompt_cache_hit_tokens ?? data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
        },
      }
    } catch (e) {
      if (e instanceof ProviderError) throw e
      throw new ProviderError(e instanceof Error ? e.message : String(e), undefined, true)
    } finally {
      clearTimeout(timer)
      req.signal?.removeEventListener('abort', onAbort)
    }
  }
}

/** Wraps a provider to count tokens and cost per stage, and enforce a spend ceiling. */
export class Metered implements ChatProvider {
  readonly usage: Usage = emptyUsage()
  readonly byTag: Record<string, Usage> = {}
  constructor(
    readonly inner: ChatProvider,
    readonly pricing: Pricing = MODELS[DEFAULT_MODEL],
    readonly maxUsd = Number.POSITIVE_INFINITY,
  ) {}
  get model() {
    return this.inner.model
  }
  async chat(req: ChatRequest): Promise<ChatResponse> {
    if (this.usage.costUsd >= this.maxUsd)
      throw new ProviderError(`AI budget of $${this.maxUsd.toFixed(2)} used up`, undefined, false)
    const r = await this.inner.chat(req)
    const u = r.usage
    const cost =
      ((u.inputTokens - u.cachedTokens) * this.pricing.input +
        u.cachedTokens * this.pricing.cachedInput +
        u.outputTokens * this.pricing.output) /
      1e6
    const tag = req.tag ?? 'other'
    if (!this.byTag[tag]) this.byTag[tag] = emptyUsage()
    for (const t of [this.usage, this.byTag[tag]]) {
      t.inputTokens += u.inputTokens
      t.outputTokens += u.outputTokens
      t.cachedTokens += u.cachedTokens
      t.calls++
      t.costUsd += cost
    }
    return r
  }
}

/** Deterministic provider for tests: a function from request to reply text. */
export class MockProvider implements ChatProvider {
  readonly model = 'mock'
  readonly calls: ChatRequest[] = []
  constructor(private readonly reply: (req: ChatRequest, n: number) => string | Promise<string>) {}
  async chat(req: ChatRequest): Promise<ChatResponse> {
    this.calls.push(req)
    const text = await this.reply(req, this.calls.length - 1)
    const chars = JSON.stringify(req.messages).length
    return {
      text,
      model: this.model,
      usage: { inputTokens: Math.ceil(chars / 4), outputTokens: Math.ceil(text.length / 4), cachedTokens: 0 },
    }
  }
}
