import { z } from 'zod'

export const EpisodeSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string(),
  createdAt: z.number().int().positive(),
  sceneSummary: z.string().min(1),
  entities: z.array(z.string()),
  cueTags: z.array(z.string()),
  baseWeight: z.number().min(0).max(1),
  emotionBias: z.number().min(0).max(1),
  replayCount: z.number().int().nonnegative(),
  lastActivate: z.number().int().positive(),
  status: z.enum(['active', 'cold', 'consolidated']),
  consolidated: z.boolean(),
  globalConsolidated: z.boolean(),
  fullContent: z.string().optional(),   // 本轮对话原文（JSON），供按需展开
  version: z.number().int().positive(),
  supersedes: z.string().nullable(),
  worthRemembering: z.boolean(),
})

export type Episode = z.infer<typeof EpisodeSchema>

export const SemanticFactSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string(),
  subject: z.string().min(1),
  predicate: z.string().min(1),
  object: z.string().min(1),
  confidence: z.number().min(0).max(1),
  sourceEpisodes: z.array(z.string()),
  createdAt: z.number().int().positive(),
  updatedAt: z.number().int().positive(),
})

export type SemanticFact = z.infer<typeof SemanticFactSchema>

export const EdgeSchema = z.object({
  sessionId: z.string(),
  from: z.string().min(1),
  to: z.string().min(1),
  relation: z.string().min(1),
  weight: z.number().min(0).max(1),
  createdAt: z.number().int().positive(),
})

export type Edge = z.infer<typeof EdgeSchema>

export const AuditEntrySchema = z.object({
  id: z.string().uuid(),
  episodeId: z.string(),
  version: z.number().int().positive(),
  action: z.enum(['created', 'recalled', 'revised', 'decayed', 'archived', 'consolidated', 'merged']),
  content: z.string(),
  createdAt: z.number().int().positive(),
})

export type AuditEntry = z.infer<typeof AuditEntrySchema>

export const ConflictSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string(),
  factId: z.string(),
  subject: z.string(),
  predicate: z.string(),
  existingObject: z.string(),
  proposedObject: z.string(),
  existingConfidence: z.number().min(0).max(1),
  proposedConfidence: z.number().min(0).max(1),
  status: z.enum(['pending', 'resolved', 'superseded']),
  resolution: z.string().nullable(),
  createdAt: z.number().int().positive(),
  resolvedAt: z.number().int().positive().nullable(),
})

export type Conflict = z.infer<typeof ConflictSchema>

export const RevisionResultSchema = z.object({
  shouldRevise: z.boolean(),
  targetId: z.string().nullable(),
  mergedSummary: z.string().min(1),
  addedDetails: z.array(z.string()),
  reason: z.string(),
})

export const EpisodeMergePlanSchema = z.object({
  merge: z.boolean(),
  targetId: z.string().nullable(),
  mergedSummary: z.string().min(1),
  entities: z.array(z.string()),
  cueTags: z.array(z.string()),
  reason: z.string(),
})

export type EpisodeMergePlan = z.infer<typeof EpisodeMergePlanSchema>

export interface RecalledMemory {
  episode?: Episode
  fact?: SemanticFact
  relevance: number
  reason: string
  path?: string[]
  fullContent?: string   // includeFull=true 时带出的原文
}

/** 图轮廓：整张概念图的压缩视图，供 LLM 做插入决策，避免全量边比较 */
export interface GraphSketch {
  nodeCount: number
  edgeCount: number
  hubs: Array<{ node: string; degree: number }>
  communities: Array<{ nodes: string[] }>
}

/** LLM 输出的插入计划：新 episode 应该怎样接入现有图 */
export const InsertPlanSchema = z.object({
  links: z.array(z.object({
    from: z.string().min(1),
    to: z.string().min(1),
    relation: z.string().min(1),
    weight: z.number().min(0).max(1),
  })),
  reasoning: z.string(),
})

export type InsertPlan = z.infer<typeof InsertPlanSchema>

export interface EncodeInput {
  sessionId: string
  messages: Array<{ role: 'user' | 'assistant'; text: string }>
}

export interface RecallInput {
  text: string
  sessionId?: string
  maxTokens?: number
  maxResults?: number   // 最多返回多少条记忆，默认不限制（由 maxTokens 控制）
  includeFull?: boolean // 是否把命中的 episode 原文一起返回，默认 false（省 token）
}

export interface BrainMemoryConfig {
  dbPath: string
  llm: {
    apiKey: string
    baseURL?: string
    model: string
    timeoutMs?: number   // 单次请求超时，默认 300000ms（5 分钟）
    maxTokens?: number   // 限制输出 token，防止推理模型狂吐 thinking 导致超时
    extraBody?: Record<string, unknown>  // 透传 OpenAI 兼容参数（如关推理的字段）
  }
  decay?: {
    lambda?: number
    coldThreshold?: number
    emotionK?: number
  }
}
