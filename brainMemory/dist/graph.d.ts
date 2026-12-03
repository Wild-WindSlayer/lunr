import type { Edge, GraphSketch } from './types.js';
/**
 * 从边表生成图轮廓（Graph Sketch）：枢纽节点 + 连通分量社区。
 * 纯算法，零 LLM 调用。这是"把整张图看成一个整体"的可比较压缩视图。
 */
export declare function buildGraphSketch(edges: Edge[]): GraphSketch;
/** 从候选节点名里预筛出跟新 episode 相关的节点（简单子串匹配，零 LLM） */
export declare function findRelatedNodes(terms: string[], edges: Edge[], limit?: number): string[];
//# sourceMappingURL=graph.d.ts.map