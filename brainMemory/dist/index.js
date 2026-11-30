import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MemoryDB } from './db.js';
import { LLMClient } from './llm.js';
import { ENCODE_SYSTEM_PROMPT, encodeUserPrompt, EXTRACT_CUES_SYSTEM_PROMPT, CONSOLIDATE_SYSTEM_PROMPT, consolidateUserPrompt, REVISION_SYSTEM_PROMPT, revisionUserPrompt, } from './prompts.js';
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
        const raw = await this.llm.chatJSON(ENCODE_SYSTEM_PROMPT, encodeUserPrompt(input.messages));
        const result = EncodeResultSchema.parse(raw);
        if (!result.worthRemembering)
            return undefined;
        const now = Date.now();
        // 2. 找候选旧记忆（同 session，线索重叠），尝试重构合并
        const cues = await this.extractCues(input.messages.map(m => m.text).join(' '));
        const candidates = this.db.queryByTags(dedupe([...cues.cues, ...cues.entities]))
            .filter(e => e.sessionId === input.sessionId && e.status !== 'cold')
            .slice(0, 5);
        if (candidates.length > 0) {
            const revRaw = await this.llm.chatJSON(REVISION_SYSTEM_PROMPT, revisionUserPrompt(input.messages, candidates.map(e => ({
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
        const cues = await this.extractCues(input.text);
        const results = [];
        const seen = new Set();
        // 1. 语义图联想：从线索实体出发，沿边 BFS（一跳 + 二跳）
        const graphNodes = new Set([...cues.cues, ...cues.entities]);
        const neighbors = this.graphExpand(graphNodes, 2);
        for (const { node, distance, strength } of neighbors) {
            const facts = this.db.allFacts().filter(f => f.subject === node || f.object === node || f.sourceEpisodes.some(id => graphNodes.has(id)));
            for (const fact of facts) {
                if (seen.has(fact.id))
                    continue;
                seen.add(fact.id);
                results.push({
                    fact,
                    relevance: round(fact.confidence * strength * Math.exp(-distance * 0.5)),
                    reason: 'graph-association',
                    path: [node, fact.subject, fact.object],
                });
            }
        }
        // 2. 情景记忆标签检索
        const allCues = dedupe([...cues.cues, ...cues.entities, ...neighbors.map(n => n.node)]);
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
    /** v2 + v3：离线巩固。高权重情景 → 语义事实，同 subject+predicate 不同 object 触发冲突记录 */
    async consolidate() {
        const candidates = this.db.allEpisodes('active')
            .filter(e => this.currentWeight(e) >= 0.5 && !this.isConsolidated(e.id))
            .slice(0, 20);
        if (candidates.length === 0)
            return { migrated: 0, conflicts: 0 };
        // 按实体重叠粗分组
        const groups = groupByEntityOverlap(candidates);
        let migrated = 0;
        let conflicts = 0;
        for (const group of groups) {
            if (group.length < 1)
                continue;
            const raw = await this.llm.chatJSON(CONSOLIDATE_SYSTEM_PROMPT, consolidateUserPrompt(group.map(e => ({
                id: e.id, summary: e.sceneSummary, entities: e.entities,
            }))));
            const parsed = ConsolidateResultSchema.safeParse(raw);
            if (!parsed.success)
                continue;
            const result = parsed.data;
            for (const f of result.facts) {
                const now = Date.now();
                const existing = this.db.findFact(f.subject, f.predicate);
                if (existing && existing.object !== f.object) {
                    // 冲突：同 subject+predicate，object 不同 → 记录冲突，不自动覆盖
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
                    // 同事实：合并来源，更新置信度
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
            for (const ep of group) {
                ep.status = 'consolidated';
                this.db.updateEpisode(ep);
                this.db.appendAudit(ep.id, ep.replayCount + 1, 'consolidated', 'migrated to semantic network');
                migrated += 1;
            }
        }
        return { migrated, conflicts };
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
    async extractCues(text) {
        const raw = await this.llm.chatJSON(EXTRACT_CUES_SYSTEM_PROMPT, text);
        const parsed = CueResultSchema.safeParse(raw);
        return parsed.success ? parsed.data : { cues: [text], entities: [] };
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
    graphExpand(seeds, maxDepth) {
        const visited = new Map();
        let frontier = [...seeds].map(s => ({ node: s, distance: 0, strength: 1 }));
        for (const f of frontier)
            visited.set(f.node, { distance: 0, strength: 1 });
        for (let depth = 1; depth <= maxDepth; depth++) {
            const next = [];
            for (const f of frontier) {
                for (const edge of this.db.neighbors(f.node)) {
                    const neighbor = edge.from === f.node ? edge.to : edge.from;
                    if (visited.has(neighbor))
                        continue;
                    const strength = f.strength * edge.weight;
                    const item = { node: neighbor, distance: depth, strength };
                    visited.set(neighbor, { distance: depth, strength });
                    next.push(item);
                }
            }
            frontier = next;
        }
        return [...visited.entries()]
            .filter(([node]) => !seeds.has(node))
            .map(([node, v]) => ({ node, ...v }));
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