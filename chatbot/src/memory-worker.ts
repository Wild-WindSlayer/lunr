/**
 * 异步记忆引擎：编码不阻塞对话。
 *
 * 两件事：
 * 1. 对话时把 encode 丢进队列，后台串行处理；最近几轮原文由 context.ts 兜底。
 * 2. 定时巩固（consolidate + decay），默认凌晨 3 点本地时间。
 *
 * 生产化：队列和上次巩固日期落盘到 worker-state.json。
 * 进程重启后恢复未处理队列，跨天漏跑时启动即补跑。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { BrainMemory } from 'lunr-memory'
import type { SessionLog } from './session-log.js'
import { log } from './logger.js'

export interface EncodeJob {
  sessionId: string
  messages: Array<{ role: 'user' | 'assistant'; text: string }>
  queuedAt: number
}

interface WorkerState {
  lastConsolidationDate: string
  pending: EncodeJob[]
}

const EMPTY_STATE: WorkerState = { lastConsolidationDate: '', pending: [] }

export class MemoryWorker {
  private readonly memory: BrainMemory
  private readonly log: SessionLog
  private readonly statePath: string
  private readonly consolidationHour: number
  private state: WorkerState
  private running = false
  private ticking = false
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(memory: BrainMemory, log: SessionLog, statePath: string, consolidationHour = 3) {
    this.memory = memory
    this.log = log
    this.statePath = statePath
    this.consolidationHour = consolidationHour
    this.state = this.loadState()
  }

  /** 启动后台循环：恢复队列 + 补跑巩固 + 每 5 秒 tick */
  start(): void {
    if (this.running) return
    this.running = true
    log.info('worker', '启动', {
      consolidationHour: this.consolidationHour,
      pending: this.state.pending.length,
      lastConsolidation: this.state.lastConsolidationDate || '(never)',
    })
    this.timer = setInterval(() => void this.tick(), 5_000)
    void this.tick()  // 立即跑一次：恢复队列 + 判断是否需要补跑
  }

  stop(): void {
    if (!this.running) return
    this.running = false
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.saveState()
    log.info('worker', '停止', { pending: this.state.pending.length })
  }

  /** 队列长度（健康检查用） */
  get queueLength(): number {
    return this.state.pending.length
  }

  /** 上次巩固日期（健康检查用） */
  get lastConsolidationDate(): string {
    return this.state.lastConsolidationDate
  }

  /** 把一轮对话丢进编码队列，立即落盘（不等待编码） */
  enqueue(sessionId: string, messages: Array<{ role: 'user' | 'assistant'; text: string }>): void {
    this.state.pending.push({ sessionId, messages, queuedAt: Date.now() })
    this.saveState()
    this.log.append(sessionId, 'memory/encode-queued', {
      count: messages.length, queueLength: this.state.pending.length,
    })
  }

  /** 触发一次巩固 + 衰减（Web 按钮可指定会话；定时任务走全局） */
  async runConsolidation(sessionId?: string): Promise<void> {
    log.info('worker', '巩固开始', sessionId ? { session: sessionId } : undefined)
    try {
      const c = await this.memory.consolidate(sessionId)
      const d = await this.memory.decay()
      this.log.append(sessionId ?? 'system', 'memory/consolidated', { ...c })
      this.log.append(sessionId ?? 'system', 'memory/decayed', { ...d })
      // 只有全局巩固才更新每日标记；单会话手动巩固不影响定时任务判断
      if (!sessionId) {
        this.state.lastConsolidationDate = this.dayKey(new Date())
        this.saveState()
      }
      log.info('worker', '巩固完成', {
        ...(sessionId ? { session: sessionId } : {}),
        migrated: c.migrated, links: c.links, conflicts: c.conflicts, merged: c.merged, archived: d.archived,
      })
    } catch (err) {
      log.error('worker', '巩固失败', { error: String(err) })
    }
  }

  private async tick(): Promise<void> {
    if (!this.running || this.ticking) return
    this.ticking = true
    try {
      // 1. 处理队列：一次一条，防止慢 LLM 期间多个 tick 并发
      if (this.state.pending.length > 0) {
        const job = this.state.pending[0]
        try {
          const ep = await this.memory.encode({ sessionId: job.sessionId, messages: job.messages })
          this.log.append(job.sessionId, 'memory/encoded', {
            episodeId: ep?.id ?? null,
            sceneSummary: ep?.sceneSummary ?? '(filtered)',
            waitedMs: Date.now() - job.queuedAt,
          })
          log.info('worker', '编码完成', {
            summary: ep?.sceneSummary ?? '(过滤)',
            waitedMs: Date.now() - job.queuedAt,
          })
        } catch (err) {
          this.log.append(job.sessionId, 'memory/encoded', {
            error: String(err), waitedMs: Date.now() - job.queuedAt,
          })
          log.error('worker', '编码失败', { error: String(err) })
        }
        this.state.pending.shift()
        this.saveState()
      }

      // 2. 巩固检查：过了巩固点且今天没跑过 → 跑
      const now = new Date()
      const today = this.dayKey(now)
      if (now.getHours() >= this.consolidationHour && this.state.lastConsolidationDate !== today) {
        await this.runConsolidation()
      }
    } finally {
      this.ticking = false
    }
  }

  private dayKey(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }

  private loadState(): WorkerState {
    if (!existsSync(this.statePath)) return { ...EMPTY_STATE, pending: [] }
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<WorkerState>
      const pending = Array.isArray(parsed.pending)
        ? parsed.pending.filter(j => j && typeof j.sessionId === 'string' && Array.isArray(j.messages))
        : []
      return {
        lastConsolidationDate: typeof parsed.lastConsolidationDate === 'string' ? parsed.lastConsolidationDate : '',
        pending,
      }
    } catch (err) {
      log.warn('worker', '状态文件损坏，忽略', { error: String(err) })
      return { ...EMPTY_STATE, pending: [] }
    }
  }

  /** 原子写：先写 .tmp 再 rename，避免进程被杀时写坏状态文件 */
  private saveState(): void {
    try {
      const dir = dirname(this.statePath)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      const tmp = `${this.statePath}.tmp`
      writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8')
      renameSync(tmp, this.statePath)
    } catch (err) {
      log.error('worker', '状态持久化失败', { error: String(err) })
    }
  }
}
