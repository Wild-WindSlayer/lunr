import { z } from 'zod';
export declare const EpisodeSchema: z.ZodObject<{
    id: z.ZodString;
    sessionId: z.ZodString;
    createdAt: z.ZodNumber;
    sceneSummary: z.ZodString;
    entities: z.ZodArray<z.ZodString>;
    cueTags: z.ZodArray<z.ZodString>;
    baseWeight: z.ZodNumber;
    emotionBias: z.ZodNumber;
    replayCount: z.ZodNumber;
    lastActivate: z.ZodNumber;
    status: z.ZodEnum<{
        active: "active";
        cold: "cold";
        consolidated: "consolidated";
    }>;
    consolidated: z.ZodBoolean;
    globalConsolidated: z.ZodBoolean;
    fullContent: z.ZodOptional<z.ZodString>;
    version: z.ZodNumber;
    supersedes: z.ZodNullable<z.ZodString>;
    worthRemembering: z.ZodBoolean;
}, z.core.$strip>;
export type Episode = z.infer<typeof EpisodeSchema>;
export declare const SemanticFactSchema: z.ZodObject<{
    id: z.ZodString;
    sessionId: z.ZodString;
    subject: z.ZodString;
    predicate: z.ZodString;
    object: z.ZodString;
    confidence: z.ZodNumber;
    sourceEpisodes: z.ZodArray<z.ZodString>;
    createdAt: z.ZodNumber;
    updatedAt: z.ZodNumber;
}, z.core.$strip>;
export type SemanticFact = z.infer<typeof SemanticFactSchema>;
export declare const EdgeSchema: z.ZodObject<{
    sessionId: z.ZodString;
    from: z.ZodString;
    to: z.ZodString;
    relation: z.ZodString;
    weight: z.ZodNumber;
    createdAt: z.ZodNumber;
}, z.core.$strip>;
export type Edge = z.infer<typeof EdgeSchema>;
export declare const AuditEntrySchema: z.ZodObject<{
    id: z.ZodString;
    episodeId: z.ZodString;
    version: z.ZodNumber;
    action: z.ZodEnum<{
        consolidated: "consolidated";
        created: "created";
        recalled: "recalled";
        revised: "revised";
        decayed: "decayed";
        archived: "archived";
        merged: "merged";
    }>;
    content: z.ZodString;
    createdAt: z.ZodNumber;
}, z.core.$strip>;
export type AuditEntry = z.infer<typeof AuditEntrySchema>;
export declare const ConflictSchema: z.ZodObject<{
    id: z.ZodString;
    sessionId: z.ZodString;
    factId: z.ZodString;
    subject: z.ZodString;
    predicate: z.ZodString;
    existingObject: z.ZodString;
    proposedObject: z.ZodString;
    existingConfidence: z.ZodNumber;
    proposedConfidence: z.ZodNumber;
    status: z.ZodEnum<{
        pending: "pending";
        resolved: "resolved";
        superseded: "superseded";
    }>;
    resolution: z.ZodNullable<z.ZodString>;
    createdAt: z.ZodNumber;
    resolvedAt: z.ZodNullable<z.ZodNumber>;
}, z.core.$strip>;
export type Conflict = z.infer<typeof ConflictSchema>;
export declare const RevisionResultSchema: z.ZodObject<{
    shouldRevise: z.ZodBoolean;
    targetId: z.ZodNullable<z.ZodString>;
    mergedSummary: z.ZodString;
    addedDetails: z.ZodArray<z.ZodString>;
    reason: z.ZodString;
}, z.core.$strip>;
export declare const EpisodeMergePlanSchema: z.ZodObject<{
    merge: z.ZodBoolean;
    targetId: z.ZodNullable<z.ZodString>;
    mergedSummary: z.ZodString;
    entities: z.ZodArray<z.ZodString>;
    cueTags: z.ZodArray<z.ZodString>;
    reason: z.ZodString;
}, z.core.$strip>;
export type EpisodeMergePlan = z.infer<typeof EpisodeMergePlanSchema>;
export interface RecalledMemory {
    episode?: Episode;
    fact?: SemanticFact;
    relevance: number;
    reason: string;
    path?: string[];
    fullContent?: string;
}
/** 图轮廓：整张概念图的压缩视图，供 LLM 做插入决策，避免全量边比较 */
export interface GraphSketch {
    nodeCount: number;
    edgeCount: number;
    hubs: Array<{
        node: string;
        degree: number;
    }>;
    communities: Array<{
        nodes: string[];
    }>;
}
/** LLM 输出的插入计划：新 episode 应该怎样接入现有图 */
export declare const InsertPlanSchema: z.ZodObject<{
    links: z.ZodArray<z.ZodObject<{
        from: z.ZodString;
        to: z.ZodString;
        relation: z.ZodString;
        weight: z.ZodNumber;
    }, z.core.$strip>>;
    reasoning: z.ZodString;
}, z.core.$strip>;
export type InsertPlan = z.infer<typeof InsertPlanSchema>;
export interface EncodeInput {
    sessionId: string;
    messages: Array<{
        role: 'user' | 'assistant';
        text: string;
    }>;
}
export interface RecallInput {
    text: string;
    sessionId?: string;
    maxTokens?: number;
    maxResults?: number;
    includeFull?: boolean;
}
export interface BrainMemoryConfig {
    dbPath: string;
    llm: {
        apiKey: string;
        baseURL?: string;
        model: string;
        timeoutMs?: number;
        maxTokens?: number;
        extraBody?: Record<string, unknown>;
    };
    decay?: {
        lambda?: number;
        coldThreshold?: number;
        emotionK?: number;
    };
}
//# sourceMappingURL=types.d.ts.map