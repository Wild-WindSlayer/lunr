/** CLI 入口。Web 入口见 web.ts。 */

import { createInterface } from 'node:readline'
import { ChatEngine } from './chat-engine.js'
import { config } from './config.js'

async function main(): Promise<void> {
  if (!config.apiKey) {
    console.error('请先在 chatbot/.env 填 DEEPSEEK_API_KEY（可复制 .env.example）')
    process.exit(1)
  }

  const sessionId = process.argv[2] ?? 'default'
  console.log('='.repeat(60))
  console.log('lunr-chatbot CLI — 日常闲聊 + 类脑记忆')
  console.log(`  Web 界面: npm run web（推荐）`)
  console.log(`  会话: ${sessionId}，模型: ${config.model}，记忆: ${config.memoryEnabled ? '开启' : '关闭'}`)
  console.log('  输入 exit 退出，/consolidate 手动巩固')
  console.log('='.repeat(60))

  const engine = new ChatEngine()
  engine.startSession(sessionId)
  const rl = createInterface({ input: process.stdin, output: process.stdout })

  try {
    while (true) {
      const line = await new Promise<string>(resolve => rl.question('你: ', resolve))
      const trimmed = line.trim()
      if (trimmed === 'exit' || trimmed === 'quit') break
      if (!trimmed) continue
      if (trimmed === '/consolidate') {
        console.log('[手动巩固] 执行中...')
        await engine.consolidate()
        continue
      }
      process.stdout.write('bot: ')
      const result = await engine.chat(sessionId, trimmed)
      console.log(result.reply)
      if (result.recalled.length > 0) {
        console.log(`  [召回 ${result.recalled.length} 条记忆]`)
      }
    }
  } finally {
    rl.close()
    engine.close()
  }
}

main().catch(err => {
  console.error('启动失败:', err)
  process.exit(1)
})
