/** 配置：从 .env 读取（Node 26 内置 loadEnvFile） */

try {
  process.loadEnvFile(new URL('../.env', import.meta.url))
} catch {
  // 允许纯环境变量
}

const env = (key: string, fallback: string): string => process.env[key] ?? fallback
const intEnv = (key: string, fallback: number): number => Number(process.env[key] ?? fallback)

export const config = {
  apiKey: env('DEEPSEEK_API_KEY', ''),
  baseURL: env('DEEPSEEK_BASE_URL', 'https://api.deepseek.com'),
  model: env('DEEPSEEK_MODEL', 'deepseek-chat'),
  chatMaxTokens: intEnv('CHAT_MAX_TOKENS', 8000),
  chatTemperature: Number(env('CHAT_TEMPERATURE', '0.8')),
  chatTimeoutMs: intEnv('CHAT_TIMEOUT_MS', 600000),
  recentTurns: intEnv('RECENT_TURNS', 5),
  recallMaxResults: intEnv('RECALL_MAX_RESULTS', 10),
  recallMaxTokens: intEnv('RECALL_MAX_TOKENS', 1500),
  memoryDbPath: env('MEMORY_DB_PATH', './data/memory.db'),
  memoryEnabled: env('MEMORY_ENABLED', 'true') === 'true',
  consolidationHour: intEnv('CONSOLIDATION_HOUR', 3),
  sessionLogPath: env('SESSION_LOG_PATH', './data/sessions.jsonl'),
  webPort: intEnv('WEB_PORT', 3090),
  workerStatePath: env('WORKER_STATE_PATH', './data/worker-state.json'),
  shutdownTimeoutMs: intEnv('SHUTDOWN_TIMEOUT_MS', 30000),
  maxBodyBytes: intEnv('MAX_BODY_BYTES', 1048576),
}
