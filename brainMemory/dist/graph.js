const MAX_HUBS = 20;
const MAX_COMMUNITIES = 8;
const MAX_NODES_PER_COMMUNITY = 8;
/**
 * 从边表生成图轮廓（Graph Sketch）：枢纽节点 + 连通分量社区。
 * 纯算法，零 LLM 调用。这是"把整张图看成一个整体"的可比较压缩视图。
 */
export function buildGraphSketch(edges) {
    const degree = new Map();
    const adjacency = new Map();
    for (const e of edges) {
        degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
        degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
        if (!adjacency.has(e.from))
            adjacency.set(e.from, new Set());
        if (!adjacency.has(e.to))
            adjacency.set(e.to, new Set());
        adjacency.get(e.from).add(e.to);
        adjacency.get(e.to).add(e.from);
    }
    // 枢纽节点：按度数降序，取 top N
    const hubs = [...degree.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, MAX_HUBS)
        .map(([node, deg]) => ({ node, degree: deg }));
    // 社区：无向图连通分量（BFS）
    const visited = new Set();
    const communities = [];
    for (const node of adjacency.keys()) {
        if (visited.has(node))
            continue;
        const component = [];
        const queue = [node];
        visited.add(node);
        while (queue.length > 0 && component.length < MAX_NODES_PER_COMMUNITY) {
            const current = queue.shift();
            component.push(current);
            for (const neighbor of adjacency.get(current) ?? []) {
                if (!visited.has(neighbor)) {
                    visited.add(neighbor);
                    queue.push(neighbor);
                }
            }
        }
        communities.push({
            nodes: component.sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0)),
        });
    }
    communities.sort((a, b) => b.nodes.length - a.nodes.length);
    return {
        nodeCount: degree.size,
        edgeCount: edges.length,
        hubs,
        communities: communities.slice(0, MAX_COMMUNITIES),
    };
}
/** 从候选节点名里预筛出跟新 episode 相关的节点（简单子串匹配，零 LLM） */
export function findRelatedNodes(terms, edges, limit = 10) {
    const nodes = new Set();
    for (const e of edges) {
        nodes.add(e.from);
        nodes.add(e.to);
    }
    const scored = [];
    for (const node of nodes) {
        let score = 0;
        for (const term of terms) {
            if (node.includes(term) || term.includes(node))
                score += 1;
        }
        if (score > 0)
            scored.push({ node, score });
    }
    return scored
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(s => s.node);
}
//# sourceMappingURL=graph.js.map