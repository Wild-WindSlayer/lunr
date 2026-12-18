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
 * 节点名归一化：把语义重叠的节点名收敛到已有节点，避免稀释图连通性。
 * 互为子串时保留已有名称，防止每次新写入都改名导致图节点漂移。
 */
export function normalizeNodeName(name, existingNodes) {
    if (existingNodes.has(name))
        return name;
    for (const existing of existingNodes) {
        if (existing.includes(name) || name.includes(existing))
            return existing;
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
const GENERIC_TERMS = new Set(['用户', '用户属性', '可能', '很可能', '似乎', '正在', '相关', '关注']);
function episodeTerms(episode) {
    const terms = new Set();
    for (const raw of [...episode.entities, ...episode.cueTags]) {
        const term = raw.trim().toLowerCase();
        if (term.length >= 2 && !GENERIC_TERMS.has(term))
            terms.add(term);
    }
    const ascii = episode.sceneSummary.toLowerCase().match(/[a-z0-9][a-z0-9+#.-]*/g) ?? [];
    for (const token of ascii) {
        if (token.length >= 2 && !GENERIC_TERMS.has(token))
            terms.add(token);
    }
    return terms;
}
/** 按显式实体/线索找语义可能重叠的 Episode 组；最终是否合并交给 LLM 判断 */
export function similarEpisodeGroups(episodes, threshold = 0.3) {
    const terms = episodes.map(episodeTerms);
    const parent = episodes.map((_, i) => i);
    const find = (i) => {
        while (parent[i] !== i) {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        return i;
    };
    const union = (a, b) => { parent[find(a)] = find(b); };
    for (let i = 0; i < episodes.length; i++) {
        for (let j = i + 1; j < episodes.length; j++) {
            const a = terms[i], b = terms[j];
            if (a.size === 0 || b.size === 0)
                continue;
            let shared = 0;
            for (const term of a)
                if (b.has(term))
                    shared += 1;
            if (shared / Math.min(a.size, b.size) >= threshold)
                union(i, j);
        }
    }
    const groups = new Map();
    episodes.forEach((episode, i) => {
        const root = find(i);
        groups.set(root, [...(groups.get(root) ?? []), episode]);
    });
    return [...groups.values()].filter(group => group.length >= 2);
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