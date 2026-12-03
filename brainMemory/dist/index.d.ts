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
    /**
     * 两阶段巩固（对标海马→皮层的局部绑定 + 全局整合）：
     * 阶段1 局部：实体重叠的 episode 分组，LLM 提炼局部事实，标记 consolidated。
     * 阶段2 全局：以所有已巩固 episode 为输入，LLM 找跨场景关联（实体不重叠但隐含相关），
     *              把散落的孤岛连成以"用户"为枢纽的连通图。
     */
    consolidate(): Promise<{
        migrated: number;
        conflicts: number;
        globalFacts: number;
    }>;
    /** 阶段2：跨场景整合。以所有已巩固 episode 为输入，找实体不重叠的隐含关联 */
    private globalConsolidation;
    /** 持久化一批语义事实：冲突检测 / 同事实合并 / 新事实插入 + 写边。返回冲突数 */
    private persistFacts;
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
    /**
     * 扩散激活（Spreading Activation）：认知科学中的语义记忆检索模型。
     * 从种子节点注入激活，沿边按权重逐轮扩散，每轮衰减，低于阈值的节点停止扩散；
     * 一个节点可被多条路径激活，取最大值（认知模型中突触强度不简单线性叠加）。
     * 迭代到收敛（所有节点激活变化 < epsilon）或达到 maxIterations。
     */
    private spreadActivation;
}
export type { Episode, SemanticFact, Edge, AuditEntry, RecalledMemory, Conflict, EncodeInput, RecallInput, BrainMemoryConfig, } from './types.js';
//# sourceMappingURL=index.d.ts.map