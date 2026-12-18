import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MemoryDB } from './db.js';
import { LLMClient } from './llm.js';
import { encodeMessages, cueMessages, revisionMessages, graphInsertionMessages, rerankMessages, episodeMergeMessages, } from './prompts.js';
import { buildGraphSketch, findRelatedNodes, normalizeNodeName, normalizeRelation, queryRelevanceBoost, isMultiValuedRelation, similarEpisodeGroups, } from './graph.js';
import { EpisodeSchema, SemanticFactSchema, RevisionResultSchema, InsertPlanSchema, EpisodeMergePlanSchema, } from './types.js';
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
const RerankResultSchema = z.object({
    ranking: z.array(z.string()),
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
        //    直接用编码阶段已抽出的 entities/cueTags，不再重复调 LLM 抽线索
        const candidates = this.db.queryByBM25(dedupe([...result.entities, ...result.cueTags]), 5)
            .filter(e => e.sessionId === input.sessionId);
        if (candidates.length > 0) {
            const revRaw = await this.llm.chatJSON(revisionMessages(input.messages, candidates.map(e => ({
                id: e.id, summary: e.sceneSummary, cueTags: e.cueTags, version: e.version,
            }))));
            const revParsed = RevisionResultSchema.safeParse(revRaw);
            if (revParsed.success && revParsed.data.shouldRevise && revParsed.data.targetId) {
                const revised = this.applyRevision(revParsed.data, candidates, result, input.sessionId, now, JSON.stringify(input.messages));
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
            globalConsolidated: false,
            fullContent: JSON.stringify(input.messages),
            version: 1,
            supersedes: null,
            worthRemembering: true,
        };
        EpisodeSchema.parse(episode);
        this.db.insertEpisode(episode);
        return episode;
    }
    /** 应用重构合并：新建版本条目，supersedes 指向旧版本，审计链完整保留 */
    applyRevision(rev, candidates, encoded, sessionId, now, newFullContent) {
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
            globalConsolidated: target.globalConsolidated,
            // 原文合并：旧版本原文 + 新版原文（拼接成一条时间线）
            fullContent: mergeFullContent(target.fullContent, newFullContent),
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
    /**
     * 把语义重叠的情景记忆合并成一条用户画像记忆。
     * 先用显式实体/线索低成本预筛，再由 LLM 判定；旧版本归档但审计链保留。
     */
    async mergeSimilarEpisodes(sessionId) {
        const all = this.db.allEpisodes();
        const superseded = new Set(all.map(e => e.supersedes).filter((s) => !!s));
        const handled = new Set(all
            .filter(e => this.db.auditFor(e.id).some(a => a.action === 'merged' && /"kind":"(result|skipped)"/.test(a.content)))
            .map(e => e.id));
        const current = all
            .filter(e => !sessionId || e.sessionId === sessionId)
            .filter(e => e.status !== 'cold' && !superseded.has(e.id) && !handled.has(e.id));
        let mergedGroups = 0;
        const now = Date.now();
        for (const group of similarEpisodeGroups(current).slice(0, 8)) {
            if (group.length > 8)
                continue;
            const raw = await this.llm.chatJSON(episodeMergeMessages(group.map(e => ({
                id: e.id, summary: e.sceneSummary, entities: e.entities, cueTags: e.cueTags,
            }))));
            const parsed = EpisodeMergePlanSchema.safeParse(raw);
            if (!parsed.success)
                continue;
            if (!parsed.data.merge || !parsed.data.targetId) {
                for (const ep of group) {
                    this.db.appendAudit(ep.id, ep.version, 'merged', JSON.stringify({
                        kind: 'skipped',
                        with: group.filter(other => other.id !== ep.id).map(other => other.id),
                        reason: parsed.data.reason,
                    }));
                }
                continue;
            }
            const plan = parsed.data;
            const target = group.find(e => e.id === plan.targetId);
            if (!target)
                continue;
            const ordered = [...group].sort((a, b) => a.createdAt - b.createdAt);
            let fullContent;
            for (const ep of ordered) {
                if (!ep.fullContent)
                    continue;
                fullContent = fullContent ? mergeFullContent(fullContent, ep.fullContent) : ep.fullContent;
            }
            const merged = {
                id: randomUUID(),
                sessionId: target.sessionId,
                createdAt: now,
                sceneSummary: plan.mergedSummary,
                entities: dedupe(plan.entities),
                cueTags: dedupe(plan.cueTags),
                baseWeight: round(Math.max(...group.map(e => e.baseWeight))),
                emotionBias: round(Math.max(...group.map(e => e.emotionBias))),
                replayCount: Math.max(...group.map(e => e.replayCount)),
                lastActivate: Math.max(...group.map(e => e.lastActivate)),
                status: group.every(e => e.status === 'consolidated') ? 'consolidated' : 'active',
                consolidated: group.every(e => e.consolidated),
                globalConsolidated: group.every(e => e.globalConsolidated),
                fullContent,
                version: Math.max(...group.map(e => e.version)) + 1,
                supersedes: target.id,
                worthRemembering: true,
            };
            EpisodeSchema.parse(merged);
            this.db.insertEpisode(merged);
            for (const ep of group) {
                if (ep.id !== target.id) {
                    ep.status = 'cold';
                    this.db.updateEpisode(ep);
                }
                this.db.appendAudit(ep.id, ep.version, 'merged', JSON.stringify({ kind: 'source', into: merged.id, reason: plan.reason }));
            }
            this.db.appendAudit(merged.id, merged.version, 'merged', JSON.stringify({ kind: 'result', from: group.map(e => e.id), reason: plan.reason }));
            mergedGroups += 1;
        }
        return mergedGroups;
    }
    /** v1 核心：线索唤起。图联想优先 → 标签匹配 → 权重排序 */
    async recall(input) {
        const cues = await this.extractCues([{ role: 'user', text: input.text }]);
        const results = [];
        const seen = new Set();
        const minRelevance = this.coldThreshold;
        // 1. 先用线索做情景记忆标签检索（这些 episode 的 entities 才是图里的真实节点）
        const episodes = input.sessionId
            ? this.db.queryByTags(dedupe([...cues.cues, ...cues.entities])).filter(e => e.sessionId === input.sessionId)
            : this.db.queryByTags(dedupe([...cues.cues, ...cues.entities]));
        // 2. 从命中 episode 的 entities + 用户线索构造种子，做扩散激活
        //    （只用 cues 会命中率低——"复查"不在图里，但"省口腔"/"张明"在）
        //    排除枢纽节点（如"用户"）：它连接所有属性，当种子会把全图都激活，
        //    导致问 Java 把奔驰记忆也带出来。
        const HUB_NODES = new Set(['用户']);
        const graphNodes = new Set([
            ...cues.cues, ...cues.entities,
            ...episodes.flatMap(e => e.entities),
        ].filter(n => !HUB_NODES.has(n)));
        const activated = this.spreadActivation(graphNodes, input.sessionId, HUB_NODES);
        // 3. 语义图联想：放宽匹配——fact 的 subject/object 命中激活节点，
        //    或 sourceEpisodes 命中相关 episode，都算
        const allFacts = this.db.allFacts(input.sessionId);
        const relevantEpisodeIds = new Set(episodes.map(e => e.id));
        const coveredByFact = new Set();
        for (const { node, distance, strength, path } of activated) {
            for (const fact of allFacts) {
                if (seen.has(fact.id))
                    continue;
                const nodeMatches = fact.subject === node || fact.object === node;
                const sourceMatches = fact.sourceEpisodes.some(id => relevantEpisodeIds.has(id));
                if (!nodeMatches && !sourceMatches)
                    continue;
                seen.add(fact.id);
                // 粗排：查询相关性加成（predicate 关键词映射 + 字面命中）
                const boost = queryRelevanceBoost(fact, dedupe([...cues.cues, ...cues.entities]));
                const base = fact.confidence * strength * Math.exp(-distance * 0.5);
                const relevance = round(base * (0.5 + boost) + (sourceMatches ? 0.15 : 0));
                if (relevance < minRelevance)
                    continue;
                results.push({
                    fact,
                    relevance,
                    reason: 'graph-association',
                    path: dedupePath([...(path ?? [node]), fact.subject, fact.object]),
                });
                // 被事实覆盖的 episode 下面降权召回，保留原始细节但排在事实之后
                for (const srcId of fact.sourceEpisodes)
                    coveredByFact.add(srcId);
            }
        }
        // 4. 情景记忆条目
        const queryTerms = dedupe([...cues.cues, ...cues.entities]);
        for (const ep of episodes) {
            if (seen.has(ep.id))
                continue;
            const baseWeight = this.currentWeight(ep);
            // 查询相关性加成：episode 的标签/实体跟当前问题越匹配，排越前
            // （纯权重排序会把"朋友请吃饭"排在"上海出差"前面——它权重高但跟问题无关）
            const epBoost = queryRelevanceBoost({ subject: ep.entities.join(' '), predicate: '', object: ep.cueTags.join(' ') }, queryTerms);
            // 已被语义事实覆盖的 episode 降权（事实优先，episode 作细节补充）
            const coveredFactor = coveredByFact.has(ep.id) ? 0.7 : 1;
            const weight = round(baseWeight * (0.5 + epBoost) * coveredFactor);
            if (weight < minRelevance)
                continue;
            seen.add(ep.id);
            results.push({
                episode: ep,
                relevance: round(weight),
                reason: coveredByFact.has(ep.id) ? 'cue-match (fact-covered)' : 'cue-match',
                ...(input.includeFull && ep.fullContent ? { fullContent: ep.fullContent } : {}),
            });
            // 赫布法则：成功唤起，回放次数 +1
            ep.replayCount += 1;
            ep.lastActivate = Date.now();
            this.db.updateEpisode(ep);
            this.db.appendAudit(ep.id, ep.replayCount + 1, 'recalled', `relevance=${round(weight)}`);
        }
        // 5. 粗排：按相关度排序
        results.sort((a, b) => b.relevance - a.relevance);
        // 6. 精排：结果 > 3 条时，取 top-5 交 LLM rerank（多一次调用，但输入小、速度快）
        const topForRerank = results.slice(0, 5);
        if (results.length > 3) {
            const ranked = await this.rerankResults(input.text, topForRerank);
            if (ranked) {
                results.splice(0, 5, ...ranked);
            }
        }
        // 7. 截断：先按条数上限（使用者可配），再按 token 预算
        if (input.maxResults !== undefined && input.maxResults > 0) {
            results.length = Math.min(results.length, input.maxResults);
        }
        const budget = input.maxTokens ?? 800;
        return truncateToBudget(results, budget);
    }
    /**
     * 巩固 = 把待处理的情景逐个插入概念图（替代旧的"局部+全局"两阶段）。
     * 每个 episode 只看图摘要（有限大小）+ 预筛相关节点，不做全量比较 —— 避免 wiki 图那种 O(N²) 慢法。
     */
    async consolidate(sessionId) {
        const merged = await this.mergeSimilarEpisodes(sessionId);
        let candidates = this.db.allEpisodes('active')
            .filter(e => this.currentWeight(e) >= 0.5 && !this.isConsolidated(e.id));
        if (sessionId)
            candidates = candidates.filter(e => e.sessionId === sessionId);
        candidates = candidates.slice(0, 20);
        let migrated = 0;
        let links = 0;
        let conflicts = 0;
        for (const ep of candidates) {
            const result = await this.insertIntoGraph(ep);
            links += result.links;
            conflicts += result.conflicts;
            ep.status = 'consolidated';
            ep.consolidated = true;
            ep.globalConsolidated = true;
            this.db.updateEpisode(ep);
            this.db.appendAudit(ep.id, ep.replayCount + 1, 'consolidated', `graph insertion: ${result.links} links`);
            migrated += 1;
        }
        return { migrated, links, conflicts, merged };
    }
    /**
     * 把一条 episode 插入概念图：图摘要 + 相关节点预筛 → LLM 输出插入计划 → 写边。
     * 关键：LLM 看的是压缩的图轮廓，不是全量边；新记忆从一开始就接入整体图，不存在孤岛。
     */
    async insertIntoGraph(episode) {
        const sessionId = episode.sessionId;
        const edges = this.db.allEdges(sessionId);
        const sketch = buildGraphSketch(edges);
        const relatedNodes = findRelatedNodes(dedupe([...episode.entities, ...episode.cueTags]), edges, 10);
        const raw = await this.llm.chatJSON(graphInsertionMessages({ summary: episode.sceneSummary, entities: episode.entities, cueTags: episode.cueTags }, sketch, relatedNodes));
        const parsed = InsertPlanSchema.safeParse(raw);
        if (!parsed.success)
            return { links: 0, conflicts: 0 };
        // 现有节点集合（含本批新建的），用于归一化
        const existingNodes = new Set();
        for (const e of edges) {
            existingNodes.add(e.from);
            existingNodes.add(e.to);
        }
        const now = Date.now();
        let conflicts = 0;
        let written = 0;
        const coveredNodes = new Set();
        // 写入 LLM 输出的 links
        for (const rawLink of parsed.data.links) {
            const from = normalizeNodeName(rawLink.from, existingNodes);
            const to = normalizeNodeName(rawLink.to, existingNodes);
            existingNodes.add(from);
            existingNodes.add(to);
            coveredNodes.add(from);
            coveredNodes.add(to);
            const link = { ...rawLink, from, to, relation: normalizeRelation(rawLink.relation) };
            const conflict = this.persistLink(link, episode.id, now, sessionId);
            if (conflict)
                conflicts += 1;
            else
                written += 1;
        }
        // 不再强制补边：entities 现在表示用户属性，而非必须入图的通用知识实体。
        // LLM 没连的边说明它判断不值得入图，确定性补边只会把通用知识塞回图里。
        return { links: written, conflicts };
    }
    /** 持久化一条边（含冲突检测），返回是否产生冲突 */
    persistLink(link, episodeId, now, sessionId) {
        // 多值关系（用户可以有多个医生/医院/偏好）：按三元组判重，不判冲突
        if (isMultiValuedRelation(link.relation)) {
            const triple = this.db.findFactByTriple(link.from, link.relation, link.to, sessionId);
            if (triple) {
                triple.sourceEpisodes = dedupe([...triple.sourceEpisodes, episodeId]);
                triple.confidence = round(Math.max(triple.confidence, link.weight));
                triple.updatedAt = now;
                this.db.updateFact(triple);
            }
            else {
                const fact = {
                    id: randomUUID(), sessionId, subject: link.from, predicate: link.relation, object: link.to,
                    confidence: link.weight, sourceEpisodes: [episodeId], createdAt: now, updatedAt: now,
                };
                SemanticFactSchema.parse(fact);
                this.db.insertFact(fact);
            }
            this.db.upsertEdge({
                sessionId, from: link.from, to: link.to, relation: link.relation, weight: link.weight, createdAt: now,
            });
            return false;
        }
        // 单值关系：同 subject+predicate 不同 object = 真冲突（如先住天河后改越秀）
        const existing = this.db.findFact(link.from, link.relation, sessionId);
        if (existing && existing.object !== link.to) {
            this.db.insertConflict({
                id: randomUUID(),
                sessionId,
                factId: existing.id,
                subject: link.from,
                predicate: link.relation,
                existingObject: existing.object,
                proposedObject: link.to,
                existingConfidence: existing.confidence,
                proposedConfidence: link.weight,
                status: 'pending',
                resolution: null,
                createdAt: now,
                resolvedAt: null,
            });
            return true;
        }
        if (existing) {
            existing.sourceEpisodes = dedupe([...existing.sourceEpisodes, episodeId]);
            existing.confidence = round(Math.max(existing.confidence, link.weight));
            existing.updatedAt = now;
            this.db.updateFact(existing);
        }
        else {
            const fact = {
                id: randomUUID(),
                sessionId,
                subject: link.from,
                predicate: link.relation,
                object: link.to,
                confidence: link.weight,
                sourceEpisodes: [episodeId],
                createdAt: now,
                updatedAt: now,
            };
            SemanticFactSchema.parse(fact);
            this.db.insertFact(fact);
        }
        this.db.upsertEdge({
            sessionId, from: link.from, to: link.to, relation: link.relation,
            weight: link.weight, createdAt: now,
        });
        return false;
    }
    /** v3：列出冲突记录 */
    async conflicts(status, sessionId) {
        return this.db.listConflicts(status, sessionId);
    }
    /** v3：决议冲突。take-existing 保留旧事实 / take-proposed 用新 object 覆盖 / custom 自定义 */
    async resolveConflict(conflictId, choice, customObject) {
        const conflict = this.db.getConflict(conflictId);
        if (!conflict || conflict.status !== 'pending')
            return undefined;
        const sessionId = conflict.sessionId;
        const fact = this.db.findFact(conflict.subject, conflict.predicate, sessionId);
        let resolution = choice;
        if (fact && choice === 'take-proposed') {
            fact.object = conflict.proposedObject;
            fact.confidence = conflict.proposedConfidence;
            fact.updatedAt = Date.now();
            this.db.updateFact(fact);
            this.db.upsertEdge({
                sessionId, from: fact.subject, to: fact.object, relation: fact.predicate,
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
    /** 记忆全景快照：语义节点+边 + 情景记忆条目，供可视化展示 */
    graph(sessionId) {
        const edges = this.db.allEdges(sessionId);
        const degree = new Map();
        for (const e of edges) {
            degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
            degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
        }
        const nodes = [...degree.entries()]
            .map(([id, d]) => ({ id, degree: d }))
            .sort((a, b) => b.degree - a.degree);
        // 情景记忆：按会话过滤，排除冷归档和被新版本取代的旧版本
        const allEps = this.db.allEpisodes();
        const superseded = new Set(allEps.map(e => e.supersedes).filter((s) => !!s));
        const episodes = allEps
            .filter(e => !sessionId || e.sessionId === sessionId)
            .filter(e => e.status !== 'cold' && !superseded.has(e.id))
            .map(e => ({
            id: e.id,
            summary: e.sceneSummary,
            entities: e.entities,
            cueTags: e.cueTags,
            weight: round(this.currentWeight(e)),
            replayCount: e.replayCount,
            status: e.status,
            createdAt: e.createdAt,
            version: e.version,
        }));
        return { nodes, edges, episodes };
    }
    /** 按 id 读取当前记忆条目（含最新的 status / 权重 / 版本） */
    getEpisode(episodeId) {
        return this.db.getEpisode(episodeId);
    }
    /** 按 id 读取记忆原文（结构化消息数组）。用于按需展开细节，不进常规召回。 */
    getFullContent(episodeId) {
        const ep = this.db.getEpisode(episodeId);
        if (!ep?.fullContent)
            return undefined;
        try {
            return JSON.parse(ep.fullContent);
        }
        catch {
            return undefined;
        }
    }
    /** LLM 精排：对 top-N 候选按查询相关性重新排序，失败则保持粗排顺序 */
    async rerankResults(query, candidates) {
        const summaryOf = (r) => {
            if (r.episode)
                return r.episode.sceneSummary.slice(0, 80);
            if (r.fact)
                return `${r.fact.subject} ${r.fact.predicate} ${r.fact.object}`;
            return '';
        };
        const raw = await this.llm.chatJSON(rerankMessages(query, candidates.map((r, i) => ({
            id: String(i), // 用索引作 id，避免 uuid 太长
            summary: summaryOf(r),
            relevance: r.relevance,
        }))));
        const parsed = RerankResultSchema.safeParse(raw);
        if (!parsed.success)
            return undefined;
        const order = parsed.data.ranking
            .map(id => Number(id))
            .filter(n => Number.isInteger(n) && n >= 0 && n < candidates.length);
        if (order.length !== candidates.length)
            return undefined;
        return order.map(i => candidates[i]);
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
    spreadActivation(seeds, sessionId, blockers = new Set()) {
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
                for (const edge of this.db.neighbors(node, sessionId)) {
                    const neighbor = edge.from === node ? edge.to : edge.from;
                    if (seeds.has(neighbor))
                        continue;
                    // 枢纽节点不作为中转：否则所有属性通过"用户"互串（Java→用户→奔驰）
                    if (blockers.has(neighbor))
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
/** 合并新旧原文：都是 JSON 数组字符串，拼成一条对话时间线 */
function mergeFullContent(oldContent, newContent) {
    if (!oldContent)
        return newContent;
    try {
        const oldMessages = JSON.parse(oldContent);
        const newMessages = JSON.parse(newContent);
        return JSON.stringify([...oldMessages, ...newMessages]);
    }
    catch {
        // 解析失败时简单拼接（兜底）
        return oldContent + '\n' + newContent;
    }
}
/** 路径去重：去掉连续重复节点（激活路径末尾 + fact.subject 常重叠） */
function dedupePath(path) {
    const out = [];
    for (const node of path) {
        if (out[out.length - 1] !== node)
            out.push(node);
    }
    return out;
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
//# sourceMappingURL=index.js.map