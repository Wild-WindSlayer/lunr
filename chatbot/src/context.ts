/**
 * 上下文组装：把「最近几轮原文」和「召回的记忆」拼成 system prompt。
 *
 * 关键设计（用户洞察）：异步记忆来不及插入，最近几轮对话必须直接塞原文兜底。
 * 所以上下文 = 最近 N 轮原文（保证连续对话不丢上下文） + 召回的相关记忆（跨会话长期记忆）。
 */

import type { RecalledMemory } from 'lunr-memory'

export interface ContextConfig {
  recentTurns: number
  recallMaxResults: number
  recallMaxTokens: number
}

export interface RecalledResult {
  memories: RecalledMemory[]
  text: string
}

/** 把召回结果转成文本 */
export function formatRecalled(memories: RecalledMemory[]): string {
  if (memories.length === 0) return '(无相关记忆)'
  return memories.map((r, i) => {
    const content = r.episode?.sceneSummary ??
      (r.fact ? `${r.fact.subject} ${r.fact.predicate} ${r.fact.object}` : '')
    return `${i + 1}. [${r.reason}, ${r.relevance}] ${content}`
  }).join('\n')
}

/** 组装 system prompt：人格 + 长期记忆 + 最近对话原文 */
export function buildSystemPrompt(
  recalled: RecalledResult,
  recentTurns: Array<{ role: 'user' | 'assistant'; text: string }>,
): string {
  const parts: string[] = []

  parts.push(`你是一个日常聊天的助手，像一个熟悉用户的朋友。用自然、口语化的中文聊天，简短回应，不要动不动列清单。`)

  if (recalled.memories.length > 0) {
    parts.push(`\n以下是关于用户的记忆（可能有用，若不相关就忽略）：\n${recalled.text}`)
  }

  if (recentTurns.length > 0) {
    const transcript = recentTurns
      .map(t => `${t.role === 'user' ? '用户' : '你'}: ${t.text}`)
      .join('\n')
    parts.push(`\n最近的对话（刚发生，记忆可能还没来得及建立）：\n${transcript}`)
  }

  parts.push(`\n注意：最近对话里的信息是最新的，如果和长期记忆冲突，以最近对话为准。`)
  return parts.join('\n')
}
