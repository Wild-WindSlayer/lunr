/** 核心对话引擎：CLI 和 Web 共用。 */

import { BrainMemory } from 'lunr-memory'
import type { RecalledMemory } from 'lunr-memory'
import { SessionLog } from './session-log.js'
import { MemoryWorker } from './memory-worker.js'
import { buildSystemPrompt, formatRecalled } from './context.js'
import { config } from './config.js'
import { log } from './logger.js'

export interface ChatResult {
  reply: string
  recalled: Array<{ reason: string; relevance: number; summary: string }>
}

export class ChatEngine {
  readonly log: SessionLog
  readonly worker?: MemoryWorker
  private readonly memory?: BrainMemory

  constructor() {
    this.log = new SessionLog(config.sessionLogPath)
    if (config.memoryEnabled) {
      this.memory = new BrainMemory({
        dbPath: config.memoryDbPath,
        llm: {
          apiKey: config.apiKey, baseURL: config.baseURL, model: config.model,
          timeoutMs: config.chatTimeoutMs, maxTokens: 2000,
        },
      })
      this.worker = new MemoryWorker(this.memory, this.log, config.workerStatePath, config.consolidationHour)
      this.worker.start()
    }
  }

  startSession(sessionId: string): void {
    this.log.append(sessionId, 'session/start', { model: config.model })
  }

  /** 处理一条用户消息，返回回复 + 召回摘要 */
  async chat(sessionId: string, userText: string): Promise<ChatResult> {
    const trimmed = userText.trim()
    if (!trimmed) return { reply: '', recalled: [] }

    // 1. 记日志
    this.log.append(sessionId, 'user/message', { text: trimmed })

    // 2. 召回记忆（异步编码可能还没好，召回到多少用多少）
    let recalled: RecalledMemory[] = []
    let recalledText = '(无相关记忆)'
    if (this.memory) {
      try {
        recalled = await this.memory.recall({
          text: trimmed,
          sessionId,
          maxResults: config.recallMaxResults,
          maxTokens: config.recallMaxTokens,
        })
        recalledText = formatRecalled(recalled)
        this.log.append(sessionId, 'memory/recalled', {
          count: recalled.length,
          reasons: recalled.map(r => r.reason),
        })
        log.info('memory', '召回完成', {
          session: sessionId,
          count: recalled.length,
          items: recalled.map(r => ({
            reason: r.reason,
            relevance: r.relevance,
            content: r.episode?.sceneSummary
              ?? (r.fact ? `${r.fact.subject} ${r.fact.predicate} ${r.fact.object}` : '(无摘要)'),
          })),
        })
      } catch (err) {
        log.error('memory', '召回失败，降级为无记忆', { session: sessionId, error: String(err) })
      }
    }

    // 3. 组装上下文（最近 N 轮原文兜底）
    const recent = this.log.recentTurns(sessionId, config.recentTurns)
    const historyForPrompt = recent.slice(0, -1)  // 去掉刚记的 user message
    const system = buildSystemPrompt(
      { memories: recalled, text: recalledText },
      historyForPrompt,
    )

    // 4. 调 LLM
    let reply: string
    try {
      reply = await this.callLLM(system, trimmed)
    } catch (err) {
      reply = `（出错了：${err}）`
    }

    // 5. 记助手日志
    this.log.append(sessionId, 'assistant/message', { text: reply })

    // 6. 异步丢进记忆编码队列（不等待）
    if (this.worker) {
      const turn = [...historyForPrompt, { role: 'user' as const, text: trimmed }]
        .concat([{ role: 'assistant' as const, text: reply }])
        .slice(-8)
      this.worker.enqueue(sessionId, turn)
    }

    return {
      reply,
      recalled: recalled.map(r => {
        const summary = r.episode?.sceneSummary ??
          (r.fact ? `${r.fact.subject} ${r.fact.predicate} ${r.fact.object}` : '')
        return { reason: r.reason, relevance: r.relevance, summary }
      }),
    }
  }

  /** 手动触发巩固（可指定会话，不指定则全局） */
  async consolidate(sessionId?: string): Promise<void> {
    if (this.worker) await this.worker.runConsolidation(sessionId)
  }

  /** 概念图快照（Web 可视化用，按会话隔离） */
  graph(sessionId: string): { nodes: Array<{ id: string; degree: number }>; edges: Array<{ from: string; to: string; relation: string; weight: number }> } {
    return this.memory?.graph(sessionId) ?? { nodes: [], edges: [] }
  }

  /** 列出所有会话（Web 下拉框用） */
  listSessions(): Array<{ id: string; lastTime: number; messageCount: number }> {
    return this.log.listSessions()
  }

  /** 读取会话历史（Web 页面刷新时恢复） */
  getHistory(sessionId: string): Array<{ role: 'user' | 'assistant'; text: string }> {
    return this.log.recentTurns(sessionId, 100)
  }

  close(): void {
    this.worker?.stop()
    this.memory?.close()
  }

  private async callLLM(system: string, userText: string): Promise<string> {
    const response = await fetch(`${config.baseURL.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userText },
        ],
        temperature: config.chatTemperature,
        max_tokens: config.chatMaxTokens,
        stream: false,
      }),
      signal: AbortSignal.timeout(config.chatTimeoutMs),
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`LLM failed: ${response.status} ${text.slice(0, 200)}`)
    }
    const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> }
    return (data.choices?.[0]?.message?.content ?? '').trim()
  }
}
