import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MemoryDB } from './db.js';
import { LLMClient } from './llm.js';
import { encodeMessages, cueMessages, consolidateMessages, revisionMessages, globalConsolidationMessages, } from './prompts.js';
import { EpisodeSchema, SemanticFactSchema, RevisionResultSchema, } from './types.js';
const EncodeResultSchema = z.object({
    worthRemembering: z.boolean(),
    sceneSummary: z.string().min(1),
    entities: z.array(z.string()),
    cueTags: z.array(z.string()),
    baseWeight: z.number().min(0).max(1),
    emotionBias: z.number().min(0).max(1),
});
const CueResultSchema = z.object({
    cues: z.array(z.string()),
    entities: z.array(z.string()),
});
const ConsolidateResultSchema = z.object({
    facts: z.array(z.object({
        subject: z.string().min(1),
        predicate: z.string().min(1),
        object: z.string().min(1),
        confidence: z.number().min(0).max(1),
        sourceEpisodes: z.array(z.string()),
    })),
});
const DAY_MS = 24 * 60 * 60 * 1000;
export class BrainMemory {
    db;
    llm;
    lambda;
    coldThreshold;
    emotionK;
    constructor(config) {
        this.db = new MemoryDB(config.dbPath);
        this.llm = new LLMClient(config.llm);
        this.lambda = config.decay?.lambda ?? 0.01;
        this.coldThreshold = config.decay?.coldThreshold ?? 0.05;
        this.emotionK = config.decay?.emotionK ?? 0.5;
    }
    close() {
        this.db.close();
    }
    /** v1 核心 + v4 记忆重构：一轮对话 → 结构化情景记忆条目（相似旧记忆则合并为新版本） */
    async encode(input) {
        if (input.messages.length === 0)
            return undefined;
        // 1. 先判断这条对话是否值得记
        const raw = await this.llm.chatJSON(encodeMessages(input.messages));
        const result = EncodeResultSchema.parse(raw);
        if (!result.worthRemembering)
            return undefined;
        const now = Date.now();
        // 2. 找候选旧记忆（同 session，BM25F 加权检索），尝试重构合并
        const cues = await this.extractCues(input.messages);
        const candidates = this.db.queryByBM25(dedupe([...cues.cues, ...cues.entities]), 5)
            .filter(e => e.sessionId === input.sessionId);
        if (candidates.length > 0) {
            const revRaw = await this.llm.chatJSON(revisionMessages(input.messages, candidates.map(e => ({
                id: e.id, summary: e.sceneSummary, cueTags: e.cueTags, version: e.version,
            }))));
            const revParsed = RevisionResultSchema.safeParse(revRaw);
            if (revParsed.success && revParsed.data.shouldRevise && revParsed.data.targetId) {
                const revised = this.applyRevision(revParsed.data, candidates, result, input.sessionId, now);
                if (revised)
                    return revised;
            }
        }
        // 3. 没有可合并的 → 新建条目
        const episode = {
            id: randomUUID(),
            sessionId: input.sessionId,
            createdAt: now,
            sceneSummary: result.sceneSummary,
            entities: dedupe(result.entities),
            cueTags: dedupe(result.cueTags),
            baseWeight: result.baseWeight,
            emotionBias: result.emotionBias,
            replayCount: 0,
            lastActivate: now,
            status: 'active',
            consolidated: false,
            version: 1,
            supersedes: null,
            worthRemembering: true,
        };
        EpisodeSchema.parse(episode);
        this.db.insertEpisode(episode);
        return episode;
    }
    /** 应用重构合并：新建版本条目，supersedes 指向旧版本，审计链完整保留 */
    applyRevision(rev, candidates, encoded, sessionId, now) {
        const target = candidates.find(e => e.id === rev.targetId);
        if (!target)
            return undefined;
        const merged = {
            id: randomUUID(),
            sessionId,
            createdAt: now,
            sceneSummary: rev.mergedSummary,
            entities: dedupe([...target.entities, ...encoded.entities]),
            cueTags: dedupe([...target.cueTags, ...encoded.cueTags]),
            baseWeight: round(Math.max(target.baseWeight, encoded.baseWeight) * 1.05),
            emotionBias: round(Math.max(target.emotionBias, encoded.emotionBias)),
            replayCount: target.replayCount,
            lastActivate: now,
            status: target.status,
            consolidated: target.consolidated,
            version: target.version + 1,
            supersedes: target.id,
            worthRemembering: true,
        };
        merged.baseWeight = Math.min(1, merged.baseWeight);
        EpisodeSchema.parse(merged);
        this.db.insertEpisode(merged);
        this.db.appendAudit(merged.id, merged.version, 'revised', JSON.stringify({ supersedes: target.id, addedDetails: rev.addedDetails, reason: rev.reason }));
        return merged;
    }
    /** v1 核心：线索唤起。图联想优先 → 标签匹配 → 权重排序 */
    async recall(input) {
        const cues = await this.extractCues([{ role: 'user', text: input.text }]);
        const results = [];
        const seen = new Set();
        // 1. 语义图联想：从线索实体出发的扩散激活（多轮迭代 + 衰减 + 阈值截断）
        const graphNodes = new Set([...cues.cues, ...cues.entities]);
        const activated = this.spreadActivation(graphNodes);
        for (const { node, distance, strength, path } of activated) {
            const facts = this.db.allFacts().filter(f => f.subject === node || f.object === node || f.sourceEpisodes.some(id => graphNodes.has(id)));
            for (const fact of facts) {
                if (seen.has(fact.id))
                    continue;
                seen.add(fact.id);
                results.push({
                    fact,
                    relevance: round(fact.confidence * strength * Math.exp(-distance * 0.5)),
                    reason: 'graph-association',
                    path: [...(path ?? [node]), fact.subject, fact.object],
                });
            }
        }
        // 2. 情景记忆标签检索
        const allCues = dedupe([...cues.cues, ...cues.entities, ...activated.map(n => n.node)]);
        const episodes = input.sessionId
            ? this.db.queryByTags(allCues).filter(e => e.sessionId === input.sessionId)
            : this.db.queryByTags(allCues);
        for (const ep of episodes) {
            if (seen.has(ep.id))
                continue;
            const weight = this.currentWeight(ep);
            if (weight < this.coldThreshold)
                continue;
            seen.add(ep.id);
            results.push({
                episode: ep,
                relevance: round(weight),
                reason: 'cue-match',
            });
            // 赫布法则：成功唤起，回放次数 +1
            ep.replayCount += 1;
            ep.lastActivate = Date.now();
            this.db.updateEpisode(ep);
            this.db.appendAudit(ep.id, ep.replayCount + 1, 'recalled', `relevance=${round(weight)}`);
        }
        // 3. 按相关度排序，截断到 maxTokens 预算
        results.sort((a, b) => b.relevance - a.relevance);
        const budget = input.maxTokens ?? 800;
        return truncateToBudget(results, budget);
    }
    /**
     * 两阶段巩固（对标海马→皮层的局部绑定 + 全局整合）：
     * 阶段1 局部：实体重叠的 episode 分组，LLM 提炼局部事实，标记 consolidated。
     * 阶段2 全局：以所有已巩固 episode 为输入，LLM 找跨场景关联（实体不重叠但隐含相关），
     *              把散落的孤岛连成以"用户"为枢纽的连通图。
     */
    async consolidate() {
        const candidates = this.db.allEpisodes('active')
            .filter(e => this.currentWeight(e) >= 0.5 && !this.isConsolidated(e.id))
            .slice(0, 20);
        let migrated = 0;
        let conflicts = 0;
        // ===== 阶段1：局部巩固 =====
        if (candidates.length > 0) {
            const groups = groupByEntityOverlap(candidates);
            for (const group of groups) {
                if (group.length < 1)
                    continue;
                const raw = await this.llm.chatJSON(consolidateMessages(group.map(e => ({
                    id: e.id, summary: e.sceneSummary, entities: e.entities,
                }))));
                const parsed = ConsolidateResultSchema.safeParse(raw);
                if (!parsed.success)
                    continue;
                conflicts += await this.persistFacts(parsed.data);
                for (const ep of group) {
                    ep.status = 'consolidated';
                    this.db.updateEpisode(ep);
                    this.db.appendAudit(ep.id, ep.replayCount + 1, 'consolidated', 'local consolidation');
                    migrated += 1;
                }
            }
        }
        // ===== 阶段2：全局整合 =====
        const globalFacts = await this.globalConsolidation();
        return { migrated, conflicts, globalFacts };
    }
    /** 阶段2：跨场景整合。以所有已巩固 episode 为输入，找实体不重叠的隐含关联 */
    async globalConsolidation() {
        const consolidated = this.db.allEpisodes('consolidated');
        if (consolidated.length < 2)
            return 0;
        // 收集已有事实，避免重复提炼
        const existingFacts = this.db.allFacts().map(f => ({
            subject: f.subject, predicate: f.predicate, object: f.object,
        }));
        const raw = await this.llm.chatJSON(globalConsolidationMessages(consolidated.map(e => ({ id: e.id, summary: e.sceneSummary, entities: e.entities })), existingFacts));
        const parsed = ConsolidateResultSchema.safeParse(raw);
        if (!parsed.success)
            return 0;
        // 只接受 sourceEpisodes >= 2 的跨场景事实（确保真的是跨场景关联）
        const crossScene = {
            facts: parsed.data.facts.filter(f => new Set(f.sourceEpisodes).size >= 2),
        };
        if (crossScene.facts.length === 0)
            return 0;
        await this.persistFacts(crossScene);
        return crossScene.facts.length;
    }
    /** 持久化一批语义事实：冲突检测 / 同事实合并 / 新事实插入 + 写边。返回冲突数 */
    async persistFacts(result) {
        let conflicts = 0;
        for (const f of result.facts) {
            const now = Date.now();
            const existing = this.db.findFact(f.subject, f.predicate);
            if (existing && existing.object !== f.object) {
                const conflict = {
                    id: randomUUID(),
                    factId: existing.id,
                    subject: f.subject,
                    predicate: f.predicate,
                    existingObject: existing.object,
                    proposedObject: f.object,
                    existingConfidence: existing.confidence,
                    proposedConfidence: f.confidence,
                    status: 'pending',
                    resolution: null,
                    createdAt: now,
                    resolvedAt: null,
                };
                this.db.insertConflict(conflict);
                conflicts += 1;
                continue;
            }
            if (existing) {
                existing.sourceEpisodes = dedupe([...existing.sourceEpisodes, ...f.sourceEpisodes]);
                existing.confidence = round(Math.max(existing.confidence, f.confidence));
                existing.updatedAt = now;
                this.db.updateFact(existing);
            }
            else {
                const fact = {
                    id: randomUUID(),
                    subject: f.subject,
                    predicate: f.predicate,
                    object: f.object,
                    confidence: f.confidence,
                    sourceEpisodes: f.sourceEpisodes,
                    createdAt: now,
                    updatedAt: now,
                };
                SemanticFactSchema.parse(fact);
                this.db.insertFact(fact);
            }
            this.db.upsertEdge({
                from: f.subject, to: f.object, relation: f.predicate,
                weight: f.confidence, createdAt: now,
            });
        }
        return conflicts;
    }
    /** v3：列出冲突记录 */
    async conflicts(status) {
        return this.db.listConflicts(status);
    }
    /** v3：决议冲突。take-existing 保留旧事实 / take-proposed 用新 object 覆盖 / custom 自定义 */
    async resolveConflict(conflictId, choice, customObject) {
        const conflict = this.db.getConflict(conflictId);
        if (!conflict || conflict.status !== 'pending')
            return undefined;
        const fact = this.db.findFact(conflict.subject, conflict.predicate);
        let resolution = choice;
        if (fact && choice === 'take-proposed') {
            fact.object = conflict.proposedObject;
            fact.confidence = conflict.proposedConfidence;
            fact.updatedAt = Date.now();
            this.db.updateFact(fact);
            this.db.upsertEdge({
                from: fact.subject, to: fact.object, relation: fact.predicate,
                weight: fact.confidence, createdAt: Date.now(),
            });
        }
        else if (fact && choice === 'custom') {
            if (!customObject)
                throw new Error('custom resolution requires customObject');
            fact.object = customObject;
            fact.updatedAt = Date.now();
            this.db.updateFact(fact);
            resolution = `custom:${customObject}`;
        }
        this.db.resolveConflict(conflictId, resolution, 'resolved');
        return this.db.getConflict(conflictId);
    }
    /** v2：突触衰减 + 冷归档 */
    async decay() {
        const now = Date.now();
        let archived = 0;
        for (const ep of this.db.allEpisodes('active')) {
            const w = this.currentWeight(ep, now);
            if (w < this.coldThreshold) {
                ep.status = 'cold';
                this.db.updateEpisode(ep);
                this.db.appendAudit(ep.id, ep.replayCount + 1, 'archived', `weight=${round(w)}`);
                archived += 1;
            }
        }
        return { archived };
    }
    /** 审计：查看记忆条目版本历史 */
    async history(episodeId) {
        return this.db.auditFor(episodeId);
    }
    async extractCues(messages) {
        const raw = await this.llm.chatJSON(cueMessages(messages));
        const parsed = CueResultSchema.safeParse(raw);
        const fallback = messages.map(m => m.text);
        return parsed.success ? parsed.data : { cues: fallback, entities: [] };
    }
    currentWeight(e, now = Date.now()) {
        const days = (now - e.lastActivate) / DAY_MS;
        const emotionFactor = 1 + e.emotionBias * this.emotionK;
        const replayFactor = 1 + Math.log(1 + e.replayCount);
        const decay = Math.exp(-this.lambda * Math.max(0, days));
        return round(e.baseWeight * emotionFactor * replayFactor * decay);
    }
    isConsolidated(id) {
        const row = this.db.db.prepare('SELECT consolidated FROM episodes WHERE id = ?').get(id);
        return row?.consolidated === 1;
    }
    /**
     * 扩散激活（Spreading Activation）：认知科学中的语义记忆检索模型。
     * 从种子节点注入激活，沿边按权重逐轮扩散，每轮衰减，低于阈值的节点停止扩散；
     * 一个节点可被多条路径激活，取最大值（认知模型中突触强度不简单线性叠加）。
     * 迭代到收敛（所有节点激活变化 < epsilon）或达到 maxIterations。
     */
    spreadActivation(seeds) {
        const DECAY = 0.6; // 每跳激活衰减系数
        const THRESHOLD = 0.05; // 低于此激活值不再扩散
        const MAX_ITERATIONS = 4;
        const EPSILON = 0.01; // 收敛判定：最大激活变化
        // activation: 节点当前激活强度；distance: 首次被激活的跳数；path: 首次激活路径
        const activation = new Map();
        const distance = new Map();
        const firstPath = new Map();
        for (const seed of seeds) {
            activation.set(seed, 1);
            distance.set(seed, 0);
            firstPath.set(seed, [seed]);
        }
        for (let iter = 1; iter <= MAX_ITERATIONS; iter++) {
            const delta = new Map();
            const pathUpdate = new Map();
            for (const [node, a] of activation) {
                if (a < THRESHOLD)
                    continue;
                for (const edge of this.db.neighbors(node)) {
                    const neighbor = edge.from === node ? edge.to : edge.from;
                    if (seeds.has(neighbor))
                        continue;
                    const spread = a * edge.weight * DECAY;
                    if (spread < THRESHOLD)
                        continue;
                    // 取最大值而非累加：多条路径激活同一节点时，最强路径决定激活强度
                    const current = Math.max(activation.get(neighbor) ?? 0, delta.get(neighbor) ?? 0);
                    if (spread > current) {
                        delta.set(neighbor, spread);
                        pathUpdate.set(neighbor, [...(firstPath.get(node) ?? [node]), neighbor]);
                    }
                }
            }
            let maxChange = 0;
            for (const [node, spread] of delta) {
                const current = activation.get(node) ?? 0;
                const next = Math.max(current, spread);
                maxChange = Math.max(maxChange, next - current);
                activation.set(node, next);
                if (!distance.has(node)) {
                    distance.set(node, iter);
                    firstPath.set(node, pathUpdate.get(node) ?? [node]);
                }
            }
            if (maxChange < EPSILON)
                break;
        }
        return [...activation.entries()]
            .filter(([node, a]) => !seeds.has(node) && a >= THRESHOLD)
            .map(([node, a]) => ({
            node,
            distance: distance.get(node) ?? 1,
            strength: round(a),
            path: firstPath.get(node),
        }));
    }
}
function dedupe(arr) {
    return [...new Set(arr.map(s => s.trim()).filter(Boolean))];
}
function round(n) {
    return Math.round(n * 10000) / 10000;
}
function truncateToBudget(results, maxTokens) {
    let used = 0;
    const out = [];
    for (const r of results) {
        const text = r.episode?.sceneSummary ??
            (r.fact ? `${r.fact.subject} ${r.fact.predicate} ${r.fact.object}` : '');
        const tokens = Math.ceil(text.length / 2);
        if (used + tokens > maxTokens)
            break;
        out.push(r);
        used += tokens;
    }
    return out;
}
function groupByEntityOverlap(episodes) {
    const groups = [];
    const used = new Set();
    for (const ep of episodes) {
        if (used.has(ep.id))
            continue;
        const group = [ep];
        used.add(ep.id);
        for (const other of episodes) {
            if (used.has(other.id))
                continue;
            const overlap = other.entities.filter(x => ep.entities.includes(x)).length;
            if (overlap >= 1) {
                group.push(other);
                used.add(other.id);
            }
        }
        groups.push(group);
    }
    return groups;
}
//# sourceMappingURL=index.js.map