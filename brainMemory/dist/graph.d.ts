import type { Edge, Episode, GraphSketch } from './types.js';
/**
 * 从边表生成图轮廓（Graph Sketch）：枢纽节点 + 连通分量社区。
 * 纯算法，零 LLM 调用。这是"把整张图看成一个整体"的可比较压缩视图。
 */
export declare function buildGraphSketch(edges: Edge[]): GraphSketch;
/** 从候选节点名里预筛出跟新 episode 相关的节点（简单子串匹配，零 LLM） */
export declare function findRelatedNodes(terms: string[], edges: Edge[], limit?: number): string[];
/**
 * 节点名归一化：把语义重叠的节点名收敛到已有节点，避免稀释图连通性。
 * 互为子串时保留已有名称，防止每次新写入都改名导致图节点漂移。
 */
export declare function normalizeNodeName(name: string, existingNodes: Set<string>): string;
/** 关系名归一化：近义词归并到规范名 */
export declare function normalizeRelation(relation: string): string;
/** 是否多值关系（多值关系不触发"同 subject+predicate 不同 object"冲突） */
export declare function isMultiValuedRelation(relation: string): boolean;
/** 按显式实体/线索找语义可能重叠的 Episode 组；最终是否合并交给 LLM 判断 */
export declare function similarEpisodeGroups(episodes: Episode[], threshold?: number): Episode[][];
/**
 * 粗排：计算一个 fact 跟查询线索的相关度加成（0~1）。
 * 基于 predicate 关键词映射 + subject/object 字面命中。
 */
export declare function queryRelevanceBoost(fact: {
    subject: string;
    predicate: string;
    object: string;
}, queryTerms: string[]): number;
//# sourceMappingURL=graph.d.ts.map