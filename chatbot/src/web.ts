/** Web 入口：Node 内置 HTTP 服务 + 单页聊天界面。零框架，生产可用。 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFileSync, existsSync, watch, type FSWatcher } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { ChatEngine } from './chat-engine.js'
import { config } from './config.js'
import { log } from './logger.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = join(__dirname, '..', 'public')
const HTML_PATH = join(PUBLIC_DIR, 'index.html')
const STARTED_AT = Date.now()

function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

/** 读请求体，带大小限制，防止恶意请求打爆内存 */
async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    size += buf.length
    if (size > config.maxBodyBytes) throw new Error('请求体过大')
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function main(): Promise<void> {
  if (!config.apiKey) {
    log.error('web', '缺少 DEEPSEEK_API_KEY，请在 chatbot/.env 配置')
    process.exit(1)
  }

  // 静态页面启动时读一次，不每次请求都读磁盘
  if (!existsSync(HTML_PATH)) {
    log.error('web', 'public/index.html 不存在', { path: HTML_PATH })
    process.exit(1)
  }
  let html = readFileSync(HTML_PATH)

  // 热更新：监听整个 public 目录（编辑器原子写会替换 inode，监听单文件会失效）
  // 加防抖：一次保存可能触发多个事件，合并成一次推送
  const sseClients = new Set<ServerResponse>()
  let reloadTimer: ReturnType<typeof setTimeout> | undefined
  let pendingEvents: Array<{ event: string; filename: string | null }> = []
  const watcher: FSWatcher = watch(PUBLIC_DIR, (event, filename) => {
    pendingEvents.push({ event, filename: filename ? String(filename) : null })
    if (reloadTimer) clearTimeout(reloadTimer)
    reloadTimer = setTimeout(() => {
      const events = pendingEvents
      pendingEvents = []
      try {
        const next = readFileSync(HTML_PATH)
        // 内容没变就不推送（过滤无关文件/误报事件）
        if (next.equals(html)) {
          log.info('web', 'public 目录事件（内容未变，忽略）', { events })
          return
        }
        html = next
        for (const client of sseClients) client.write(`data: reload\n\n`)
        log.info('web', '页面热更新已推送', { events })
      } catch (err) {
        log.warn('web', '页面重载失败', { error: String(err) })
      }
    }, 100)
  })

  const engine = new ChatEngine()
  const activeRequests = new Set<ServerResponse>()
  let shuttingDown = false

  const server = createServer(async (req, res) => {
    const isSse = (req.url ?? '').startsWith('/api/hot-reload')
    if (!isSse) {
      activeRequests.add(res)
      res.on('close', () => activeRequests.delete(res))
    }

    try {
      await handle(req, res)
    } catch (err) {
      log.error('http', '未捕获请求异常', {
        method: req.method, url: req.url, error: String(err),
      })
      if (!res.headersSent) json(res, 500, { error: 'internal error' })
      else res.end()
    }
  })

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (shuttingDown) {
      res.writeHead(503, { 'Connection': 'close' })
      res.end('shutting down')
      return
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)

    // 热更新推送流（SSE）：浏览器连上后，页面文件变化会收到 reload 消息
    if (url.pathname === '/api/hot-reload' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      })
      // 带启动时间戳：浏览器据此判断是否服务重启过（进程热重载后自动刷新页面）
      res.write(`data: ready:${STARTED_AT}\n\n`)
      sseClients.add(res)
      req.on('close', () => sseClients.delete(res))
      return
    }

    // 静态页面
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(html)
      return
    }

    // 静态资源（vendor/marked.js 等）：只允许 public/ 下的白名单后缀
    if (url.pathname.startsWith('/vendor/')) {
      const safe = url.pathname.replace(/[^a-zA-Z0-9/._-]/g, '')
      const file = join(PUBLIC_DIR, safe)
      if (existsSync(file) && file.startsWith(PUBLIC_DIR)) {
        const ext = file.split('.').pop()
        const mime = ext === 'js' ? 'application/javascript; charset=utf-8'
          : ext === 'css' ? 'text/css; charset=utf-8' : 'application/octet-stream'
        res.writeHead(200, { 'Content-Type': mime })
        res.end(readFileSync(file))
        return
      }
    }

    // 健康检查（Docker / systemd / 负载均衡用）
    if (url.pathname === '/api/health' && req.method === 'GET') {
      json(res, 200, {
        status: 'ok',
        uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
        model: config.model,
        memoryEnabled: config.memoryEnabled,
        queueLength: engine.worker?.queueLength ?? 0,
        lastConsolidationDate: engine.worker?.lastConsolidationDate ?? '(disabled)',
        activeRequests: activeRequests.size,
      })
      return
    }

    // 概念图快照（前端可视化，按会话隔离）
    if (url.pathname === '/api/graph' && req.method === 'GET') {
      const sessionId = url.searchParams.get('session') ?? 'default'
      json(res, 200, engine.graph(sessionId))
      return
    }

    // 列出所有会话（前端下拉框）
    if (url.pathname === '/api/sessions' && req.method === 'GET') {
      json(res, 200, { sessions: engine.listSessions() })
      return
    }

    // 获取历史
    if (url.pathname === '/api/history' && req.method === 'GET') {
      const sessionId = url.searchParams.get('session') ?? 'default'
      json(res, 200, { messages: engine.getHistory(sessionId) })
      return
    }

    // 发送消息
    if (url.pathname === '/api/chat' && req.method === 'POST') {
      let body: string
      try {
        body = await readBody(req)
      } catch (err) {
        json(res, 413, { error: String(err) })
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(body)
      } catch {
        json(res, 400, { error: 'invalid JSON' })
        return
      }
      const { sessionId, message } = parsed as { sessionId?: string; message?: string }
      if (!message?.trim()) { json(res, 400, { error: 'message required' }); return }

      const sid = sessionId ?? 'default'
      log.info('http', 'chat', { session: sid, chars: message.length })
      engine.startSession(sid)
      const result = await engine.chat(sid, message)
      json(res, 200, result)
      return
    }

    // 手动巩固（可指定会话，前端图谱按钮用）
    if (url.pathname === '/api/consolidate' && req.method === 'POST') {
      let sessionId: string | undefined
      try {
        const body = await readBody(req)
        if (body) sessionId = (JSON.parse(body) as { sessionId?: string }).sessionId
      } catch { /* 无 body 或非法 JSON → 全局巩固 */ }
      log.info('http', '手动巩固', sessionId ? { session: sessionId } : undefined)
      await engine.consolidate(sessionId)
      json(res, 200, { ok: true })
      return
    }

    // 状态（保留兼容）
    if (url.pathname === '/api/status') {
      json(res, 200, {
        model: config.model,
        memoryEnabled: config.memoryEnabled,
        sessionLogPath: config.sessionLogPath,
        queueLength: engine.worker?.queueLength ?? 0,
        lastConsolidationDate: engine.worker?.lastConsolidationDate ?? '(disabled)',
      })
      return
    }

    res.writeHead(404); res.end('not found')
  }

  // 单个请求最长等待时间（略大于 chat 超时）
  server.requestTimeout = config.chatTimeoutMs + 10_000
  server.headersTimeout = 30_000
  server.keepAliveTimeout = 75_000

  server.listen(config.webPort, () => {
    log.info('web', '服务已启动', {
      url: `http://localhost:${config.webPort}`,
      model: config.model,
      memory: config.memoryEnabled,
    })
  })

  /** 优雅关闭：停止接收 → 等活跃请求（带超时）→ 停 worker → 退出 */
  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return
    shuttingDown = true
    log.info('web', `收到 ${signal}，开始优雅关闭`)

    // 设硬超时，防止请求卡死导致永远退不出
    const forceExit = setTimeout(() => {
      log.warn('web', '关闭超时，强制退出', { pending: activeRequests.size })
      process.exit(1)
    }, config.shutdownTimeoutMs)
    forceExit.unref()

    // 先停文件监听和 SSE 长连接，否则会挂住 server.close
    watcher.close()
    if (reloadTimer) clearTimeout(reloadTimer)
    for (const client of sseClients) client.end()
    sseClients.clear()

    await new Promise<void>(resolve => {
      server.close(() => resolve())
    })

    // server.close 等连接结束；keep-alive 连接可能不触发 close，主动断
    for (const res of activeRequests) res.setHeader('Connection', 'close')
    if (activeRequests.size > 0) {
      await Promise.race([
        new Promise<void>(resolve => {
          const check = setInterval(() => {
            if (activeRequests.size === 0) { clearInterval(check); resolve() }
          }, 100)
        }),
        new Promise<void>(resolve => setTimeout(resolve, config.shutdownTimeoutMs)),
      ])
    }

    engine.close()
    clearTimeout(forceExit)
    log.info('web', '服务已安全停止')
    process.exit(0)
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))

  // 兜底：任何未捕获异常/拒绝都记日志，不静默崩
  process.on('uncaughtException', err => {
    log.error('process', 'uncaughtException', { error: String(err) })
  })
  process.on('unhandledRejection', reason => {
    log.error('process', 'unhandledRejection', { reason: String(reason) })
  })
}

main().catch(err => {
  log.error('web', '启动失败', { error: String(err) })
  process.exit(1)
})
