/** 极简结构化日志：时间戳 + 级别 + 模块。零依赖。 */

type Level = 'INFO' | 'WARN' | 'ERROR'

function emit(level: Level, scope: string, message: string, data?: unknown): void {
  const d = new Date()
  const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
  // 本地时间：2026-12-16 10:22:28.960（不用 toISOString 的 UTC）
  const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
  const tail = data === undefined ? '' : ` ${JSON.stringify(data)}`
  const line = `[${ts}] [${level}] [${scope}] ${message}${tail}`
  if (level === 'ERROR') console.error(line)
  else console.log(line)
}

export const log = {
  info: (scope: string, message: string, data?: unknown): void => emit('INFO', scope, message, data),
  warn: (scope: string, message: string, data?: unknown): void => emit('WARN', scope, message, data),
  error: (scope: string, message: string, data?: unknown): void => emit('ERROR', scope, message, data),
}
