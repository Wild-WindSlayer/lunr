import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import type { Episode, SemanticFact, Edge, AuditEntry, Conflict } from './types.js'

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
  session_id TEXT NOT NULL DEFAULT 'default',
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
  session_id TEXT NOT NULL DEFAULT 'default',
  PRIMARY KEY (session_id, from_id, to_id, relation)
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
  session_id TEXT NOT NULL DEFAULT 'default',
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
`

type Row = Record<string, unknown>

function toEpisode(row: Row): Episode {
  return {
    id: row['id'] as string,
    sessionId: row['session_id'] as string,
    createdAt: row['created_at'] as number,
    sceneSummary: row['scene_summary'] as string,
    entities: JSON.parse(row['entities'] as string) as string[],
    cueTags: JSON.parse(row['cue_tags'] as string) as string[],
    baseWeight: row['base_weight'] as number,
    emotionBias: row['emotion_bias'] as number,
    replayCount: row['replay_count'] as number,
    lastActivate: row['last_activate'] as number,
    status: row['status'] as Episode['status'],
    consolidated: row['consolidated'] === 1,
    globalConsolidated: row['global_consolidated'] === 1,
    fullContent: (row['full_content'] as string | null | undefined) ?? undefined,
    version: (row['version'] as number | undefined) ?? 1,
    supersedes: (row['supersedes'] as string | null | undefined) ?? null,
    worthRemembering: true,
  }
}

function toFact(row: Row): SemanticFact {
  return {
    id: row['id'] as string,
    sessionId: (row['session_id'] as string | undefined) ?? 'default',
    subject: row['subject'] as string,
    predicate: row['predicate'] as string,
    object: row['object'] as string,
    confidence: row['confidence'] as number,
    sourceEpisodes: JSON.parse(row['source_episodes'] as string) as string[],
    createdAt: row['created_at'] as number,
    updatedAt: row['updated_at'] as number,
  }
}

function toEdge(row: Row): Edge {
  return {
    sessionId: (row['session_id'] as string | undefined) ?? 'default',
    from: row['from_id'] as string,
    to: row['to_id'] as string,
    relation: row['relation'] as string,
    weight: row['weight'] as number,
    createdAt: row['created_at'] as number,
  }
}

function toAudit(row: Row): AuditEntry {
  return {
    id: row['id'] as string,
    episodeId: row['episode_id'] as string,
    version: row['version'] as number,
    action: row['action'] as AuditEntry['action'],
    content: row['content'] as string,
    createdAt: row['created_at'] as number,
  }
}

function toConflict(row: Row): Conflict {
  return {
    id: row['id'] as string,
    sessionId: (row['session_id'] as string | undefined) ?? 'default',
    factId: row['fact_id'] as string,
    subject: row['subject'] as string,
    predicate: row['predicate'] as string,
    existingObject: row['existing_object'] as string,
    proposedObject: row['proposed_object'] as string,
    existingConfidence: row['existing_confidence'] as number,
    proposedConfidence: row['proposed_confidence'] as number,
    status: row['status'] as Conflict['status'],
    resolution: (row['resolution'] as string | null | undefined) ?? null,
    createdAt: row['created_at'] as number,
    resolvedAt: (row['resolved_at'] as number | null | undefined) ?? null,
  }
}

export class MemoryDB {
  readonly db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(SCHEMA)
    // 兼容旧库：已有 episodes 表但没有 global_consolidated 列时补上
    try {
      this.db.exec('ALTER TABLE episodes ADD COLUMN global_consolidated INTEGER NOT NULL DEFAULT 0')
    } catch {
      // 列已存在，忽略
    }
    try {
      this.db.exec('ALTER TABLE episodes ADD COLUMN full_content TEXT')
    } catch {
      // 列已存在，忽略
    }
    this.migrateSessionIsolation()
  }

  /**
   * 会话隔离迁移：旧库的 edges/facts 没有 session_id，且 edges 主键不含会话。
   * SQLite 不能用 ALTER 改主键，所以重建表并把旧数据归到 'default' 会话。
   */
  private migrateSessionIsolation(): void {
    const edgeCols = this.db.prepare('PRAGMA table_info(edges)').all() as Array<{ name: string }>
    const hasSession = edgeCols.some(c => c.name === 'session_id')
    // 通过建表 SQL 判断主键是否已含 session_id（ALTER 加的列不在主键里）
    const tableSql = (this.db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='edges'",
    ).get() as { sql?: string } | undefined)?.sql ?? ''
    const pkHasSession = tableSql.includes('PRIMARY KEY (session_id')

    if (!hasSession || !pkHasSession) {
      // 旧结构：重建 edges 表，旧边归入 default 会话
      this.db.exec(`
        BEGIN;
        ALTER TABLE edges RENAME TO edges_old;
        CREATE TABLE edges (
          from_id TEXT NOT NULL,
          to_id TEXT NOT NULL,
          relation TEXT NOT NULL,
          weight REAL NOT NULL,
          created_at INTEGER NOT NULL,
          session_id TEXT NOT NULL DEFAULT 'default',
          PRIMARY KEY (session_id, from_id, to_id, relation)
        );
        INSERT INTO edges (from_id, to_id, relation, weight, created_at, session_id)
          SELECT from_id, to_id, relation, weight, created_at, 'default' FROM edges_old;
        DROP TABLE edges_old;
        CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id);
        CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id);
        COMMIT;
      `)
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_edges_session ON edges(session_id)')

    const factCols = this.db.prepare('PRAGMA table_info(facts)').all() as Array<{ name: string }>
    if (!factCols.some(c => c.name === 'session_id')) {
      this.db.exec("ALTER TABLE facts ADD COLUMN session_id TEXT NOT NULL DEFAULT 'default'")
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_facts_session ON facts(session_id)')
    const conflictCols = this.db.prepare('PRAGMA table_info(conflicts)').all() as Array<{ name: string }>
    if (!conflictCols.some(c => c.name === 'session_id')) {
      this.db.exec("ALTER TABLE conflicts ADD COLUMN session_id TEXT NOT NULL DEFAULT 'default'")
    }
  }

  close(): void {
    this.db.close()
  }

  insertEpisode(e: Episode): void {
    this.db.prepare(`
      INSERT INTO episodes (id, session_id, created_at, scene_summary, entities, cue_tags,
        base_weight, emotion_bias, replay_count, last_activate, status, consolidated,
        global_consolidated, version, supersedes, full_content)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      e.id, e.sessionId, e.createdAt, e.sceneSummary,
      JSON.stringify(e.entities), JSON.stringify(e.cueTags),
      e.baseWeight, e.emotionBias, e.replayCount, e.lastActivate, e.status,
      e.consolidated ? 1 : 0, e.globalConsolidated ? 1 : 0, e.version, e.supersedes,
      e.fullContent ?? null,
    )
    this.appendAudit(e.id, 1, 'created', JSON.stringify(e))
  }

  getEpisode(id: string): Episode | undefined {
    const row = this.db.prepare('SELECT * FROM episodes WHERE id = ?').get(id) as Row | undefined
    return row ? toEpisode(row) : undefined
  }

  updateEpisode(e: Episode): void {
    this.db.prepare(`
      UPDATE episodes SET scene_summary=?, entities=?, cue_tags=?, base_weight=?,
        emotion_bias=?, replay_count=?, last_activate=?, status=?, consolidated=?,
        global_consolidated=?, version=?, supersedes=?, full_content=?
      WHERE id = ?
    `).run(
      e.sceneSummary, JSON.stringify(e.entities), JSON.stringify(e.cueTags),
      e.baseWeight, e.emotionBias, e.replayCount, e.lastActivate, e.status,
      e.consolidated ? 1 : 0, e.globalConsolidated ? 1 : 0, e.version, e.supersedes,
      e.fullContent ?? null, e.id,
    )
  }

  allEpisodes(status?: Episode['status']): Episode[] {
    const rows = status
      ? this.db.prepare('SELECT * FROM episodes WHERE status = ?').all(status)
      : this.db.prepare('SELECT * FROM episodes').all()
    return (rows as Row[]).map(toEpisode)
  }

  /**
   * BM25F 检索：用 FTS5 的 bm25() 对多字段加权打分。
   * 权重：cue_tags 最高（LLM 归一化的检索线索），entities 次之，scene_summary 最低。
   * 中文用 unicode61 按字分词，故把标签拼成空格分隔的 token 串；调用方应传 LLM 抽好的标签。
   */
  queryByBM25(tags: string[], limit = 5): Episode[] {
    if (tags.length === 0) return []
    // FTS5 MATCH 语法：用 OR 连接各标签，每个标签加引号避免特殊字符解析问题
    const query = tags.map(t => `"${t.replace(/"/g, '""')}"`).join(' OR ')
    const sql = `
      SELECT e.*, bm25(episodes_fts, 1.0, 2.0, 3.0) AS score
      FROM episodes_fts
      JOIN episodes e ON e.rowid = episodes_fts.rowid
      WHERE episodes_fts MATCH ?
        AND e.status != 'cold'
        AND NOT EXISTS (SELECT 1 FROM episodes newer WHERE newer.supersedes = e.id)
      ORDER BY score
      LIMIT ?
    `
    const rows = this.db.prepare(sql).all(query, limit)
    return (rows as Row[]).map(toEpisode)
  }

  /** 标签检索：实体或线索标签命中，按 base_weight 降序。排除冷归档和被新版本取代的旧版本 */
  queryByTags(tags: string[], excludeStatus: Episode['status'] = 'cold'): Episode[] {
    if (tags.length === 0) return []
    const placeholders = tags.map(() => '?').join(',')
    const sql = `
      SELECT DISTINCT e.* FROM episodes e, json_each(e.cue_tags) cj, json_each(e.entities) ej
      WHERE (cj.value IN (${placeholders}) OR ej.value IN (${placeholders}))
        AND e.status != ?
        AND NOT EXISTS (SELECT 1 FROM episodes newer WHERE newer.supersedes = e.id)
      ORDER BY e.base_weight DESC
    `
    const rows = this.db.prepare(sql).all(...tags, ...tags, excludeStatus)
    return (rows as Row[]).map(toEpisode)
  }

  insertFact(f: SemanticFact): void {
    this.db.prepare(`
      INSERT INTO facts (id, session_id, subject, predicate, object, confidence, source_episodes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(f.id, f.sessionId, f.subject, f.predicate, f.object, f.confidence,
      JSON.stringify(f.sourceEpisodes), f.createdAt, f.updatedAt)
  }

  allFacts(sessionId?: string): SemanticFact[] {
    const rows = sessionId
      ? this.db.prepare('SELECT * FROM facts WHERE session_id = ? ORDER BY confidence DESC').all(sessionId)
      : this.db.prepare('SELECT * FROM facts ORDER BY confidence DESC').all()
    return (rows as Row[]).map(toFact)
  }

  upsertEdge(edge: Edge): void {
    this.db.prepare(`
      INSERT INTO edges (session_id, from_id, to_id, relation, weight, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id, from_id, to_id, relation) DO UPDATE SET weight = excluded.weight
    `).run(edge.sessionId, edge.from, edge.to, edge.relation, edge.weight, edge.createdAt)
  }

  neighbors(node: string, sessionId?: string): Edge[] {
    const rows = sessionId
      ? this.db.prepare('SELECT * FROM edges WHERE session_id = ? AND (from_id = ? OR to_id = ?)').all(sessionId, node, node)
      : this.db.prepare('SELECT * FROM edges WHERE from_id = ? OR to_id = ?').all(node, node)
    return (rows as Row[]).map(toEdge)
  }

  allEdges(sessionId?: string): Edge[] {
    const rows = sessionId
      ? this.db.prepare('SELECT * FROM edges WHERE session_id = ?').all(sessionId)
      : this.db.prepare('SELECT * FROM edges').all()
    return (rows as Row[]).map(toEdge)
  }

  appendAudit(episodeId: string, version: number, action: AuditEntry['action'], content: string): void {
    this.db.prepare(`
      INSERT INTO audit (id, episode_id, version, action, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), episodeId, version, action, content, Date.now())
  }

  auditFor(episodeId: string): AuditEntry[] {
    const rows = this.db.prepare('SELECT * FROM audit WHERE episode_id = ? ORDER BY version').all(episodeId)
    return (rows as Row[]).map(toAudit)
  }

  /** 查找同 subject+predicate 的已有事实（冲突检测用） */
  findFact(subject: string, predicate: string, sessionId?: string): SemanticFact | undefined {
    const row = (sessionId
      ? this.db.prepare(
          'SELECT * FROM facts WHERE subject = ? AND predicate = ? AND session_id = ? ORDER BY confidence DESC LIMIT 1',
        ).get(subject, predicate, sessionId)
      : this.db.prepare(
          'SELECT * FROM facts WHERE subject = ? AND predicate = ? ORDER BY confidence DESC LIMIT 1',
        ).get(subject, predicate)) as Row | undefined
    return row ? toFact(row) : undefined
  }

  /** 按三元组精确查找事实（多值关系判重用） */
  findFactByTriple(subject: string, predicate: string, object: string, sessionId?: string): SemanticFact | undefined {
    const row = (sessionId
      ? this.db.prepare(
          'SELECT * FROM facts WHERE subject = ? AND predicate = ? AND object = ? AND session_id = ? LIMIT 1',
        ).get(subject, predicate, object, sessionId)
      : this.db.prepare(
          'SELECT * FROM facts WHERE subject = ? AND predicate = ? AND object = ? LIMIT 1',
        ).get(subject, predicate, object)) as Row | undefined
    return row ? toFact(row) : undefined
  }

  updateFact(f: SemanticFact): void {
    this.db.prepare(`
      UPDATE facts SET object=?, confidence=?, source_episodes=?, updated_at=?
      WHERE id = ?
    `).run(f.object, f.confidence, JSON.stringify(f.sourceEpisodes), f.updatedAt, f.id)
  }

  insertConflict(c: Conflict): void {
    this.db.prepare(`
      INSERT INTO conflicts (id, session_id, fact_id, subject, predicate, existing_object, proposed_object,
        existing_confidence, proposed_confidence, status, resolution, created_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      c.id, c.sessionId, c.factId, c.subject, c.predicate, c.existingObject, c.proposedObject,
      c.existingConfidence, c.proposedConfidence, c.status, c.resolution,
      c.createdAt, c.resolvedAt,
    )
  }

  getConflict(id: string): Conflict | undefined {
    const row = this.db.prepare('SELECT * FROM conflicts WHERE id = ?').get(id) as Row | undefined
    return row ? toConflict(row) : undefined
  }

  listConflicts(status?: Conflict['status'], sessionId?: string): Conflict[] {
    const clauses: string[] = []
    const args: Array<string> = []
    if (status) { clauses.push('status = ?'); args.push(status) }
    if (sessionId) { clauses.push('session_id = ?'); args.push(sessionId) }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db.prepare(`SELECT * FROM conflicts ${where} ORDER BY created_at DESC`).all(...args)
    return (rows as Row[]).map(toConflict)
  }

  resolveConflict(id: string, resolution: string, status: Conflict['status']): void {
    this.db.prepare(`
      UPDATE conflicts SET status=?, resolution=?, resolved_at=? WHERE id = ?
    `).run(status, resolution, Date.now(), id)
  }
}
