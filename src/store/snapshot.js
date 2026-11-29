// 快照：只记录存档锚点，不复制文件内容，也不存摘要。

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { newSnapshotId } from './fact.js';
import { nowIso } from '../score/rank.js';

const execFileAsync = promisify(execFile);

/** 读当前 git head / tree hash。
 *  @param {string} cwd 仓库工作目录
 *  @returns {Promise<{head_sha: string, tree_hash: string}>} 非仓库或 git 不可用时均为空串 */
export async function gitAnchors(cwd) {
  /** @param {string[]} args */
  const git = async (args) => {
    try {
      const { stdout } = await execFileAsync('git', args, {
        cwd,
        timeout: 4000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      });
      return String(stdout).trim();
    } catch {
      return '';
    }
  };
  const head = await git(['rev-parse', 'HEAD']);
  const tree = await git(['rev-parse', 'HEAD^{tree}']);
  return { head_sha: head, tree_hash: tree };
}

/** 写一条快照：label + 两个 git 锚点；summary 列写空串。
 *  @param {import('./db.js').MemoryDb} db
 *  @param {object} p
 *  @param {string} p.label 空白时落为「未命名」
 *  @param {string} [p.scope] 缺省 'project'
 *  @param {string} [p.projectRoot] 提供时用于读取 git 锚点
 *  @returns {Promise<{ok: true, id: string, head_sha: string, tree_hash: string, at: string}>} */
export async function writeSnapshot(db, p) {
  const anchors = p.projectRoot ? await gitAnchors(p.projectRoot) : { head_sha: '', tree_hash: '' };
  const id = newSnapshotId();
  const at = nowIso();
  // summary 为 NOT NULL 列，新写入统一为空串
  db.run(
    `INSERT INTO snapshot (id, scope, at, label, head_sha, tree_hash, summary)
     VALUES (?, ?, ?, ?, ?, ?, '')`,
    id,
    p.scope || 'project',
    at,
    String(p.label ?? '').trim() || '未命名',
    anchors.head_sha,
    anchors.tree_hash,
  );
  return { ok: true, id, head_sha: anchors.head_sha, tree_hash: anchors.tree_hash, at };
}

/** 最近一条快照（at、rowid 倒序）。
 *  @param {import('./db.js').MemoryDb} db
 *  @returns {{id: string, scope: string, at: string, label: string, head_sha: string, tree_hash: string, summary: string} | undefined} 无快照时为 undefined */
export function latestSnapshot(db) {
  return /** @type {any} */ (db.get(`SELECT * FROM snapshot ORDER BY at DESC, rowid DESC LIMIT 1`));
}

/** 最近 N 条快照（at、rowid 倒序）。
 *  @param {import('./db.js').MemoryDb} db
 *  @param {number} [limit] 缺省 10
 *  @returns {any[]} */
export function listSnapshots(db, limit = 10) {
  return db.all(`SELECT * FROM snapshot ORDER BY at DESC, rowid DESC LIMIT ?`, limit);
}
