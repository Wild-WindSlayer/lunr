/**
 * 验证 fullContent（摘要 + 原文分离）：
 *  1. encode 保存原文
 *  2. recall 默认不带原文，includeFull=true 带出
 *  3. getFullContent 按 id 读取
 *  4. 重构合并时新旧原文拼接成时间线
 */
import { existsSync, unlinkSync } from 'node:fs'
import { BrainMemory } from '../src/index.js'

const DB_PATH = './test-full-content.db'

// mock LLM
const originalFetch = globalThis.fetch
globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const body = JSON.parse((init?.body as string) ?? '{}') as {
    messages?: Array<{ role: string; content: string }>
  }
  const system = body.messages?.find(m => m.role === 'system')?.content ?? ''
  const allText = body.messages?.map(m => m.content).join(' ') ?? ''

  let result: unknown
  if (system.includes('hippocampal encoder')) {
    result = {
      worthRemembering: true,
      sceneSummary: '用户提到牙隐裂',
      entities: ['牙隐裂'],
      cueTags: ['牙科'],
      baseWeight: 0.7,
      emotionBias: 0.2,
    }
  } else if (system.includes('memory reconstruction module')) {
    result = {
      shouldRevise: true,
      targetId: allText.match(/\[([0-9a-f-]{36})\]/)?.[1] ?? null,
      mergedSummary: '用户牙隐裂，后来补充了复查时间',
      addedDetails: ['复查时间'],
      reason: 'same event',
    }
  } else if (system.includes('extract retrieval cues')) {
    result = { cues: ['牙科'], entities: ['牙隐裂'] }
  } else if (system.includes('graph integration module')) {
    result = { links: [{ from: '用户', to: '牙隐裂', relation: 'has_condition', weight: 0.8 }], reasoning: 'x' }
  } else if (system.includes('memory retrieval ranker')) {
    result = { ranking: body.messages?.filter(m => m.role === 'user').map((_, i) => String(i)).reverse() ?? [] }
  } else {
    result = {}
  }
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })
}

function assert(cond: boolean, label: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${label}`)
  console.log(`  ✓ ${label}`)
}

async function main(): Promise<void> {
  if (existsSync(DB_PATH)) unlinkSync(DB_PATH)
  const memory = new BrainMemory({ dbPath: DB_PATH, llm: { apiKey: 'mock', model: 'mock' } })

  const messages1 = [
    { role: 'user' as const, text: '我左下牙隐裂了，想下周去复查。' },
    { role: 'assistant' as const, text: '好的，记得带片子。' },
  ]
  const ep1 = await memory.encode({ sessionId: 's1', messages: messages1 })
  assert(ep1 !== undefined, 'encode 成功')
  assert(ep1!.fullContent !== undefined, 'Episode 保存了 fullContent')

  const stored1 = memory.getEpisode(ep1!.id)
  assert(stored1?.fullContent === JSON.stringify(messages1), '原文完整保存')

  const full1 = memory.getFullContent(ep1!.id)
  assert(full1?.length === 2 && full1[0]!.text === messages1[0]!.text, 'getFullContent 返回结构化原文')

  // 召回默认不带原文
  const r1 = await memory.recall({ text: '牙隐裂', sessionId: 's1' })
  assert(r1.length > 0 && r1.every(r => r.fullContent === undefined), 'recall 默认不带原文')

  // includeFull=true 带出原文
  const r2 = await memory.recall({ text: '牙隐裂', sessionId: 's1', includeFull: true })
  assert(r2.some(r => r.fullContent !== undefined), 'includeFull=true 带出原文')

  // 重构合并：原文拼接
  const messages2 = [
    { role: 'user' as const, text: '复查改到下周三了。' },
    { role: 'assistant' as const, text: '好的。' },
  ]
  const ep2 = await memory.encode({ sessionId: 's1', messages: messages2 })
  assert(ep2 !== undefined && ep2!.version === 2, '重构合并生成 v2')
  const full2 = memory.getFullContent(ep2!.id)
  assert(full2?.length === 4, `重构后原文拼接成 4 条消息（实际 ${full2?.length}）`)

  memory.close()
  globalThis.fetch = originalFetch
  if (existsSync(DB_PATH)) unlinkSync(DB_PATH)
  console.log('\nOK: fullContent pipeline passed.')
}

main().catch(err => {
  globalThis.fetch = originalFetch
  console.error('FAILED:', err)
  process.exit(1)
})
