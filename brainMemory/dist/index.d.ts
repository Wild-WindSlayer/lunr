import { type Episode, type Edge, type RecalledMemory, type Conflict, type EncodeInput, type RecallInput, type BrainMemoryConfig } from './types.js';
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
    /**
     * 把语义重叠的情景记忆合并成一条用户画像记忆。
     * 先用显式实体/线索低成本预筛，再由 LLM 判定；旧版本归档但审计链保留。
     */
    private mergeSimilarEpisodes;
    /** v1 核心：线索唤起。图联想优先 → 标签匹配 → 权重排序 */
    recall(input: RecallInput): Promise<RecalledMemory[]>;
    /**
     * 巩固 = 把待处理的情景逐个插入概念图（替代旧的"局部+全局"两阶段）。
     * 每个 episode 只看图摘要（有限大小）+ 预筛相关节点，不做全量比较 —— 避免 wiki 图那种 O(N²) 慢法。
     */
    consolidate(sessionId?: string): Promise<{
        migrated: number;
        links: number;
        conflicts: number;
        merged: number;
    }>;
    /**
     * 把一条 episode 插入概念图：图摘要 + 相关节点预筛 → LLM 输出插入计划 → 写边。
     * 关键：LLM 看的是压缩的图轮廓，不是全量边；新记忆从一开始就接入整体图，不存在孤岛。
     */
    insertIntoGraph(episode: Episode): Promise<{
        links: number;
        conflicts: number;
    }>;
    /** 持久化一条边（含冲突检测），返回是否产生冲突 */
    private persistLink;
    /** v3：列出冲突记录 */
    conflicts(status?: Conflict['status'], sessionId?: string): Promise<Conflict[]>;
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
        action: "consolidated" | "created" | "recalled" | "revised" | "decayed" | "archived" | "merged";
        content: string;
        createdAt: number;
    }[]>;
    /** 记忆全景快照：语义节点+边 + 情景记忆条目，供可视化展示 */
    graph(sessionId?: string): {
        nodes: Array<{
            id: string;
            degree: number;
        }>;
        edges: Edge[];
        episodes: Array<{
            id: string;
            summary: string;
            entities: string[];
            cueTags: string[];
            weight: number;
            replayCount: number;
            status: string;
            createdAt: number;
            version: number;
        }>;
    };
    /** 按 id 读取当前记忆条目（含最新的 status / 权重 / 版本） */
    getEpisode(episodeId: string): Episode | undefined;
    /** 按 id 读取记忆原文（结构化消息数组）。用于按需展开细节，不进常规召回。 */
    getFullContent(episodeId: string): Array<{
        role: string;
        text: string;
    }> | undefined;
    /** LLM 精排：对 top-N 候选按查询相关性重新排序，失败则保持粗排顺序 */
    private rerankResults;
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
export type { Episode, SemanticFact, Edge, AuditEntry, RecalledMemory, Conflict, GraphSketch, InsertPlan, EncodeInput, RecallInput, BrainMemoryConfig, } from './types.js';
//# sourceMappingURL=index.d.ts.map