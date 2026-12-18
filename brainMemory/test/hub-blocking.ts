import { BrainMemory } from '../src/index.js'
import { unlinkSync, existsSync, mkdirSync } from 'node:fs'

const DB = './data/test-hub.db'
if (!existsSync('./data')) mkdirSync('./data', { recursive: true })
if (existsSync(DB)) unlinkSync(DB)

// 构造一个"用户"枢纽场景：用户节点连着 Java 和 奔驰两条独立分支
const mockLLM = {
  async chatJSON(messages: Array<{ role: string; content: string }>): Promise<unknown> {
    const system = messages[0]?.content ?? ''
    const text = messages.filter(m => m.role === 'user').map(m => m.content).join(' ')
    if (system.includes('hippocampal encoder')) {
      const isJava = text.includes('Java') || text.includes('JDK')
      const isCar = text.includes('奔驰') || text.includes('车')
      if (isJava) return { worthRemembering: true, sceneSummary: '用户是Java后端开发者，关注JDK升级', entities: ['用户', 'Java后端开发者', 'Java'], cueTags: ['Java', '后端'], baseWeight: 0.8, emotionBias: 0 }
      if (isCar) return { worthRemembering: true, sceneSummary: '用户不喜欢奔驰EQS，觉得又丑又贵', entities: ['用户', '奔驰EQS', '购车意向'], cueTags: ['汽车', '奔驰'], baseWeight: 0.8, emotionBias: 0 }
      return { worthRemembering: false, sceneSummary: '', entities: [], cueTags: [], baseWeight: 0, emotionBias: 0 }
    }
    if (system.includes('extract retrieval cues')) {
      const all = messages.map(m => m.content).join(' ')
      if (all.includes('Java') || all.includes('JDK')) return { cues: ['Java', '后端', 'JDK'], entities: ['Java'] }
      if (all.includes('奔驰') || all.includes('车')) return { cues: ['汽车', '奔驰'], entities: ['奔驰EQS'] }
      return { cues: [], entities: [] }
    }
    if (system.includes('graph integration')) {
      const all = messages.map(m => m.content).join(' ')
      // 优先按 episode summary 判断（relatedNodes 可能带入了其他话题的节点）
      const episodePart = all.split('New episode to insert:')[1] ?? all
      if (episodePart.includes('奔驰') || episodePart.includes('车')) return {
        links: [
          { from: '用户', to: '奔驰EQS', relation: 'dislikes', weight: 0.7 },
          { from: '用户', to: '购车意向', relation: 'has_need', weight: 0.6 },
        ], reasoning: 'car',
      }
      if (episodePart.includes('Java') || episodePart.includes('JDK')) return {
        links: [
          { from: '用户', to: 'Java后端开发者', relation: 'likely_role', weight: 0.8 },
          { from: '用户', to: 'Java', relation: 'interested_in', weight: 0.7 },
        ], reasoning: 'java',
      }
      return { links: [], reasoning: '' }
    }
    return null  // rerank 等降级
  },
}

const memory = new BrainMemory({
  dbPath: DB,
  llm: { apiKey: 'test', baseURL: 'http://localhost', model: 'test' },
})
;(memory as any).llm = mockLLM

try {
  const ep1 = await memory.encode({ sessionId: 's1', messages: [{ role: 'user', text: '我是Java后端，JDK升级怎么选' }] })
  const ep2 = await memory.encode({ sessionId: 's1', messages: [{ role: 'user', text: '奔驰EQS又丑又贵，不喜欢' }] })
  console.log('ep1:', ep1?.sceneSummary)
  console.log('ep2:', ep2?.sceneSummary)
  await memory.consolidate('s1')

  const graph = memory.graph('s1')
  console.log('图节点:', graph.nodes.map(n => n.id).join(', '))
  console.log('边:', graph.edges.map(e => `${e.from}-[${e.relation}]->${e.to}`).join(', '))

  // 问 Java，看会不会把奔驰带出来
  const results = await memory.recall({ text: 'JDK 21 的虚拟线程怎么样', sessionId: 's1', maxResults: 20 })
  const contents = results.map(r => r.episode?.sceneSummary ?? `${r.fact?.subject} ${r.fact?.predicate} ${r.fact?.object}`)
  console.log('召回:', JSON.stringify(contents, null, 2))

  const leaked = contents.some(c => c.includes('奔驰') || c.includes('EQS'))
  console.log(leaked ? 'FAIL: 问Java带出了奔驰记忆' : 'PASS: 枢纽节点阻断，问Java不带奔驰')
} finally {
  memory.close()
  if (existsSync(DB)) unlinkSync(DB)
}
