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
/**
 * 节点名归一化：把"张明医生"和"张明"合并成一个规范节点。
 * 规则：现有节点与新节点互为子串时，取较短者作为规范名（先出现者优先）。
 * 防止 LLM 为同一实体创建多个节点，稀释图连通性。
 */
export function normalizeNodeName(name, existingNodes) {
    // 精确命中
    if (existingNodes.has(name))
        return name;
    // 互为子串：找最短的匹配
    for (const existing of existingNodes) {
        if (existing.includes(name) || name.includes(existing)) {
            return existing.length <= name.length ? existing : name;
        }
    }
    return name;
}
/** 关系近义词表：把语义相同的关系名归并 */
const RELATION_ALIASES = {
    visited: 'treated_at',
    visit: 'treated_at',
    went_to: 'treated_at',
    hospital: 'treated_at',
    at: 'treated_at',
    saw_doctor: 'treated_by',
    consulted: 'treated_by',
    doctor: 'treated_by',
    physician: 'treated_by',
    condition: 'has_condition',
    diagnosed_with: 'has_condition',
    suffers_from: 'has_condition',
    disease: 'has_condition',
    next_appointment: 'has_appointment',
    followup: 'has_appointment',
    follow_up: 'has_appointment',
    schedule: 'has_appointment',
    resides_in: 'lives_in',
    living_in: 'lives_in',
    address: 'lives_in',
    likes: 'prefers',
    favorite: 'prefers',
    fond_of: 'prefers',
};
/** 关系名归一化：近义词归并到规范名 */
export function normalizeRelation(relation) {
    const key = relation.toLowerCase().trim();
    return RELATION_ALIASES[key] ?? key;
}
/** 多值关系：同一 subject 可以有多个 object，不应判冲突 */
const MULTI_VALUED_RELATIONS = new Set([
    'treated_by', // 用户可以有多个医生
    'treated_at', // 可以去多家医院
    'visited',
    'mentioned_with',
    'knows',
    'prefers', // 可以有多个偏好
    'needs_transport_to',
    'route_to',
    'nearby',
    'nearby_landmark',
    'has_appointment', // 可以有多个预约
    'allergic_to',
    'owns',
    'uses',
]);
/** 是否多值关系（多值关系不触发"同 subject+predicate 不同 object"冲突） */
export function isMultiValuedRelation(relation) {
    return MULTI_VALUED_RELATIONS.has(relation.toLowerCase().trim());
}
/** 查询关键词 → 相关 predicate 的映射（粗排用，纯算法零成本） */
const QUERY_PREDICATE_HINTS = {
    '医生': ['treated_by', 'saw_doctor', 'consulted'],
    '医院': ['treated_at', 'visited', 'hospital'],
    '复查': ['has_appointment', 'follow_up', 'schedule'],
    '挂号': ['has_appointment', 'treated_at', 'needs_transport_to'],
    '预约': ['has_appointment', 'schedule'],
    '住': ['lives_in', 'resides_in'],
    '地址': ['lives_in', 'address'],
    '交通': ['needs_transport_to', 'nearby_landmark'],
    '怎么去': ['needs_transport_to', 'nearby_landmark'],
    '偏好': ['prefers', 'likes'],
    '喜欢': ['prefers', 'likes'],
    '过敏': ['has_condition', 'allergic_to'],
    '病': ['has_condition', 'diagnosed_with'],
    '症状': ['has_condition', 'suffers_from'],
};
/**
 * 粗排：计算一个 fact 跟查询线索的相关度加成（0~1）。
 * 基于 predicate 关键词映射 + subject/object 字面命中。
 */
export function queryRelevanceBoost(fact, queryTerms) {
    let score = 0;
    // 1. predicate 关键词映射
    for (const term of queryTerms) {
        const hints = QUERY_PREDICATE_HINTS[term];
        if (hints && hints.includes(fact.predicate))
            score += 0.5;
        // 中文谓词本身也接受（LLM 有时输出中文 predicate）
        if (term.includes(fact.predicate) || fact.predicate.includes(term))
            score += 0.3;
    }
    // 2. subject/object 字面命中
    const text = `${fact.subject} ${fact.object}`;
    for (const term of queryTerms) {
        if (term.length >= 2 && text.includes(term))
            score += 0.3;
    }
    return Math.min(1, score);
}
//# sourceMappingURL=graph.js.map