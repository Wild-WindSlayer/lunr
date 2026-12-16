import { BrainMemory } from '../src/index.js'
import { existsSync, copyFileSync, unlinkSync } from 'node:fs'

const SRC = '../chatbot/data/memory.db'
const DST = './data/migrate-test.db'
if (!existsSync(SRC)) { console.log('SKIP: 真实库不存在'); process.exit(0) }
if (existsSync(DST)) unlinkSync(DST)
copyFileSync(SRC, DST)

const m = new BrainMemory({
  dbPath: DST,
  llm: { apiKey: 'x', baseURL: 'http://x', model: 'x' },
})
try {
  const g = m.graph()
  console.log('迁移后全局图:', g.nodes.length, '节点', g.edges.length, '边')
  console.log('default 会话图:', m.graph('default').edges.length, '边')
  console.log('迁移成功（无异常）')
} finally {
  m.close()
  unlinkSync(DST)
}
