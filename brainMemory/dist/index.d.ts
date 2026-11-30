import { type Episode, type RecalledMemory, type Conflict, type EncodeInput, type RecallInput, type BrainMemoryConfig } from './types.js';
export declare class BrainMemory {
    private readonly db;
    private readonly llm;
    private readonly lambda;
    private readonly coldThreshold;
    private readonly emotionK;
    constructor(config: BrainMemoryConfig);
    close(): void;
    /** v1 核心 + v4 记忆重构：一轮对话 → 结构化情景记忆条目（相似旧记忆则合并为新版本） */
    encode(input: EncodeInput): Promise<Episode | undefined>;
    /** 应用重构合并：新建版本条目，supersedes 指向旧版本，审计链完整保留 */
    private applyRevision;
    /** v1 核心：线索唤起。图联想优先 → 标签匹配 → 权重排序 */
    recall(input: RecallInput): Promise<RecalledMemory[]>;
    /** v2 + v3：离线巩固。高权重情景 → 语义事实，同 subject+predicate 不同 object 触发冲突记录 */
    consolidate(): Promise<{
        migrated: number;
        conflicts: number;
    }>;
    /** v3：列出冲突记录 */
    conflicts(status?: Conflict['status']): Promise<Conflict[]>;
    /** v3：决议冲突。take-existing 保留旧事实 / take-proposed 用新 object 覆盖 / custom 自定义 */
    resolveConflict(conflictId: string, choice: 'take-existing' | 'take-proposed' | 'custom', customObject?: string): Promise<Conflict | undefined>;
    /** v2：突触衰减 + 冷归档 */
    decay(): Promise<{
        archived: number;
    }>;
    /** 审计：查看记忆条目版本历史 */
    history(episodeId: string): Promise<{
        id: string;
        episodeId: string;
        version: number;
        action: "consolidated" | "created" | "recalled" | "revised" | "decayed" | "archived";
        content: string;
        createdAt: number;
    }[]>;
    private extractCues;
    private currentWeight;
    private isConsolidated;
    private graphExpand;
}
export type { Episode, SemanticFact, Edge, AuditEntry, RecalledMemory, Conflict, EncodeInput, RecallInput, BrainMemoryConfig, } from './types.js';
//# sourceMappingURL=index.d.ts.map