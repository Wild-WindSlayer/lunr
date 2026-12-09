import type { BrainMemoryConfig } from './types.js'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export class LLMClient {
  private readonly apiKey: string
  private readonly baseURL: string
  private readonly model: string
  private readonly timeoutMs: number
  private readonly maxTokens?: number
  private readonly extraBody: Record<string, unknown>

  constructor(config: BrainMemoryConfig['llm']) {
    this.apiKey = config.apiKey
    this.baseURL = (config.baseURL ?? 'https://api.deepseek.com').replace(/\/$/, '')
    this.model = config.model
    this.timeoutMs = config.timeoutMs ?? 300_000  // 默认 5 分钟
    this.maxTokens = config.maxTokens
    this.extraBody = config.extraBody ?? {}
  }

  /** 裸调用，OpenAI 兼容 /chat/completions，JSON mode。直接传结构化消息数组，保留顺序与角色 */
  async chatJSON<T>(messages: ChatMessage[], signal?: AbortSignal): Promise<T> {
    // 合并外部取消信号与超时信号
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs)
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal

    const response = await fetch(`${this.baseURL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        messages,
        response_format: { type: 'json_object' },
        temperature: 0.2,
        stream: false,
        ...(this.maxTokens !== undefined ? { max_tokens: this.maxTokens } : {}),
        ...this.extraBody,
      }),
      signal: combinedSignal,
    })

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`LLM request failed: ${response.status} ${text.slice(0, 500)}`)
    }

    const data = await response.json() as {
      choices?: Array<{ message?: { content?: string } }>
    }
    const content = data.choices?.[0]?.message?.content
    if (!content) throw new Error('LLM returned empty content')

    return JSON.parse(content) as T
  }
}
