import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS episodes (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  scene_summary TEXT NOT NULL,
  entities TEXT NOT NULL,
  cue_tags TEXT NOT NULL,
  base_weight REAL NOT NULL,
  emotion_bias REAL NOT NULL,
  replay_count INTEGER NOT NULL DEFAULT 0,
  last_activate INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  consolidated INTEGER NOT NULL DEFAULT 0,
  global_consolidated INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  supersedes TEXT,
  full_content TEXT
);

CREATE TABLE IF NOT EXISTS facts (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  predicate TEXT NOT NULL,
  object TEXT NOT NULL,
  confidence REAL NOT NULL,
  source_episodes TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS edges (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  relation TEXT NOT NULL,
  weight REAL NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (from_id, to_id, relation)
);

CREATE TABLE IF NOT EXISTS audit (
  id TEXT PRIMARY KEY,
  episode_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  action TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conflicts (
  id TEXT PRIMARY KEY,
  fact_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  predicate TEXT NOT NULL,
  existing_object TEXT NOT NULL,
  proposed_object TEXT NOT NULL,
  existing_confidence REAL NOT NULL,
  proposed_confidence REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  resolution TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_episodes_session ON episodes(session_id);
CREATE INDEX IF NOT EXISTS idx_episodes_status ON episodes(status);
CREATE INDEX IF NOT EXISTS idx_episodes_weight ON episodes(base_weight);
CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id);
CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id);
CREATE INDEX IF NOT EXISTS idx_audit_episode ON audit(episode_id);
CREATE INDEX IF NOT EXISTS idx_conflicts_status ON conflicts(status);
CREATE INDEX IF NOT EXISTS idx_facts_lookup ON facts(subject, predicate);

-- FTS5 全文索引（外部内容模式），用于候选记忆的 BM25F 检索。
-- scene_summary / entities / cue_tags 分别作为独立列，可用 bm25() 的权重参数实现 BM25F。
CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(
  scene_summary,
  entities,
  cue_tags,
  content='episodes',
  content_rowid='rowid'
);

-- 同步 trigger：INSERT / UPDATE / DELETE 时维护 FTS 索引
CREATE TRIGGER IF NOT EXISTS episodes_ai AFTER INSERT ON episodes BEGIN
  INSERT INTO episodes_fts(rowid, scene_summary, entities, cue_tags)
  VALUES (new.rowid, new.scene_summary, new.entities, new.cue_tags);
END;

CREATE TRIGGER IF NOT EXISTS episodes_ad AFTER DELETE ON episodes BEGIN
  INSERT INTO episodes_fts(episodes_fts, rowid, scene_summary, entities, cue_tags)
  VALUES ('delete', old.rowid, old.scene_summary, old.entities, old.cue_tags);
END;

CREATE TRIGGER IF NOT EXISTS episodes_au AFTER UPDATE ON episodes BEGIN
  INSERT INTO episodes_fts(episodes_fts, rowid, scene_summary, entities, cue_tags)
  VALUES ('delete', old.rowid, old.scene_summary, old.entities, old.cue_tags);
  INSERT INTO episodes_fts(rowid, scene_summary, entities, cue_tags)
  VALUES (new.rowid, new.scene_summary, new.entities, new.cue_tags);
END;
`;
function toEpisode(row) {
    return {
        id: row['id'],
        sessionId: row['session_id'],
        createdAt: row['created_at'],
        sceneSummary: row['scene_summary'],
        entities: JSON.parse(row['entities']),
        cueTags: JSON.parse(row['cue_tags']),
        baseWeight: row['base_weight'],
        emotionBias: row['emotion_bias'],
        replayCount: row['replay_count'],
        lastActivate: row['last_activate'],
        status: row['status'],
        consolidated: row['consolidated'] === 1,
        globalConsolidated: row['global_consolidated'] === 1,
        fullContent: row['full_content'] ?? undefined,
        version: row['version'] ?? 1,
        supersedes: row['supersedes'] ?? null,
        worthRemembering: true,
    };
}
function toFact(row) {
    return {
        id: row['id'],
        subject: row['subject'],
        predicate: row['predicate'],
        object: row['object'],
        confidence: row['confidence'],
        sourceEpisodes: JSON.parse(row['source_episodes']),
        createdAt: row['created_at'],
        updatedAt: row['updated_at'],
    };
}
function toEdge(row) {
    return {
        from: row['from_id'],
        to: row['to_id'],
        relation: row['relation'],
        weight: row['weight'],
        createdAt: row['created_at'],
    };
}
function toAudit(row) {
    return {
        id: row['id'],
        episodeId: row['episode_id'],
        version: row['version'],
        action: row['action'],
        content: row['content'],
        createdAt: row['created_at'],
    };
}
function toConflict(row) {
    return {
        id: row['id'],
        factId: row['fact_id'],
        subject: row['subject'],
        predicate: row['predicate'],
        existingObject: row['existing_object'],
        proposedObject: row['proposed_object'],
        existingConfidence: row['existing_confidence'],
        proposedConfidence: row['proposed_confidence'],
        status: row['status'],
        resolution: row['resolution'] ?? null,
        createdAt: row['created_at'],
        resolvedAt: row['resolved_at'] ?? null,
    };
}
export class MemoryDB {
    db;
    constructor(path) {
        this.db = new DatabaseSync(path);
        this.db.exec(SCHEMA);
        // 兼容旧库：已有 episodes 表但没有 global_consolidated 列时补上
        try {
            this.db.exec('ALTER TABLE episodes ADD COLUMN global_consolidated INTEGER NOT NULL DEFAULT 0');
        }
        catch {
            // 列已存在，忽略
        }
        try {
            this.db.exec('ALTER TABLE episodes ADD COLUMN full_content TEXT');
        }
        catch {
            // 列已存在，忽略
        }
    }
    close() {
        this.db.close();
    }
    insertEpisode(e) {
        this.db.prepare(`
      INSERT INTO episodes (id, session_id, created_at, scene_summary, entities, cue_tags,
        base_weight, emotion_bias, replay_count, last_activate, status, consolidated,
        global_consolidated, version, supersedes, full_content)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.id, e.sessionId, e.createdAt, e.sceneSummary, JSON.stringify(e.entities), JSON.stringify(e.cueTags), e.baseWeight, e.emotionBias, e.replayCount, e.lastActivate, e.status, e.consolidated ? 1 : 0, e.globalConsolidated ? 1 : 0, e.version, e.supersedes, e.fullContent ?? null);
        this.appendAudit(e.id, 1, 'created', JSON.stringify(e));
    }
    getEpisode(id) {
        const row = this.db.prepare('SELECT * FROM episodes WHERE id = ?').get(id);
        return row ? toEpisode(row) : undefined;
    }
    updateEpisode(e) {
        this.db.prepare(`
      UPDATE episodes SET scene_summary=?, entities=?, cue_tags=?, base_weight=?,
        emotion_bias=?, replay_count=?, last_activate=?, status=?, consolidated=?,
        global_consolidated=?, version=?, supersedes=?, full_content=?
      WHERE id = ?
    `).run(e.sceneSummary, JSON.stringify(e.entities), JSON.stringify(e.cueTags), e.baseWeight, e.emotionBias, e.replayCount, e.lastActivate, e.status, e.consolidated ? 1 : 0, e.globalConsolidated ? 1 : 0, e.version, e.supersedes, e.fullContent ?? null, e.id);
    }
    allEpisodes(status) {
        const rows = status
            ? this.db.prepare('SELECT * FROM episodes WHERE status = ?').all(status)
            : this.db.prepare('SELECT * FROM episodes').all();
        return rows.map(toEpisode);
    }
    /**
     * BM25F 检索：用 FTS5 的 bm25() 对多字段加权打分。
     * 权重：cue_tags 最高（LLM 归一化的检索线索），entities 次之，scene_summary 最低。
     * 中文用 unicode61 按字分词，故把标签拼成空格分隔的 token 串；调用方应传 LLM 抽好的标签。
     */
    queryByBM25(tags, limit = 5) {
        if (tags.length === 0)
            return [];
        // FTS5 MATCH 语法：用 OR 连接各标签，每个标签加引号避免特殊字符解析问题
        const query = tags.map(t => `"${t.replace(/"/g, '""')}"`).join(' OR ');
        const sql = `
      SELECT e.*, bm25(episodes_fts, 1.0, 2.0, 3.0) AS score
      FROM episodes_fts
      JOIN episodes e ON e.rowid = episodes_fts.rowid
      WHERE episodes_fts MATCH ?
        AND e.status != 'cold'
        AND NOT EXISTS (SELECT 1 FROM episodes newer WHERE newer.supersedes = e.id)
      ORDER BY score
      LIMIT ?
    `;
        const rows = this.db.prepare(sql).all(query, limit);
        return rows.map(toEpisode);
    }
    /** 标签检索：实体或线索标签命中，按 base_weight 降序。排除冷归档和被新版本取代的旧版本 */
    queryByTags(tags, excludeStatus = 'cold') {
        if (tags.length === 0)
            return [];
        const placeholders = tags.map(() => '?').join(',');
        const sql = `
      SELECT DISTINCT e.* FROM episodes e, json_each(e.cue_tags) cj, json_each(e.entities) ej
      WHERE (cj.value IN (${placeholders}) OR ej.value IN (${placeholders}))
        AND e.status != ?
        AND NOT EXISTS (SELECT 1 FROM episodes newer WHERE newer.supersedes = e.id)
      ORDER BY e.base_weight DESC
    `;
        const rows = this.db.prepare(sql).all(...tags, ...tags, excludeStatus);
        return rows.map(toEpisode);
    }
    insertFact(f) {
        this.db.prepare(`
      INSERT INTO facts (id, subject, predicate, object, confidence, source_episodes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(f.id, f.subject, f.predicate, f.object, f.confidence, JSON.stringify(f.sourceEpisodes), f.createdAt, f.updatedAt);
    }
    allFacts() {
        return this.db.prepare('SELECT * FROM facts ORDER BY confidence DESC').all().map(toFact);
    }
    upsertEdge(edge) {
        this.db.prepare(`
      INSERT INTO edges (from_id, to_id, relation, weight, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(from_id, to_id, relation) DO UPDATE SET weight = excluded.weight
    `).run(edge.from, edge.to, edge.relation, edge.weight, edge.createdAt);
    }
    neighbors(node) {
        const rows = this.db.prepare('SELECT * FROM edges WHERE from_id = ? OR to_id = ?').all(node, node);
        return rows.map(toEdge);
    }
    allEdges() {
        return this.db.prepare('SELECT * FROM edges').all().map(toEdge);
    }
    appendAudit(episodeId, version, action, content) {
        this.db.prepare(`
      INSERT INTO audit (id, episode_id, version, action, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), episodeId, version, action, content, Date.now());
    }
    auditFor(episodeId) {
        const rows = this.db.prepare('SELECT * FROM audit WHERE episode_id = ? ORDER BY version').all(episodeId);
        return rows.map(toAudit);
    }
    /** 查找同 subject+predicate 的已有事实（冲突检测用） */
    findFact(subject, predicate) {
        const row = this.db.prepare('SELECT * FROM facts WHERE subject = ? AND predicate = ? ORDER BY confidence DESC LIMIT 1').get(subject, predicate);
        return row ? toFact(row) : undefined;
    }
    /** 按三元组精确查找事实（多值关系判重用） */
    findFactByTriple(subject, predicate, object) {
        const row = this.db.prepare('SELECT * FROM facts WHERE subject = ? AND predicate = ? AND object = ? LIMIT 1').get(subject, predicate, object);
        return row ? toFact(row) : undefined;
    }
    updateFact(f) {
        this.db.prepare(`
      UPDATE facts SET object=?, confidence=?, source_episodes=?, updated_at=?
      WHERE id = ?
    `).run(f.object, f.confidence, JSON.stringify(f.sourceEpisodes), f.updatedAt, f.id);
    }
    insertConflict(c) {
        this.db.prepare(`
      INSERT INTO conflicts (id, fact_id, subject, predicate, existing_object, proposed_object,
        existing_confidence, proposed_confidence, status, resolution, created_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(c.id, c.factId, c.subject, c.predicate, c.existingObject, c.proposedObject, c.existingConfidence, c.proposedConfidence, c.status, c.resolution, c.createdAt, c.resolvedAt);
    }
    getConflict(id) {
        const row = this.db.prepare('SELECT * FROM conflicts WHERE id = ?').get(id);
        return row ? toConflict(row) : undefined;
    }
    listConflicts(status) {
        const rows = status
            ? this.db.prepare('SELECT * FROM conflicts WHERE status = ? ORDER BY created_at DESC').all(status)
            : this.db.prepare('SELECT * FROM conflicts ORDER BY created_at DESC').all();
        return rows.map(toConflict);
    }
    resolveConflict(id, resolution, status) {
        this.db.prepare(`
      UPDATE conflicts SET status=?, resolution=?, resolved_at=? WHERE id = ?
    `).run(status, resolution, Date.now(), id);
    }
}
//# sourceMappingURL=db.js.map