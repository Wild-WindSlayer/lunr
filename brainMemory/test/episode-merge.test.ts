/**
 * 验证语义重叠的情景记忆会在巩固时合并为一条，且不会重复合并。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, unlinkSync } from 'node:fs'
import { BrainMemory } from '../src/index.js'
import type { Episode } from '../src/types.js'

const DB_PATH = './test-episode-merge.db'
const originalFetch = globalThis.fetch
let mergeCalls = 0

globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const body = JSON.parse((init?.body as string) ?? '{}') as {
    messages?: Array<{ role: string; content: string }>
  }
  const system = body.messages?.find(m => m.role === 'system')?.content ?? ''
  const text = body.messages?.map(m => m.content).join(' ') ?? ''

  let result: unknown
  if (system.includes('semantic consolidation module')) {
    mergeCalls += 1
    const ids = text.match(/\[[0-9a-f-]{36}\]/g)?.map(s => s.slice(1, -1)) ?? []
    result = {
      merge: true,
      targetId: ids.at(-1) ?? null,
      mergedSummary: '用户是Java后端/全栈开发者，可能关注AI与RAG方向。',
      entities: ['用户', 'Java', '后端', '全栈', 'AI', 'RAG'],
      cueTags: ['后端开发', 'Java', 'AI方向', 'RAG'],
      reason: 'same user profile',
    }
  } else if (system.includes('graph integration module')) {
    result = { links: [], reasoning: 'test' }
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

function episode(summary: string, entities: string[], cueTags: string[], createdAt: number): Episode {
  return {
    id: randomUUID(), sessionId: 's1', createdAt,
    sceneSummary: summary, entities, cueTags,
    baseWeight: 0.8, emotionBias: 0.2, replayCount: 0, lastActivate: createdAt,
    status: 'consolidated', consolidated: true, globalConsolidated: true,
    fullContent: JSON.stringify([{ role: 'user', text: summary }]),
    version: 1, supersedes: null, worthRemembering: true,
  }
}

async function main(): Promise<void> {
  if (existsSync(DB_PATH)) unlinkSync(DB_PATH)
  const memory = new BrainMemory({ dbPath: DB_PATH, llm: { apiKey: 'mock', model: 'mock' } })
  const db = (memory as unknown as { db: { insertEpisode(e: Episode): void } }).db

  const t = Date.now()
  db.insertEpisode(episode('用户是Java后端开发者', ['用户', 'Java', '后端'], ['后端开发', 'Java'], t - 3000))
  db.insertEpisode(episode('用户可能是后端/AI方向', ['用户', '后端', 'AI'], ['后端开发', 'AI方向'], t - 2000))
  db.insertEpisode(episode('用户是后端/全栈开发者，正在搭建RAG', ['用户', '后端', '全栈', 'RAG'], ['后端开发', '全栈', 'RAG'], t - 1000))

  const first = await memory.consolidate('s1')
  assert(first.merged === 1, `合并 1 组相似记忆（实际 ${first.merged}）`)

  const graph = memory.graph('s1')
  assert(graph.episodes.length === 1, `图谱只剩 1 条情景记忆（实际 ${graph.episodes.length}）`)
  assert(graph.episodes[0]?.summary.includes('RAG'), '合并摘要保留具体细节')

  const second = await memory.consolidate('s1')
  assert(second.merged === 0, '再次巩固不会重复合并')
  assert(mergeCalls === 1, `语义合并判定只调用一次 LLM（实际 ${mergeCalls}）`)

  memory.close()
  if (existsSync(DB_PATH)) unlinkSync(DB_PATH)
  console.log('\nOK: episode semantic merge passed.')
}

main().catch(err => {
  globalThis.fetch = originalFetch
  console.error('FAILED:', err)
  process.exit(1)
})
