// 建表 DDL 与迁移表；当前 schema 版本 3。

/**
 * 全量建表语句：新库一步建到当前版本。
 * fact 为三层树节点表：layer 取 L1/L2/L3，parent_id 为父节点（空串未归类），stale=1 表示摘要待重写；
 * status 取 active / superseded / archived，仅 active 参与召回与导出；
 * session_id 为写入来源会话，空串表示来源不明。
 * fact_fts / fact_tri 由增删改触发器同步，更新触发器仅覆盖 claim / subject / evidence。
 * snapshot.summary 仅为读取既有行保留，新写入恒为空串。
 */

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS fact (
  id           TEXT PRIMARY KEY,
  scope        TEXT NOT NULL,
  kind         TEXT NOT NULL,
  subject      TEXT NOT NULL DEFAULT '',
  claim        TEXT NOT NULL,
  evidence     TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'active',
  supersedes   TEXT NOT NULL DEFAULT '',
  confidence   REAL NOT NULL DEFAULT 0.6,
  hits         INTEGER NOT NULL DEFAULT 0,
  used         INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  verified_at  TEXT NOT NULL DEFAULT '',
  last_hit_at  TEXT NOT NULL DEFAULT '',
  layer        TEXT NOT NULL DEFAULT 'L3',
  parent_id    TEXT NOT NULL DEFAULT '',
  stale        INTEGER NOT NULL DEFAULT 0,
  session_id   TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS ix_fact_scope_status ON fact(scope, status, kind);
CREATE INDEX IF NOT EXISTS ix_fact_created ON fact(created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS fact_fts USING fts5(
  claim, subject, evidence,
  content='fact', content_rowid='rowid',
  tokenize="unicode61 remove_diacritics 2"
);
CREATE VIRTUAL TABLE IF NOT EXISTS fact_tri USING fts5(
  claim,
  content='fact', content_rowid='rowid',
  tokenize="trigram"
);

CREATE TRIGGER IF NOT EXISTS fact_ai AFTER INSERT ON fact BEGIN
  INSERT INTO fact_fts(rowid, claim, subject, evidence)
    VALUES (new.rowid, new.claim, new.subject, new.evidence);
  INSERT INTO fact_tri(rowid, claim) VALUES (new.rowid, new.claim);
END;

CREATE TRIGGER IF NOT EXISTS fact_ad AFTER DELETE ON fact BEGIN
  INSERT INTO fact_fts(fact_fts, rowid, claim, subject, evidence)
    VALUES ('delete', old.rowid, old.claim, old.subject, old.evidence);
  INSERT INTO fact_tri(fact_tri, rowid, claim) VALUES ('delete', old.rowid, old.claim);
END;

CREATE TRIGGER IF NOT EXISTS fact_au AFTER UPDATE OF claim, subject, evidence ON fact BEGIN
  INSERT INTO fact_fts(fact_fts, rowid, claim, subject, evidence)
    VALUES ('delete', old.rowid, old.claim, old.subject, old.evidence);
  INSERT INTO fact_fts(rowid, claim, subject, evidence)
    VALUES (new.rowid, new.claim, new.subject, new.evidence);
  INSERT INTO fact_tri(fact_tri, rowid, claim) VALUES ('delete', old.rowid, old.claim);
  INSERT INTO fact_tri(rowid, claim) VALUES (new.rowid, new.claim);
END;

CREATE TABLE IF NOT EXISTS snapshot (
  id         TEXT PRIMARY KEY,
  scope      TEXT NOT NULL,
  at         TEXT NOT NULL,
  label      TEXT NOT NULL,
  head_sha   TEXT NOT NULL DEFAULT '',
  tree_hash  TEXT NOT NULL DEFAULT '',
  summary    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_snapshot_at ON snapshot(at DESC);

CREATE TABLE IF NOT EXISTS feedback (
  fact_id TEXT NOT NULL,
  at      TEXT NOT NULL,
  signal  TEXT NOT NULL,
  note    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_feedback_fact ON feedback(fact_id);

CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

/** v1 建表语句：无 layer / parent_id / stale，带 ux_fact_subject 唯一约束；升到 v2 前先建出此形状。 */
const V1_SQL = `
CREATE TABLE IF NOT EXISTS fact (
  id           TEXT PRIMARY KEY,
  scope        TEXT NOT NULL,
  kind         TEXT NOT NULL,
  subject      TEXT NOT NULL DEFAULT '',
  claim        TEXT NOT NULL,
  evidence     TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'active',
  supersedes   TEXT NOT NULL DEFAULT '',
  confidence   REAL NOT NULL DEFAULT 0.6,
  hits         INTEGER NOT NULL DEFAULT 0,
  used         INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  verified_at  TEXT NOT NULL DEFAULT '',
  last_hit_at  TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_fact_subject
  ON fact(scope, subject) WHERE status = 'active' AND subject <> '';
CREATE INDEX IF NOT EXISTS ix_fact_scope_status ON fact(scope, status, kind);
CREATE INDEX IF NOT EXISTS ix_fact_created ON fact(created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS fact_fts USING fts5(
  claim, subject, evidence,
  content='fact', content_rowid='rowid',
  tokenize="unicode61 remove_diacritics 2"
);
CREATE VIRTUAL TABLE IF NOT EXISTS fact_tri USING fts5(
  claim,
  content='fact', content_rowid='rowid',
  tokenize="trigram"
);

CREATE TRIGGER IF NOT EXISTS fact_ai AFTER INSERT ON fact BEGIN
  INSERT INTO fact_fts(rowid, claim, subject, evidence)
    VALUES (new.rowid, new.claim, new.subject, new.evidence);
  INSERT INTO fact_tri(rowid, claim) VALUES (new.rowid, new.claim);
END;

CREATE TRIGGER IF NOT EXISTS fact_ad AFTER DELETE ON fact BEGIN
  INSERT INTO fact_fts(fact_fts, rowid, claim, subject, evidence)
    VALUES ('delete', old.rowid, old.claim, old.subject, old.evidence);
  INSERT INTO fact_tri(fact_tri, rowid, claim) VALUES ('delete', old.rowid, old.claim);
END;

CREATE TRIGGER IF NOT EXISTS fact_au AFTER UPDATE OF claim, subject, evidence ON fact BEGIN
  INSERT INTO fact_fts(fact_fts, rowid, claim, subject, evidence)
    VALUES ('delete', old.rowid, old.claim, old.subject, old.evidence);
  INSERT INTO fact_fts(rowid, claim, subject, evidence)
    VALUES (new.rowid, new.claim, new.subject, new.evidence);
  INSERT INTO fact_tri(fact_tri, rowid, claim) VALUES ('delete', old.rowid, old.claim);
  INSERT INTO fact_tri(rowid, claim) VALUES (new.rowid, new.claim);
END;

CREATE TABLE IF NOT EXISTS snapshot (
  id         TEXT PRIMARY KEY,
  scope      TEXT NOT NULL,
  at         TEXT NOT NULL,
  label      TEXT NOT NULL,
  head_sha   TEXT NOT NULL DEFAULT '',
  tree_hash  TEXT NOT NULL DEFAULT '',
  summary    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_snapshot_at ON snapshot(at DESC);

CREATE TABLE IF NOT EXISTS feedback (
  fact_id TEXT NOT NULL,
  at      TEXT NOT NULL,
  signal  TEXT NOT NULL,
  note    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_feedback_fact ON feedback(fact_id);

CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

/** v2 索引：分层查询、父节点查询、同 scope 内 L1 claim 唯一（仅 active）。 */
const V2_INDEXES = `
CREATE INDEX IF NOT EXISTS ix_fact_layer  ON fact(scope, layer, status);
CREATE INDEX IF NOT EXISTS ix_fact_parent ON fact(parent_id) WHERE parent_id <> '';
CREATE UNIQUE INDEX IF NOT EXISTS ux_fact_l1_title
  ON fact(scope, claim) WHERE layer = 'L1' AND status = 'active';
`;

/** v3 索引：按会话回溯条目来源。 */
const V3_INDEXES = `
CREATE INDEX IF NOT EXISTS ix_fact_session ON fact(session_id) WHERE session_id <> '';
`;
/** 迁移表：version 为目标版本，up 为升到该版本的动作；每步独立事务，失败回滚且 meta 不前进。 */
export const MIGRATIONS = [
  {
    version: 1,
    up(db) {
      db.exec(V1_SQL);
    },
  },
  {
    version: 2,
    up(db) {
      db.exec(`
        ALTER TABLE fact ADD COLUMN layer     TEXT NOT NULL DEFAULT 'L3';
        ALTER TABLE fact ADD COLUMN parent_id TEXT NOT NULL DEFAULT '';
        ALTER TABLE fact ADD COLUMN stale     INTEGER NOT NULL DEFAULT 0;
      `);
      db.exec(`DROP INDEX IF EXISTS ux_fact_subject`);
      db.exec(V2_INDEXES);
    },
  },
  {
    version: 3,
    up(db) {
      db.exec(`ALTER TABLE fact ADD COLUMN session_id TEXT NOT NULL DEFAULT '';`);
      db.exec(V3_INDEXES);
    },
  },
];

/** 额外导出 v1 建表语句与 v2/v3 索引片段。 */
export { V1_SQL, V2_INDEXES, V3_INDEXES };