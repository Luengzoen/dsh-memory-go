// 路径解析：$DSH_HOME、项目根、三个 scope 的库落点、人格目录。

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { DB_FILE, GLOBAL_DB_REL, PERSONA_DIR_REL } from '../const.js';

/**
 * 解析 $DSH_HOME：env.DSH_HOME 非空则取其 resolve 结果，否则 ~/.dsh。
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {string}
 */
export function resolveDshHome(env = process.env) {
  const fromEnv = env.DSH_HOME;
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return resolve(fromEnv.trim());
  return join(homedir(), '.dsh');
}

/**
 * 从 startDir 逐级向上找最近的含 .git 的目录；找不到返回 startDir 本身。
 * 纯文件系统判断，不调用 git。
 *
 * @param {string} startDir
 * @returns {string}
 */
export function findProjectRoot(startDir) {
  let dir = resolve(startDir || process.cwd());
  const seen = new Set();
  while (!seen.has(dir)) {
    seen.add(dir);
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(startDir || process.cwd());
}

/**
 * projectRoot：最近含 .git 的祖先目录；无 .git 时用 startDir 本身。
 *
 * @param {string} startDir 会话 cwd
 * @returns {string}
 */
export function resolveProjectRoot(startDir) {
  return findProjectRoot(startDir);
}

/**
 * 从 DSH 工作区列表中挑出当前项目。纯函数，不访问文件系统。
 *
 * 优先级：
 *   1. 有持久化选择且仍在工作区里 → 用它
 *   2. 没选过，或选中的已移出工作区 → 工作区第一个
 *   3. 工作区为空 → root 为空串
 *
 * 「已移出工作区」指 id 不在列表里，或路径不在列表里。
 *
 * @param {{id?: string, path: string, title?: string}[]} workspaces 工作区列表（持久顺序）
 * @param {{id?: string, path?: string}} [selected] 持久化的选择
 * @returns {{root: string, workspace: {id?: string, path: string, title?: string} | null, reason: string}}
 */
export function pickWorkspaceProject(workspaces, selected) {
  const list = Array.isArray(workspaces)
    ? workspaces.filter((w) => w && typeof w.path === 'string' && w.path.trim() !== '')
    : [];

  if (list.length === 0) {
    return { root: '', workspace: null, reason: 'empty-workspace' };
  }

  const wantId = typeof selected?.id === 'string' ? selected.id.trim() : '';
  const rawPath = typeof selected?.path === 'string' ? selected.path.trim() : '';
  const wantPath = rawPath === '' ? '' : resolve(rawPath);
  const hasSelection = wantId !== '' || wantPath !== '';

  if (hasSelection) {
    const byId = wantId !== '' ? list.find((w) => w.id === wantId) : undefined;
    const byPath = wantPath !== '' ? list.find((w) => samePath(w.path, wantPath)) : undefined;
    const hit = byId ?? byPath;
    if (hit) return { root: resolve(hit.path), workspace: hit, reason: 'selected' };
    const first = list[0];
    return { root: resolve(first.path), workspace: first, reason: 'selected-missing' };
  }

  const first = list[0];
  return { root: resolve(first.path), workspace: first, reason: 'initial-default' };
}

/**
 * 路径相等判定：Windows 上大小写不敏感，斜杠方向不敏感，尾斜杠不敏感。
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function samePath(a, b) {
  const norm = (s) =>
    resolve(String(s))
      .replace(/[\\/]+$/, '')
      .replace(/\\/g, '/');
  const na = norm(a);
  const nb = norm(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/**
 * 三个 scope 的库文件落点。
 *
 * @param {object} p
 * @param {string} p.dshHome
 * @param {string} p.projectRoot
 * @returns {{global: string, project: string, local: string}}
 */
export function resolveDbPaths({ dshHome, projectRoot }) {
  const memoryDir = join(projectRoot, '.dsh', 'memory');
  return {
    global: join(dshHome, ...GLOBAL_DB_REL),
    project: join(memoryDir, DB_FILE.project),
    local: join(memoryDir, DB_FILE.local),
  };
}

/**
 * 人格目录的绝对路径。
 *
 * @param {string} dshHome
 * @returns {string}
 */
export function resolvePersonaDir(dshHome) {
  return join(dshHome, ...PERSONA_DIR_REL);
}

/**
 * 判断 evidence 是否为「文件指针」形态：只认相对/绝对路径；session:… 与自由文本不算。
 *
 * @param {string} evidence
 * @returns {string|null} 去掉 #L… 后缀的路径；不是文件指针时返回 null
 */
export function evidencePathOf(evidence) {
  if (typeof evidence !== 'string') return null;
  const text = evidence.trim();
  if (text === '') return null;
  if (/^session:/i.test(text)) return null;
  // 形态：可选路径 + 可选 #L12 或 #L12-L30
  const m = /^([^\s#]+?)(?:#L\d+(?:-L?\d+)?)?$/.exec(text);
  if (!m) return null;
  const p = m[1];
  const looksLikePath =
    isAbsolute(p) ||
    p.startsWith('./') ||
    p.startsWith('../') ||
    /[\\/]/.test(p) ||
    /\.[A-Za-z0-9]{1,8}$/.test(p);
  return looksLikePath ? p : null;
}
