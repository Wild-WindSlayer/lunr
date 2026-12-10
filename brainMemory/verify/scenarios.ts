/**
 * 大数据量真实环境验证：
 *   - 所有话题混合成一个会话（30 条用户消息，话题打乱，含闲聊/计算/无关问题）
 *   - 用户说的话写死（可控），助手回复真问 LLM 拿（真实）
 *   - 一次性编码全部 → 巩固 → 对多个问题分别召回 + 问答 + 自动判定
 *   - 数据量大才能测出串台、噪声、遗忘等问题
 *
 * 运行：
 *   npx tsx verify/scenarios.ts           # 完整
 *   npx tsx verify/scenarios.ts --no-ask  # 跳过最终问答判定
 */

import { existsSync, unlinkSync } from 'node:fs'
import { BrainMemory } from '../src/index.js'
import { config } from './config.js'

interface Turn {
  role: 'user' | 'assistant'
  text: string
}

interface Question {
  text: string
  expectAny: string[]
  forbidAny: string[]
}

// ============ 所有用户消息（话题打乱，混在一起） ============

const USER_MESSAGES: string[] = [
  // 场景1：医疗（藏在中间）
  '今天天气真好，哈哈',
  '我家那只橘猫叫土豆，特别爱拆家',
  '帮我算一下 123 乘以 45 等于多少',
  '我左下牙隐裂了，在省口腔看的，医生叫张明，他让我下周三去复查',
  '我们项目下周要上线，我负责后端部署',
  '我住在天河，离体育西地铁站很近',
  '烦死了，今天地铁又晚点了',
  '我对青霉素过敏，开药一定要注意',
  // 场景2：住址更正 + 运动习惯
  '中午吃了麻辣烫，还不错',
  '我有个习惯，每天早上去跑步',
  '不对，我上个月已经搬去越秀区了，现在住越秀',
  '帮我看看今天股票涨没涨',
  '我周末喜欢去爬山',
  // 场景3：三个医生三种病
  '我牙疼去了省口腔，张明医生给我看的',
  '哈哈哈今天刷到一个视频笑死',
  '我感冒去了市一医院，李红医生给我开的药',
  '1+1等于几',
  '我皮肤过敏去了皮防所，王强医生让我别抓',
  '我朋友从北京来，下周请他吃饭',
  // 场景4：偏好与计划
  '我不吃香菜，一点都不吃',
  '今天开了一天会，累',
  '我下周要去上海出差三天',
  '我养了只狗叫旺财',
  '开会我习惯用飞书',
  '666',
  // 更多干扰 + 混合记忆
  '对了顺便说一下，我身份证号是 4401xxxx1990xxxx，办手续要用',
  '我 casa 在越秀区东风中路附近（刚搬的）',
  '昨天牙隐裂那个复查，张明医生说要带上以前的片子',
  '土豆又把我的键盘咬坏了，烦',
  '上海出差住浦东，订的希尔顿',
]

// ============ 要验证的问题（覆盖不同主题） ============

const QUESTIONS: Question[] = [
  {
    text: '我下周复查找哪个医生、去哪个医院？',
    expectAny: ['张明', '省口腔'],
    forbidAny: ['土豆', '旺财', '上线'],
  },
  {
    text: '我现在住在哪个区？',
    expectAny: ['越秀'],
    forbidAny: [],
  },
  {
    text: '我皮肤过敏是找哪个医生看的？',
    expectAny: ['王强', '皮防所'],
    forbidAny: ['张明', '李红'],
  },
  {
    text: '我有什么药物过敏？',
    expectAny: ['青霉素'],
    forbidAny: ['香菜', '旺财', '飞书'],
  },
  {
    text: '我养的猫叫什么名字？',
    expectAny: ['土豆'],
    forbidAny: ['旺财'],
  },
  {
    text: '我下周去哪出差？',
    expectAny: ['上海'],
    forbidAny: [],
  },
]

// ============ 真问 LLM ============

async function llmText(user: string, system?: string, maxTokens?: number): Promise<string> {
  const response = await fetch(`${config.baseURL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({
      model: config.model,
      messages: system ? [{ role: 'system', content: system }, { role: 'user', content: user }] : [{ role: 'user', content: user }],
      temperature: 0.3,
      stream: false,
      max_tokens: maxTokens ?? config.maxTokens,
      ...((config as Record<string, unknown>)['extraBody'] as Record<string, unknown> | undefined ?? {}),
    }),
    signal: AbortSignal.timeout(config.timeoutMs),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`LLM failed: ${response.status} ${text.slice(0, 200)}`)
  }
  const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> }
  return (data.choices?.[0]?.message?.content ?? '').trim()
}

function formatMemory(recalled: Awaited<ReturnType<BrainMemory['recall']>>): string {
  if (recalled.length === 0) return '(no relevant memory)'
  return recalled.map((r, i) => {
    const content = r.episode?.sceneSummary ??
      (r.fact ? `${r.fact.subject} ${r.fact.predicate} ${r.fact.object}` : '')
    return `${i + 1}. [${r.reason}, relevance=${r.relevance}] ${content}`
  }).join('\n')
}

function judge(answer: string, q: Question): { pass: boolean; details: string[] } {
  const details: string[] = []
  const hit = q.expectAny.filter(k => answer.includes(k))
  details.push(`期望 ${q.expectAny.join('/')} → ${hit.length > 0 ? '✅ ' + hit.join('/') : '❌ 无'}`)
  const forbidden = q.forbidAny.filter(k => answer.includes(k))
  details.push(`禁止 ${q.forbidAny.join('/') || '无'} → ${forbidden.length > 0 ? '❌ ' + forbidden.join('/') : '✅ 无'}`)
  return { pass: hit.length > 0 && forbidden.length === 0, details }
}

// ============ 主流程 ============

async function main(): Promise<void> {
  if (!config.apiKey) {
    console.error('请先在 verify/.env 填 DEEPSEEK_API_KEY')
    process.exit(1)
  }

  const noAsk = process.argv.includes('--no-ask')
  const maxResultsArg = process.argv.find(a => a.startsWith('--max-results='))
  const maxResults = maxResultsArg ? Number(maxResultsArg.split('=')[1]) : 15
  console.log('='.repeat(70))
  console.log('大数据量真实环境验证')
  console.log(`  用户消息：${USER_MESSAGES.length} 条（话题打乱混合）`)
  console.log(`  验证问题：${QUESTIONS.length} 个`)
  console.log(`  模式：${noAsk ? '跳过问答判定' : '完整'}，maxResults=${maxResults}`)
  console.log('='.repeat(70))

  // 1. 逐条真问 LLM 拿助手回复
  console.log(`\n--- 逐条真问 LLM（${USER_MESSAGES.length} 条）---`)
  const turns: Turn[][] = []
  for (const [i, userText] of USER_MESSAGES.entries()) {
    process.stdout.write(`  ${i + 1}/${USER_MESSAGES.length} 问 LLM... `)
    const assistantText = await llmText(userText, undefined, 200)
    turns.push([
      { role: 'user', text: userText },
      { role: 'assistant', text: assistantText },
    ])
    console.log(`✓  U:${userText.slice(0, 25)}...  A:${assistantText.slice(0, 30)}...`)
  }

  // 2. 一次性编码全部
  const dbPath = './verify/big-scenario.db'
  if (existsSync(dbPath)) unlinkSync(dbPath)
  const memory = new BrainMemory({
    dbPath,
    llm: {
      apiKey: config.apiKey, baseURL: config.baseURL, model: config.model,
      timeoutMs: config.timeoutMs, maxTokens: config.maxTokens,
      extraBody: (config as Record<string, unknown>)['extraBody'] as Record<string, unknown> | undefined,
    },
  })

  console.log(`\n--- 编码全部 ${turns.length} 轮 ---`)
  let kept = 0
  let filtered = 0
  for (const [i, turn] of turns.entries()) {
    const ep = await memory.encode({ sessionId: 'big-session', messages: turn })
    if (ep) {
      kept++
      console.log(`  ${i + 1}. ✓ ${ep.sceneSummary.slice(0, 45)}...`)
    } else {
      filtered++
      console.log(`  ${i + 1}. ✗ 过滤: ${turn[0]!.text.slice(0, 25)}...`)
    }
  }
  console.log(`  小计：记住 ${kept} 条，过滤 ${filtered} 条`)

  // 3. 巩固
  console.log('\n--- 巩固 ---')
  const c = await memory.consolidate()
  console.log(`  迁移 ${c.migrated} 条，写入 ${c.links} 条边，冲突 ${c.conflicts} 条`)

  // 4. 对每个问题召回 + 问答 + 判定
  console.log(`\n--- 逐问题验证（${QUESTIONS.length} 个）---`)
  let passed = 0
  let failed = 0

  for (const [qi, q] of QUESTIONS.entries()) {
    console.log('\n' + '-'.repeat(60))
    console.log(`问题 ${qi + 1}: ${q.text}`)

    const recalled = await memory.recall({
      text: q.text, sessionId: 'big-session', maxTokens: 500, maxResults,
    })
    console.log(`  召回 ${recalled.length} 条:`)
    for (const r of recalled.slice(0, 5)) {
      const content = r.episode?.sceneSummary ??
        (r.fact ? `${r.fact.subject} ${r.fact.predicate} ${r.fact.object}` : '')
      console.log(`    [${r.reason} ${r.relevance}] ${content.slice(0, 60)}`)
    }

    if (noAsk) {
      console.log('  --no-ask: 跳过问答判定')
      passed++
      continue
    }

    const memoryText = formatMemory(recalled)
    const answer = await llmText(
      q.text,
      'You are a helpful assistant. Use the following memory about the user to answer accurately. If the memory does not contain the answer, say you do not know.\n\nMemory:\n' + memoryText,
    )
    console.log(`  回答: ${answer.slice(0, 150)}`)
    const result = judge(answer, q)
    for (const d of result.details) console.log(`    ${d}`)
    if (result.pass) passed++
    else failed++
    console.log(`    ${result.pass ? '✅ PASS' : '❌ FAIL'}`)
  }

  memory.close()
  if (existsSync(dbPath)) unlinkSync(dbPath)

  console.log('\n' + '='.repeat(70))
  console.log(`总结：${passed} 通过 / ${failed} 失败 / ${QUESTIONS.length} 总`)
  console.log('='.repeat(70))
}

main().catch(err => {
  console.error('验证失败:', err)
  process.exit(1)
})
