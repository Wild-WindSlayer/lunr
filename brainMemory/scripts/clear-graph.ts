/**
 * 清理记忆引擎数据（图 + 可选情景记忆）。
 *
 * 默认：清 edges / facts / conflicts，重置 episode 状态让其重新巩固。
 * --episodes：连同 episodes 一起删（旧 Prompt 写入的流水账摘要需要这个）。
 *
 * 保留：audit（审计链）、sessions.jsonl（会话日志）。
 * 自动备份原库为 <db>.bak-<时间戳>。
 *
 * 用法：
 *   npx tsx scripts/clear-graph.ts <dbPath> [--episodes]
 *   npx tsx scripts/clear-graph.ts ../chatbot/data/memory.db --episodes
 */

import { copyFileSync, existsSync } from 'node:fs'
import { MemoryDB } from '../src/db.js'

const args = process.argv.slice(2)
const withEpisodes = args.includes('--episodes')
const dbPath = args.find(a => !a.startsWith('--')) ?? '../chatbot/data/memory.db'

if (!existsSync(dbPath)) {
  console.error(`数据库不存在: ${dbPath}`)
  process.exit(1)
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const backup = `${dbPath}.bak-${stamp}`
copyFileSync(dbPath, backup)
console.log(`已备份: ${backup}`)

const db = new MemoryDB(dbPath)
try {
  const count = (table: string): number =>
    (db.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n

  const before = {
    episodes: count('episodes'),
    edges: count('edges'),
    facts: count('facts'),
    conflicts: count('conflicts'),
  }
  console.log('清理前:', JSON.stringify(before))

  // 图数据必清
  db.db.exec('DELETE FROM edges; DELETE FROM facts; DELETE FROM conflicts;')

  if (withEpisodes) {
    // 连情景记忆一起删。FTS 触发器会自动同步删 episodes_fts 条目。
    const deleted = db.db.prepare('DELETE FROM episodes').run()
    console.log(`删除 episode: ${deleted.changes} 条（含旧 Prompt 的流水账摘要）`)
  } else {
    // 只重置状态，让 episode 下次能被重新巩固
    const reset = db.db.prepare(`
      UPDATE episodes
      SET status = 'active', consolidated = 0, global_consolidated = 0
      WHERE status = 'consolidated'
    `).run()
    console.log(`重置 episode: ${reset.changes} 条（原文保留，待重新巩固）`)
  }

  const after = {
    episodes: count('episodes'),
    edges: count('edges'),
    facts: count('facts'),
    conflicts: count('conflicts'),
  }
  console.log('清理后:', JSON.stringify(after))
  console.log(withEpisodes
    ? '完成。旧记忆已全清，重新聊几句再巩固即可。'
    : '完成。下次巩固会用新逻辑重建图。')
} finally {
  db.close()
}
