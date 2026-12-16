import { BrainMemory } from '../src/index.js'
import { unlinkSync, existsSync, mkdirSync } from 'node:fs'

const DB = './data/test-isolation.db'
if (!existsSync('./data')) mkdirSync('./data', { recursive: true })
if (existsSync(DB)) unlinkSync(DB)

const mockLLM = {
  async chatJSON(messages: Array<{ role: string; content: string }>): Promise<unknown> {
    const system = messages[0]?.content ?? ''
    // 只看 user 角色的内容，避免 system prompt 里的示例词干扰判断
    const text = messages.filter(m => m.role === 'user').map(m => m.content).join(' ')
    if (system.includes('hippocampal encoder')) {
      const isVue = text.includes('Vue')
      return {
        worthRemembering: true,
        sceneSummary: isVue ? '用户讨论Vue框架' : '用户讨论牙齿问题',
        entities: isVue ? ['Vue', '前端'] : ['牙隐裂', '省口腔'],
        cueTags: isVue ? ['前端框架', 'Vue'] : ['口腔就医', '挂号'],
        baseWeight: 0.8, emotionBias: 0.3,
      }
    }
    if (system.includes('extract retrieval cues')) {
      return { cues: ['前端框架', '口腔就医'], entities: ['Vue', '牙隐裂'] }
    }
    if (system.includes('graph integration')) {
      return {
        links: text.includes('Vue')
          ? [{ from: '用户', to: 'Vue', relation: '讨论', weight: 0.8 }]
          : [{ from: '用户', to: '牙隐裂', relation: '关注', weight: 0.7 }],
        reasoning: 'test',
      }
    }
    return null  // rerank 等返回 null 走降级
  },
}

const memory = new BrainMemory({
  dbPath: DB,
  llm: { apiKey: 'test', baseURL: 'http://localhost', model: 'test' },
})
;(memory as any).llm = mockLLM

try {
  const ep1 = await memory.encode({
    sessionId: 'alice',
    messages: [{ role: 'user', text: 'Vue 3 怎么样' }],
  })
  const ep2 = await memory.encode({
    sessionId: 'bob',
    messages: [{ role: 'user', text: '我牙隐裂了' }],
  })
  console.log('编码:', ep1?.sceneSummary, '/', ep2?.sceneSummary)

  await memory.consolidate('alice')
  await memory.consolidate('bob')

  const gAlice = memory.graph('alice')
  const gBob = memory.graph('bob')
  console.log('alice 图:', JSON.stringify(gAlice))
  console.log('bob 图:', JSON.stringify(gBob))

  // 边必须完全属于各自会话（"用户"枢纽节点两边都有是正常的，不算泄漏）
  const aliceEdges = gAlice.edges.filter(e => e.sessionId !== 'alice')
  const bobEdges = gBob.edges.filter(e => e.sessionId !== 'bob')
  console.log(aliceEdges.length === 0 && bobEdges.length === 0
    ? 'PASS: 会话图边完全隔离'
    : `FAIL: 边泄漏 alice=${aliceEdges.length} bob=${bobEdges.length}`)

  const gAll = memory.graph()
  console.log('全局图:', gAll.nodes.length, '节点', gAll.edges.length, '边')
  console.log(gAll.edges.length >= 2 ? 'PASS: 全局图包含两会话的边' : 'FAIL: 全局图边不足')
} finally {
  memory.close()
  if (existsSync(DB)) unlinkSync(DB)
}
