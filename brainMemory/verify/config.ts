/**
 * 验证程序配置 —— 把 apiKey 填上即可运行。
 * 也可以用环境变量 DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL / DEEPSEEK_MODEL 覆盖。
 */

export const config = {
  apiKey: process.env['DEEPSEEK_API_KEY'] ?? 'sk-SExQm1KW8Bfc9GK588yBmcE2NfEfEFDNMx1AZAceab8WLWD2', // ← 填你的 DeepSeek API key，或设环境变量
  baseURL: process.env['DEEPSEEK_BASE_URL'] ?? 'http://192.168.241.10:3000/v1',
  model: process.env['DEEPSEEK_MODEL'] ?? 'glm-5.2',
  timeoutMs: Number(process.env['LLM_TIMEOUT_MS'] ?? 1600000), // 单次请求超时，默认 10 分钟
  maxTokens: Number(process.env['LLM_MAX_TOKENS'] ?? 80000),     // 限制输出，防推理模型超时
  // 如果网关支持关推理，取消下面注释并填它要求的字段（不同网关字段名不同）
  // extraBody: { thinking: { type: 'disabled' } },
  dbPath: './verify/memory-verify.db',
}
