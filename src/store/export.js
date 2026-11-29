// 导出：生成供人阅读、可进版本控制的只读 Markdown 视图。

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { EXPORT_DIR } from '../const.js';
import { nowIso } from '../score/rank.js';

const HEADER = '<!-- 自动生成，请勿手工编辑。修改请用 memory_write 工具或 /memory 命令。 -->';

/** 导出格式约定：kind → 文件名 + 中文标题；未列出的 kind 不单独成文件。 */
const KIND_FILES = [
  ['state', 'project-state.md', '进展'],
  ['decision', 'decisions.md', '决定'],
  ['pitfall', 'pitfalls.md', '踩过的坑'],
  ['pref', 'preferences.md', '偏好'],
  ['tech', 'techniques.md', '技巧'],
];

/** 渲染结论表格：列为「结论 / 证据 / 记录时间」，竖线转义，时间取日期部分。
 *  @param {any[]} rows
 *  @returns {string} 空集合输出 `_（空）_` 一行 */
function toTable(rows) {
  if (rows.length === 0) return '_（空）_\n';
  const lines = ['| 结论 | 证据 | 记录时间 |', '| --- | --- | --- |'];
  for (const r of rows) {
    const claim = String(r.claim).replace(/\|/g, '\\|');
    const ev = String(r.evidence).replace(/\|/g, '\\|');
    const at = String(r.created_at || '').slice(0, 10);
    lines.push(`| ${claim} | ${ev} | ${at} |`);
  }
  return `${lines.join('\n')}\n`;
}

/** 生成全部导出文件并落盘（先写 .tmp 再 rename）。
 *  目录 `<projectRoot>/.dsh/memory/<EXPORT_DIR>`：索引 MEMORY.md 加每个 kind 一个文件；
 *  只导出 status='active' 的事实，每次整体覆盖，手工修改不保留。
 *  @param {import('../store/db.js').MemoryDb} db
 *  @param {object} p
 *  @param {string} p.projectRoot
 *  @param {string} [p.scope] 不改变导出范围
 *  @returns {Promise<{ok: true, dir: string, files: string[], counts: Record<string, number>}>} files 为写出的文件名，counts 为各 kind 条数 */
export async function exportFacts(db, p) {
  const dir = join(p.projectRoot, '.dsh', 'memory', EXPORT_DIR);
  await mkdir(dir, { recursive: true });

  const rows = db.all(`SELECT * FROM fact WHERE status = 'active' ORDER BY kind, rowid DESC`);
  const files = [];
  const at = nowIso();

  const byKind = {};
  for (const r of rows) {
    (byKind[String(r.kind)] ??= []).push(r);
  }

  // 索引
  const indexLines = [HEADER, '', '# 记忆索引', '', `> 导出时间 ${at} · 共 ${rows.length} 条活跃结论`, ''];
  for (const [kind, file, label] of KIND_FILES) {
    const list = byKind[kind] ?? [];
    indexLines.push(`## ${label}（${list.length}）`, '');
    if (list.length === 0) indexLines.push('_（空）_');
    for (const r of list) indexLines.push(`- ${r.claim} — \`${r.id}\``);
    indexLines.push('');
  }
  await writeAtomic(join(dir, 'MEMORY.md'), `${indexLines.join('\n')}`);
  files.push('MEMORY.md');

  // 分 kind 文件
  for (const [kind, file, label] of KIND_FILES) {
    const list = byKind[kind] ?? [];
    const body = [HEADER, '', `# ${label}`, '', toTable(list)].join('\n');
    await writeAtomic(join(dir, file), body);
    files.push(file);
  }

  const counts = {};
  for (const [kind, list] of Object.entries(byKind)) counts[kind] = list.length;
  return { ok: true, dir, files, counts };
}

/** @param {string} path @param {string} text */
async function writeAtomic(path, text) {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, text, { encoding: 'utf8' });
  const { rename } = await import('node:fs/promises');
  await rename(tmp, path);
}
