import { DatabaseSync } from 'node:sqlite';
import type { Episode, SemanticFact, Edge, AuditEntry, Conflict } from './types.js';
export declare const SCHEMA = "\nCREATE TABLE IF NOT EXISTS episodes (\n  id TEXT PRIMARY KEY,\n  session_id TEXT NOT NULL,\n  created_at INTEGER NOT NULL,\n  scene_summary TEXT NOT NULL,\n  entities TEXT NOT NULL,\n  cue_tags TEXT NOT NULL,\n  base_weight REAL NOT NULL,\n  emotion_bias REAL NOT NULL,\n  replay_count INTEGER NOT NULL DEFAULT 0,\n  last_activate INTEGER NOT NULL,\n  status TEXT NOT NULL DEFAULT 'active',\n  consolidated INTEGER NOT NULL DEFAULT 0,\n  global_consolidated INTEGER NOT NULL DEFAULT 0,\n  version INTEGER NOT NULL DEFAULT 1,\n  supersedes TEXT,\n  full_content TEXT\n);\n\nCREATE TABLE IF NOT EXISTS facts (\n  id TEXT PRIMARY KEY,\n  session_id TEXT NOT NULL DEFAULT 'default',\n  subject TEXT NOT NULL,\n  predicate TEXT NOT NULL,\n  object TEXT NOT NULL,\n  confidence REAL NOT NULL,\n  source_episodes TEXT NOT NULL,\n  created_at INTEGER NOT NULL,\n  updated_at INTEGER NOT NULL\n);\n\nCREATE TABLE IF NOT EXISTS edges (\n  from_id TEXT NOT NULL,\n  to_id TEXT NOT NULL,\n  relation TEXT NOT NULL,\n  weight REAL NOT NULL,\n  created_at INTEGER NOT NULL,\n  session_id TEXT NOT NULL DEFAULT 'default',\n  PRIMARY KEY (session_id, from_id, to_id, relation)\n);\n\nCREATE TABLE IF NOT EXISTS audit (\n  id TEXT PRIMARY KEY,\n  episode_id TEXT NOT NULL,\n  version INTEGER NOT NULL,\n  action TEXT NOT NULL,\n  content TEXT NOT NULL,\n  created_at INTEGER NOT NULL\n);\n\nCREATE TABLE IF NOT EXISTS conflicts (\n  id TEXT PRIMARY KEY,\n  session_id TEXT NOT NULL DEFAULT 'default',\n  fact_id TEXT NOT NULL,\n  subject TEXT NOT NULL,\n  predicate TEXT NOT NULL,\n  existing_object TEXT NOT NULL,\n  proposed_object TEXT NOT NULL,\n  existing_confidence REAL NOT NULL,\n  proposed_confidence REAL NOT NULL,\n  status TEXT NOT NULL DEFAULT 'pending',\n  resolution TEXT,\n  created_at INTEGER NOT NULL,\n  resolved_at INTEGER\n);\n\nCREATE INDEX IF NOT EXISTS idx_episodes_session ON episodes(session_id);\nCREATE INDEX IF NOT EXISTS idx_episodes_status ON episodes(status);\nCREATE INDEX IF NOT EXISTS idx_episodes_weight ON episodes(base_weight);\nCREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id);\nCREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id);\n\nCREATE INDEX IF NOT EXISTS idx_audit_episode ON audit(episode_id);\nCREATE INDEX IF NOT EXISTS idx_conflicts_status ON conflicts(status);\nCREATE INDEX IF NOT EXISTS idx_facts_lookup ON facts(subject, predicate);\n\n-- FTS5 \u5168\u6587\u7D22\u5F15\uFF08\u5916\u90E8\u5185\u5BB9\u6A21\u5F0F\uFF09\uFF0C\u7528\u4E8E\u5019\u9009\u8BB0\u5FC6\u7684 BM25F \u68C0\u7D22\u3002\n-- scene_summary / entities / cue_tags \u5206\u522B\u4F5C\u4E3A\u72EC\u7ACB\u5217\uFF0C\u53EF\u7528 bm25() \u7684\u6743\u91CD\u53C2\u6570\u5B9E\u73B0 BM25F\u3002\nCREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(\n  scene_summary,\n  entities,\n  cue_tags,\n  content='episodes',\n  content_rowid='rowid'\n);\n\n-- \u540C\u6B65 trigger\uFF1AINSERT / UPDATE / DELETE \u65F6\u7EF4\u62A4 FTS \u7D22\u5F15\nCREATE TRIGGER IF NOT EXISTS episodes_ai AFTER INSERT ON episodes BEGIN\n  INSERT INTO episodes_fts(rowid, scene_summary, entities, cue_tags)\n  VALUES (new.rowid, new.scene_summary, new.entities, new.cue_tags);\nEND;\n\nCREATE TRIGGER IF NOT EXISTS episodes_ad AFTER DELETE ON episodes BEGIN\n  INSERT INTO episodes_fts(episodes_fts, rowid, scene_summary, entities, cue_tags)\n  VALUES ('delete', old.rowid, old.scene_summary, old.entities, old.cue_tags);\nEND;\n\nCREATE TRIGGER IF NOT EXISTS episodes_au AFTER UPDATE ON episodes BEGIN\n  INSERT INTO episodes_fts(episodes_fts, rowid, scene_summary, entities, cue_tags)\n  VALUES ('delete', old.rowid, old.scene_summary, old.entities, old.cue_tags);\n  INSERT INTO episodes_fts(rowid, scene_summary, entities, cue_tags)\n  VALUES (new.rowid, new.scene_summary, new.entities, new.cue_tags);\nEND;\n";
export declare class MemoryDB {
    readonly db: DatabaseSync;
    constructor(path: string);
    /**
     * 会话隔离迁移：旧库的 edges/facts 没有 session_id，且 edges 主键不含会话。
     * SQLite 不能用 ALTER 改主键，所以重建表并把旧数据归到 'default' 会话。
     */
    private migrateSessionIsolation;
    close(): void;
    insertEpisode(e: Episode): void;
    getEpisode(id: string): Episode | undefined;
    updateEpisode(e: Episode): void;
    allEpisodes(status?: Episode['status']): Episode[];
    /**
     * BM25F 检索：用 FTS5 的 bm25() 对多字段加权打分。
     * 权重：cue_tags 最高（LLM 归一化的检索线索），entities 次之，scene_summary 最低。
     * 中文用 unicode61 按字分词，故把标签拼成空格分隔的 token 串；调用方应传 LLM 抽好的标签。
     */
    queryByBM25(tags: string[], limit?: number): Episode[];
    /** 标签检索：实体或线索标签命中，按 base_weight 降序。排除冷归档和被新版本取代的旧版本 */
    queryByTags(tags: string[], excludeStatus?: Episode['status']): Episode[];
    insertFact(f: SemanticFact): void;
    allFacts(sessionId?: string): SemanticFact[];
    upsertEdge(edge: Edge): void;
    neighbors(node: string, sessionId?: string): Edge[];
    allEdges(sessionId?: string): Edge[];
    appendAudit(episodeId: string, version: number, action: AuditEntry['action'], content: string): void;
    auditFor(episodeId: string): AuditEntry[];
    /** 查找同 subject+predicate 的已有事实（冲突检测用） */
    findFact(subject: string, predicate: string, sessionId?: string): SemanticFact | undefined;
    /** 按三元组精确查找事实（多值关系判重用） */
    findFactByTriple(subject: string, predicate: string, object: string, sessionId?: string): SemanticFact | undefined;
    updateFact(f: SemanticFact): void;
    insertConflict(c: Conflict): void;
    getConflict(id: string): Conflict | undefined;
    listConflicts(status?: Conflict['status'], sessionId?: string): Conflict[];
    resolveConflict(id: string, resolution: string, status: Conflict['status']): void;
}
//# sourceMappingURL=db.d.ts.map