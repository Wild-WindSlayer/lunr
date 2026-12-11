/**
 * 会话日志：append-only JSONL，记录完整对话与记忆事件。
 * 类似 dsh 的 Session 事件日志——每条事件一行，只追加不修改。
 * 当前只记录不用（"用不用得上再说"），但结构保留完整。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

export type SessionEventType =
  | 'session/start'
  | 'user/message'
  | 'assistant/message'
  | 'memory/recalled'
  | 'memory/encode-queued'
  | 'memory/encoded'
  | 'memory/consolidated'
  | 'memory/decayed'

export interface SessionEvent {
  seq: number
  type: SessionEventType
  time: number
  sessionId: string
  data: Record<string, unknown>
}

export class SessionLog {
  private readonly path: string
  private seq = 0

  constructor(path: string) {
    this.path = path
    const dir = dirname(path)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    if (existsSync(path)) {
      // 恢复 seq：读最后一行
      const lines = readFileSync(path, 'utf-8').trim().split('\n').filter(Boolean)
      if (lines.length > 0) {
        try {
          const last = JSON.parse(lines[lines.length - 1]!) as SessionEvent
          this.seq = last.seq
        } catch {
          // 坏行忽略
        }
      }
    }
  }

  /** 追加一条事件（同步写，保证不丢） */
  append(sessionId: string, type: SessionEventType, data: Record<string, unknown>): SessionEvent {
    const event: SessionEvent = {
      seq: ++this.seq,
      type,
      time: Date.now(),
      sessionId,
      data,
    }
    appendFileSync(this.path, JSON.stringify(event) + '\n', 'utf-8')
    return event
  }

  /** 读取某会话的所有事件（用于恢复上下文/审计） */
  read(sessionId: string): SessionEvent[] {
    if (!existsSync(this.path)) return []
    return readFileSync(this.path, 'utf-8')
      .trim().split('\n').filter(Boolean)
      .map(line => {
        try { return JSON.parse(line) as SessionEvent } catch { return undefined }
      })
      .filter((e): e is SessionEvent => e !== undefined && e.sessionId === sessionId)
  }

  /** 读取某会话最后 N 轮 user/assistant 消息（上下文兜底用） */
  recentTurns(sessionId: string, n: number): Array<{ role: 'user' | 'assistant'; text: string }> {
    const events = this.read(sessionId)
      .filter(e => e.type === 'user/message' || e.type === 'assistant/message')
      .slice(-n * 2)  // 一轮 = user + assistant
    return events.map(e => ({
      role: e.type === 'user/message' ? 'user' as const : 'assistant' as const,
      text: String(e.data['text'] ?? ''),
    }))
  }
}
