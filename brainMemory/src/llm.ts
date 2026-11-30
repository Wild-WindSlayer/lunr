import type { BrainMemoryConfig } from './types.js'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export class LLMClient {
  private readonly apiKey: string
  private readonly baseURL: string
  private readonly model: string

  constructor(config: BrainMemoryConfig['llm']) {
    this.apiKey = config.apiKey
    this.baseURL = (config.baseURL ?? 'https://api.deepseek.com').replace(/\/$/, '')
    this.model = config.model
  }

  /** 裸调用，OpenAI 兼容 /chat/completions，JSON mode */
  async chatJSON<T>(system: string, user: string, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${this.baseURL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.2,
        stream: false,
      }),
      signal,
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
