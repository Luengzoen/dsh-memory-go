// 项目选择的持久化：$DSH_HOME/memory/selection.json
// 形态：{ "id": "…", "path": "D:\\…", "updatedAt": "ISO" }
// 属缓存性状态：文件缺失或损坏时按「未选择」处理，读取不抛错。

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * @param {string} dshHome
 * @returns {string}
 */
export function selectionPath(dshHome) {
  return join(dshHome, 'memory', 'selection.json');
}

/**
 * 读持久化的项目选择；读不到或格式不对时返回空选择，不抛错。
 *
 * @param {string} dshHome
 * @returns {Promise<{id: string, path: string}>}
 */
export async function readSelection(dshHome) {
  const empty = { id: '', path: '' };
  try {
    const raw = await readFile(selectionPath(dshHome), 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return empty;
    return {
      id: typeof data.id === 'string' ? data.id : '',
      path: typeof data.path === 'string' ? data.path : '',
    };
  } catch {
    return empty;
  }
}

/**
 * 写持久化的项目选择（原子写：*.tmp → rename）。
 *
 * @param {string} dshHome
 * @param {{id?: string, path: string}} sel
 * @returns {Promise<{ok: boolean, path?: string, message?: string}>}
 */
export async function writeSelection(dshHome, sel) {
  const target = selectionPath(dshHome);
  try {
    await mkdir(dirname(target), { recursive: true });
    const payload = JSON.stringify(
      {
        id: typeof sel?.id === 'string' ? sel.id : '',
        path: typeof sel?.path === 'string' ? sel.path : '',
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    );
    const tmp = `${target}.tmp`;
    await writeFile(tmp, payload, { encoding: 'utf8' });
    await rename(tmp, target);
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
