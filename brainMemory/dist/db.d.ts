import { DatabaseSync } from 'node:sqlite';
import type { Episode, SemanticFact, Edge, AuditEntry, Conflict } from './types.js';
export declare const SCHEMA = "\nCREATE TABLE IF NOT EXISTS episodes (\n  id TEXT PRIMARY KEY,\n  session_id TEXT NOT NULL,\n  created_at INTEGER NOT NULL,\n  scene_summary TEXT NOT NULL,\n  entities TEXT NOT NULL,\n  cue_tags TEXT NOT NULL,\n  base_weight REAL NOT NULL,\n  emotion_bias REAL NOT NULL,\n  replay_count INTEGER NOT NULL DEFAULT 0,\n  last_activate INTEGER NOT NULL,\n  status TEXT NOT NULL DEFAULT 'active',\n  consolidated INTEGER NOT NULL DEFAULT 0,\n  version INTEGER NOT NULL DEFAULT 1,\n  supersedes TEXT\n);\n\nCREATE TABLE IF NOT EXISTS facts (\n  id TEXT PRIMARY KEY,\n  subject TEXT NOT NULL,\n  predicate TEXT NOT NULL,\n  object TEXT NOT NULL,\n  confidence REAL NOT NULL,\n  source_episodes TEXT NOT NULL,\n  created_at INTEGER NOT NULL,\n  updated_at INTEGER NOT NULL\n);\n\nCREATE TABLE IF NOT EXISTS edges (\n  from_id TEXT NOT NULL,\n  to_id TEXT NOT NULL,\n  relation TEXT NOT NULL,\n  weight REAL NOT NULL,\n  created_at INTEGER NOT NULL,\n  PRIMARY KEY (from_id, to_id, relation)\n);\n\nCREATE TABLE IF NOT EXISTS audit (\n  id TEXT PRIMARY KEY,\n  episode_id TEXT NOT NULL,\n  version INTEGER NOT NULL,\n  action TEXT NOT NULL,\n  content TEXT NOT NULL,\n  created_at INTEGER NOT NULL\n);\n\nCREATE TABLE IF NOT EXISTS conflicts (\n  id TEXT PRIMARY KEY,\n  fact_id TEXT NOT NULL,\n  subject TEXT NOT NULL,\n  predicate TEXT NOT NULL,\n  existing_object TEXT NOT NULL,\n  proposed_object TEXT NOT NULL,\n  existing_confidence REAL NOT NULL,\n  proposed_confidence REAL NOT NULL,\n  status TEXT NOT NULL DEFAULT 'pending',\n  resolution TEXT,\n  created_at INTEGER NOT NULL,\n  resolved_at INTEGER\n);\n\nCREATE INDEX IF NOT EXISTS idx_episodes_session ON episodes(session_id);\nCREATE INDEX IF NOT EXISTS idx_episodes_status ON episodes(status);\nCREATE INDEX IF NOT EXISTS idx_episodes_weight ON episodes(base_weight);\nCREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id);\nCREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id);\nCREATE INDEX IF NOT EXISTS idx_audit_episode ON audit(episode_id);\nCREATE INDEX IF NOT EXISTS idx_conflicts_status ON conflicts(status);\nCREATE INDEX IF NOT EXISTS idx_facts_lookup ON facts(subject, predicate);\n";
export declare class MemoryDB {
    readonly db: DatabaseSync;
    constructor(path: string);
    close(): void;
    insertEpisode(e: Episode): void;
    getEpisode(id: string): Episode | undefined;
    updateEpisode(e: Episode): void;
    allEpisodes(status?: Episode['status']): Episode[];
    /** 标签检索：实体或线索标签命中，按 base_weight 降序。排除冷归档和被新版本取代的旧版本 */
    queryByTags(tags: string[], excludeStatus?: Episode['status']): Episode[];
    insertFact(f: SemanticFact): void;
    allFacts(): SemanticFact[];
    upsertEdge(edge: Edge): void;
    neighbors(node: string): Edge[];
    allEdges(): Edge[];
    appendAudit(episodeId: string, version: number, action: AuditEntry['action'], content: string): void;
    auditFor(episodeId: string): AuditEntry[];
    /** 查找同 subject+predicate 的已有事实（冲突检测用） */
    findFact(subject: string, predicate: string): SemanticFact | undefined;
    updateFact(f: SemanticFact): void;
    insertConflict(c: Conflict): void;
    getConflict(id: string): Conflict | undefined;
    listConflicts(status?: Conflict['status']): Conflict[];
    resolveConflict(id: string, resolution: string, status: Conflict['status']): void;
}
//# sourceMappingURL=db.d.ts.map