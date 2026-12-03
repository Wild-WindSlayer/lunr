/**
 * 本地冒烟测试：用 mock LLM 验证完整闭环
 * encode → revision(重构合并) → recall → consolidate(含冲突) → resolveConflict → decay → history
 * 不依赖真实 API key。
 */
import { BrainMemory } from '../src/index.js'
import type { BrainMemoryConfig } from '../src/types.js'

const DB_PATH = './test-memory.db'

let revisionShouldRevise = true
let consolidateObject = '左下牙隐裂'

const originalFetch = globalThis.fetch
globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const body = JSON.parse((init?.body as string) ?? '{}') as {
    messages?: Array<{ role: string; content: string }>
  }
  const system = body.messages?.find(m => m.role === 'system')?.content ?? ''
  // 所有非 system 消息拼起来做关键词判断（mock 只需要关键词，真实 LLM 看到的是结构化数组）
  const user = body.messages?.filter(m => m.role !== 'system').map(m => m.content).join(' ') ?? ''

  let result: unknown
  if (system.includes('hippocampal encoder')) {
    if (user.includes('牙')) {
      result = {
        worthRemembering: true,
        sceneSummary: user.includes('右下')
          ? '用户右下牙隐裂，需要挂省口腔牙体牙髓科。'
          : '用户左下牙隐裂，打算挂省口腔牙体牙髓科，位置在西塱。',
        entities: ['省口腔', '牙隐裂', '牙体牙髓科'],
        cueTags: ['口腔就医', '挂号', '牙隐裂'],
        baseWeight: 0.8,
        emotionBias: 0.4,
      }
    } else if (user.includes('天河') || user.includes('体育西')) {
      result = {
        worthRemembering: true,
        sceneSummary: '用户住在天河，靠近体育西地铁站。',
        entities: ['天河', '体育西'],
        cueTags: ['住址', '通勤'],
        baseWeight: 0.5,
        emotionBias: 0,
      }
    } else {
      result = { worthRemembering: false, sceneSummary: '', entities: [], cueTags: [], baseWeight: 0, emotionBias: 0 }
    }
  } else if (system.includes('extract retrieval cues')) {
    if (user.includes('牙') || user.includes('挂号')) {
      result = { cues: ['挂号', '口腔就医', '牙隐裂'], entities: ['牙体牙髓科', '省口腔'] }
    } else {
      result = { cues: ['住址', '天河'], entities: ['天河'] }
    }
  } else if (system.includes('memory reconstruction module')) {
    // revision：从 user prompt 的 candidate 列表里抓第一个 id 作为 targetId
    const targetId = user.match(/\[([0-9a-f-]{36})\]/)?.[1] ?? null
    result = {
      shouldRevise: revisionShouldRevise && targetId !== null,
      targetId: revisionShouldRevise ? targetId : null,
      mergedSummary: '用户牙隐裂，位置确认为右下（修正了之前说的左下），需挂省口腔牙体牙髓科。',
      addedDetails: ['位置从左下修正为右下'],
      reason: 'same event, corrected detail',
    }
  } else if (system.includes('neocortical GLOBAL integration')) {
    // 全局整合：mock 返回一个跨场景事实（sourceEpisodes 需 ≥2）
    const ids = [...user.matchAll(/\[([0-9a-f-]{36})\]/g)].map(m => m[1]!)
    result = {
      facts: [{
        subject: '用户',
        predicate: 'lives_in',
        object: '天河',
        confidence: 0.7,
        sourceEpisodes: ids.slice(0, 2),
      }],
    }
  } else if (system.includes('neocortical consolidation')) {
    result = {
      facts: [{
        subject: '用户',
        predicate: 'has_condition',
        object: consolidateObject,
        confidence: 0.9,
        sourceEpisodes: [],
      }],
    }
  } else {
    result = {}
  }

  return new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify(result) } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function assert(condition: boolean, label: string): void {
  if (!condition) throw new Error(`ASSERT FAILED: ${label}`)
  console.log(`  ✓ ${label}`)
}

async function main(): Promise<void> {
  const { unlinkSync, existsSync } = await import('node:fs')
  if (existsSync(DB_PATH)) unlinkSync(DB_PATH)

  const config: BrainMemoryConfig = {
    dbPath: DB_PATH,
    llm: { apiKey: 'mock-key', model: 'mock-model' },
  }
  const memory = new BrainMemory(config)

  console.log('\n=== 1. encode（首条情景）===')
  const ep1 = await memory.encode({
    sessionId: 's1',
    messages: [
      { role: 'user', text: '我左下牙隐裂了，想挂省口腔的号，在西塱那边。' },
      { role: 'assistant', text: '好的，我帮你查牙体牙髓科的放号时间。' },
    ],
  })
  assert(ep1 !== undefined, '首条编码成功')
  assert(ep1!.version === 1 && ep1!.supersedes === null, '首条版本 v1，无 supersedes')
  console.log('  episode:', ep1!.id, ep1!.sceneSummary)

  console.log('\n=== 2. encode（修正 → 记忆重构合并）===')
  revisionShouldRevise = true
  const ep2 = await memory.encode({
    sessionId: 's1',
    messages: [
      { role: 'user', text: '不对，是右下牙隐裂，不是左下。' },
      { role: 'assistant', text: '明白，已更正为右下牙。' },
    ],
  })
  assert(ep2 !== undefined, '修正编码成功')
  assert(ep2!.version === 2, '重构合并生成 v2')
  assert(ep2!.supersedes === ep1!.id, 'v2 supersedes 指向 v1')
  assert(ep2!.sceneSummary.includes('右下'), '合并摘要包含修正后细节')
  console.log('  episode:', ep2!.id, ep2!.sceneSummary)

  console.log('\n=== 3. history（审计链）===')
  const hist2 = await memory.history(ep2!.id)
  assert(hist2.some(h => h.action === 'revised'), 'v2 审计含 revised')
  console.log('  actions:', hist2.map(h => h.action).join(', '))

  console.log('\n=== 4. recall（线索唤起）===')
  const recalled = await memory.recall({ text: '挂号', sessionId: 's1' })
  assert(recalled.length > 0, '召回命中记忆')
  for (const r of recalled) console.log(`  [${r.reason}] ${r.relevance} :: ${r.episode?.sceneSummary ?? ''}`)

  console.log('\n=== 5. consolidate（首次 → 写入语义事实）===')
  consolidateObject = '左下牙隐裂'
  const c1 = await memory.consolidate()
  assert(c1.migrated > 0, '阶段1局部巩固迁移情景记忆')
  assert(c1.conflicts === 0, '首次巩固无冲突')
  assert(c1.globalFacts === 1, '阶段2全局整合提炼跨场景事实')
  console.log('  result:', c1)

  console.log('\n=== 6. encode（新话题 → 不合并）===')
  revisionShouldRevise = false
  const ep3 = await memory.encode({
    sessionId: 's1',
    messages: [{ role: 'user', text: '我住在天河，靠近体育西。' }],
  })
  assert(ep3 !== undefined && ep3!.version === 1 && ep3!.supersedes === null, '新话题新建 v1 条目')
  console.log('  episode:', ep3!.id)

  console.log('\n=== 7. consolidate（冲突检测）===')
  consolidateObject = '右下牙隐裂'
  const c2 = await memory.consolidate()
  assert(c2.conflicts === 1, '检测到 1 条事实冲突')
  console.log('  result:', c2)

  const pending = await memory.conflicts('pending')
  assert(pending.length === 1, '冲突记录状态为 pending')
  console.log('  conflict:', pending[0]!.existingObject, '→', pending[0]!.proposedObject)

  console.log('\n=== 8. resolveConflict（决议：采用新事实）===')
  const resolved = await memory.resolveConflict(pending[0]!.id, 'take-proposed')
  assert(resolved?.status === 'resolved', '冲突状态变为 resolved')
  assert(resolved?.resolution === 'take-proposed', '决议记录正确')
  const stillPending = await memory.conflicts('pending')
  assert(stillPending.length === 0, '无剩余 pending 冲突')

  console.log('\n=== 9. decay（衰减）===')
  const decayed = await memory.decay()
  console.log('  archived:', decayed.archived)

  memory.close()
  globalThis.fetch = originalFetch
  if (existsSync(DB_PATH)) unlinkSync(DB_PATH)
  console.log('\nOK: full pipeline passed (v1+v2+v3+v4-revision).')
}

main().catch(err => {
  globalThis.fetch = originalFetch
  console.error('FAILED:', err)
  process.exit(1)
})
