/** 极简结构化日志：时间戳 + 级别 + 模块。零依赖。 */

type Level = 'INFO' | 'WARN' | 'ERROR'

function emit(level: Level, scope: string, message: string, data?: unknown): void {
  const ts = new Date().toISOString()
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
