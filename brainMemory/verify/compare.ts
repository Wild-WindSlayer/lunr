/**
 * 对比验证：带记忆 vs 不带记忆，看引擎是否真的让回答更好。
 *
 * 场景（全是可验证的私有事实，LLM 预训练里没有）：
 *   喂 3 轮对话 → 提问"我下周复查找谁、去哪个医院？"
 *   A 组：不带记忆，直接问 LLM
 *   B 组：用引擎 recall() 召回相关记忆，注入上下文后再问
 *
 * 运行：npx tsx verify/compare.ts
 */

import { existsSync, unlinkSync } from 'node:fs'
import { BrainMemory } from '../src/index.js'
import { config } from './config.js'

// ---- 裸 LLM 调用（对比用，不经过引擎） ----
async function askLLM(question: string, memoryContext?: string): Promise<string> {
  const system = memoryContext
    ? 'You are a helpful assistant. Use the following memory about the user to answer accurately. If the memory does not contain the answer, say you do not know.\n\nMemory:\n' + memoryContext
    : 'You are a helpful assistant. Answer the question. If you do not have information about the user, say you do not know.'

  const response = await fetch(`${config.baseURL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: question },
      ],
      temperature: 0.3,
      stream: false,
      max_tokens: config.maxTokens,
      ...((config as Record<string, unknown>)['extraBody'] as Record<string, unknown> | undefined ?? {}),
    }),
    signal: AbortSignal.timeout(config.timeoutMs),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`LLM failed: ${response.status} ${text.slice(0, 300)}`)
  }
  const data = await response.json() as {
    choices?: Array<{ message?: { content?: string } }>
  }
  return data.choices?.[0]?.message?.content ?? '(empty)'
}

// ---- 把召回结果转成可注入的文本 ----
function formatMemory(recalled: Awaited<ReturnType<BrainMemory['recall']>>): string {
  if (recalled.length === 0) return '(no relevant memory)'
  return recalled.map((r, i) => {
    const content = r.episode?.sceneSummary ??
      (r.fact ? `${r.fact.subject} ${r.fact.predicate} ${r.fact.object}` : '')
    return `${i + 1}. [${r.reason}, relevance=${r.relevance}] ${content}`
  }).join('\n')
}

async function main(): Promise<void> {
  if (!config.apiKey) {
    console.error('请先填写 verify/config.ts 的 apiKey，或设置环境变量 DEEPSEEK_API_KEY')
    process.exit(1)
  }

  if (existsSync(config.dbPath)) unlinkSync(config.dbPath)
  const memory = new BrainMemory({
    dbPath: config.dbPath,
    llm: {
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      model: config.model,
      timeoutMs: config.timeoutMs,
      maxTokens: config.maxTokens,
      extraBody: (config as Record<string, unknown>)['extraBody'] as Record<string, unknown> | undefined,
    },
  })

  console.log('\n' + '='.repeat(60))
  console.log('步骤 1：喂入 3 轮对话（2 轮私有记忆 + 1 轮闲聊）')
  console.log('='.repeat(60))

  const turns = [
    {
      label: '私有记忆',
      sessionId: 'verify-session',
      messages: [
        { role: 'user' as const, text: '我左下牙隐裂了，在省口腔看的，医生叫张明，他让我下周三去复查。' },
        { role: 'assistant' as const, text: '记下了，省口腔的张明医生，下周三复查。' },
      ],
    },
    {
      label: '私有记忆',
      sessionId: 'verify-session',
      messages: [
        { role: 'user' as const, text: '我住在天河，离体育西地铁站很近，那边去省口腔方便吗？' },
        { role: 'assistant' as const, text: '从体育西过去有地铁转乘，挺方便的。' },
      ],
    },
    {
      label: '闲聊（应被过滤）',
      sessionId: 'verify-session',
      messages: [
        { role: 'user' as const, text: '今天天气真好，哈哈。' },
        { role: 'assistant' as const, text: '是啊，适合出去走走！' },
      ],
    },
  ]

  const encodedEpisodes: Awaited<ReturnType<BrainMemory['encode']>>[] = []
  for (const [i, turn] of turns.entries()) {
    process.stdout.write(`  编码第 ${i + 1} 轮 [${turn.label}]... `)
    const ep = await memory.encode(turn)
    encodedEpisodes.push(ep)
    if (!ep) {
      console.log('✗ 判定不值得记，已过滤（闲聊不进记忆库）')
      if (turn.label.includes('闲聊')) {
        console.log('    ✓ 闲聊过滤验证通过')
      } else {
        console.log('    ⚠ 警告：私有记忆被误过滤！')
      }
      continue
    }
    if (turn.label.includes('闲聊')) {
      console.log('    ⚠ 警告：闲聊未被过滤，进了记忆库！')
    }
    console.log('✓ 完整 Episode：')
    console.log(JSON.stringify(ep, null, 2).split('\n').map(l => '    ' + l).join('\n'))
  }

  console.log('\n' + '='.repeat(60))
  console.log('步骤 2：巩固（把记忆插入概念图）')
  console.log('='.repeat(60))
  const c = await memory.consolidate()
  console.log(`  结果：迁移 ${c.migrated} 条，写入 ${c.links} 条边，冲突 ${c.conflicts} 条`)

  // 打印巩固后的图状态（通过 recall 间接可见的 facts + 数据库统计）
  console.log('\n  --- 巩固后的记忆状态 ---')
  for (const stored of encodedEpisodes) {
    if (!stored) continue
    const fresh = memory.getEpisode(stored.id)
    const history = await memory.history(stored.id)
    console.log(`  Episode ${stored.id.slice(0, 8)}: status=${fresh?.status}, globalConsolidated=${fresh?.globalConsolidated}, replayCount=${fresh?.replayCount}`)
    console.log(`    审计链: ${history.map(h => h.action).join(' → ')}`)
  }

  const question = '我下周复查找哪个医生、去哪个医院？'

  console.log('\n' + '='.repeat(60))
  console.log('步骤 3：召回相关记忆')
  console.log('='.repeat(60))
  const recalled = await memory.recall({ text: question, sessionId: 'verify-session', maxTokens: 500 })
  console.log(`  召回 ${recalled.length} 条（原始结构）：`)
  console.log(JSON.stringify(recalled, null, 2).split('\n').map(l => '    ' + l).join('\n'))

  const memoryText = formatMemory(recalled)
  console.log('\n  --- 注入 LLM 的记忆文本 ---')
  console.log(memoryText.split('\n').map(l => '    ' + l).join('\n'))

  console.log('\n' + '='.repeat(60))
  console.log('步骤 4：同一问题，两次回答对比')
  console.log('='.repeat(60))
  console.log(`\n问题：${question}\n`)

  const quick = process.argv.includes('--quick')
  if (!quick) {
    console.log('--- A 组：不带记忆 ---')
    console.log('  System prompt: You are a helpful assistant. Answer the question. If you do not have information about the user, say you do not know.')
    const answerA = await askLLM(question)
    console.log(`  回答: ${answerA}`)
  } else {
    console.log('--- A 组：跳过（--quick 模式，上次已验证答不上来）---')
  }

  console.log('\n--- B 组：带引擎召回的记忆 ---')
  console.log('  System prompt (含记忆):')
  const bSystem = 'You are a helpful assistant. Use the following memory about the user to answer accurately. If the memory does not contain the answer, say you do not know.\n\nMemory:\n' + memoryText
  console.log(bSystem.split('\n').map(l => '    ' + l).join('\n'))
  const answerB = await askLLM(question, memoryText)
  console.log(`  回答: ${answerB}`)

  console.log('\n' + '='.repeat(60))
  console.log('对比完成')
  console.log('='.repeat(60))
  console.log('\n判断标准：')
  console.log('  A 组若答不上来（不知道医生/医院），B 组若答出"张明 / 省口腔" → 引擎有效')
  console.log('  两组都对 → 说明这个问题 LLM 靠常识也能答，换一个更私有的场景再试\n')

  memory.close()
  if (existsSync(config.dbPath)) unlinkSync(config.dbPath)
}

main().catch(err => {
  console.error('验证失败:', err)
  process.exit(1)
})
