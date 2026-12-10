import type { Edge, GraphSketch } from './types.js';
/**
 * 从边表生成图轮廓（Graph Sketch）：枢纽节点 + 连通分量社区。
 * 纯算法，零 LLM 调用。这是"把整张图看成一个整体"的可比较压缩视图。
 */
export declare function buildGraphSketch(edges: Edge[]): GraphSketch;
/** 从候选节点名里预筛出跟新 episode 相关的节点（简单子串匹配，零 LLM） */
export declare function findRelatedNodes(terms: string[], edges: Edge[], limit?: number): string[];
/**
 * 节点名归一化：把"张明医生"和"张明"合并成一个规范节点。
 * 规则：现有节点与新节点互为子串时，取较短者作为规范名（先出现者优先）。
 * 防止 LLM 为同一实体创建多个节点，稀释图连通性。
 */
export declare function normalizeNodeName(name: string, existingNodes: Set<string>): string;
/** 关系名归一化：近义词归并到规范名 */
export declare function normalizeRelation(relation: string): string;
/** 是否多值关系（多值关系不触发"同 subject+predicate 不同 object"冲突） */
export declare function isMultiValuedRelation(relation: string): boolean;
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