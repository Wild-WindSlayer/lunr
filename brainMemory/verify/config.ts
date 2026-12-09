/**
 * 验证程序配置 —— 从 .env 读取（Node 26 内置 process.loadEnvFile，零依赖）。
 * 复制 .env.example 为 .env 并填入配置即可运行。
 */

// Node 26 内置：加载同目录上级的 .env 到 process.env（已存在的环境变量不会被覆盖）
try {
  process.loadEnvFile(new URL('../.env', import.meta.url))
} catch {
  // .env 不存在时静默跳过，允许纯环境变量运行
}

export const config = {
  apiKey: process.env['DEEPSEEK_API_KEY'] ?? '',
  baseURL: process.env['DEEPSEEK_BASE_URL'] ?? 'https://api.deepseek.com',
  model: process.env['DEEPSEEK_MODEL'] ?? 'deepseek-chat',
  timeoutMs: Number(process.env['LLM_TIMEOUT_MS'] ?? 300000),
  maxTokens: Number(process.env['LLM_MAX_TOKENS'] ?? 800),
  dbPath: './verify/memory-verify.db',
}
