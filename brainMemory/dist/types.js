import { z } from 'zod';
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
    fullContent: z.string().optional(), // 本轮对话原文（JSON），供按需展开
    version: z.number().int().positive(),
    supersedes: z.string().nullable(),
    worthRemembering: z.boolean(),
});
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
});
export const EdgeSchema = z.object({
    sessionId: z.string(),
    from: z.string().min(1),
    to: z.string().min(1),
    relation: z.string().min(1),
    weight: z.number().min(0).max(1),
    createdAt: z.number().int().positive(),
});
export const AuditEntrySchema = z.object({
    id: z.string().uuid(),
    episodeId: z.string(),
    version: z.number().int().positive(),
    action: z.enum(['created', 'recalled', 'revised', 'decayed', 'archived', 'consolidated', 'merged']),
    content: z.string(),
    createdAt: z.number().int().positive(),
});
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
});
export const RevisionResultSchema = z.object({
    shouldRevise: z.boolean(),
    targetId: z.string().nullable(),
    mergedSummary: z.string().min(1),
    addedDetails: z.array(z.string()),
    reason: z.string(),
});
export const EpisodeMergePlanSchema = z.object({
    merge: z.boolean(),
    targetId: z.string().nullable(),
    mergedSummary: z.string().min(1),
    entities: z.array(z.string()),
    cueTags: z.array(z.string()),
    reason: z.string(),
});
/** LLM 输出的插入计划：新 episode 应该怎样接入现有图 */
export const InsertPlanSchema = z.object({
    links: z.array(z.object({
        from: z.string().min(1),
        to: z.string().min(1),
        relation: z.string().min(1),
        weight: z.number().min(0).max(1),
    })),
    reasoning: z.string(),
});
//# sourceMappingURL=types.js.map