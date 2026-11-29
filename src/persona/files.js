// SOUL / IDENTITY / USER 三份人格文件的读写：$DSH_HOME/persona/{SOUL,IDENTITY,USER}.md。
// 单文件上限 PERSONA_FILE_MAX（8 KiB）；原子写（*.tmp → rename），UTF-8 无 BOM、LF。
// 三份文件始终存在，空文件即空串；「恢复为空」是写入空文本，不删文件。

import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { PERSONA_FILES, PERSONA_FILE_MAX } from '../const.js';

/**
 * @param {string} dir 人格目录
 * @param {'SOUL'|'IDENTITY'|'USER'} key
 * @returns {string}
 */
export function personaPath(dir, key) {
  const entry = PERSONA_FILES.find((f) => f.key === key);
  if (!entry) throw new Error(`未知人格文件 ${key}`);
  return join(dir, entry.file);
}

/**
 * 确保人格目录与三个空文件存在。已存在的不动。
 *
 * @param {string} dir
 * @returns {Promise<{created: string[], existed: string[]}>}
 */
export async function ensurePersonaFiles(dir) {
  await mkdir(dir, { recursive: true });
  /** @type {string[]} */
  const created = [];
  /** @type {string[]} */
  const existed = [];
  for (const { key } of PERSONA_FILES) {
    const p = personaPath(dir, key);
    try {
      const st = await stat(p);
      if (st.isFile()) {
        existed.push(key);
        continue;
      }
      throw new Error(`${p} 存在但不是普通文件`);
    } catch (err) {
      if (err && /** @type {any} */ (err).code === 'ENOENT') {
        // 'wx'：已存在则失败，不覆盖
        const fh = await open(p, 'wx');
        await fh.close();
        created.push(key);
        continue;
      }
      throw err;
    }
  }
  return { created, existed };
}

/**
 * 读三份文件；缺失的先补建，内容按空串处理。
 *
 * @param {string} dir
 * @returns {Promise<Record<'SOUL'|'IDENTITY'|'USER', string>>}
 */
export async function readPersona(dir) {
  await ensurePersonaFiles(dir);
  /** @type {Record<string, string>} */
  const out = {};
  for (const { key } of PERSONA_FILES) {
    const raw = await readFile(personaPath(dir, key), 'utf8');
    out[key] = raw;
  }
  return /** @type {any} */ (out);
}

/**
 * 原子写：`*.tmp` → rename；CRLF 归一到 LF。超过 PERSONA_FILE_MAX 抛 E_PERSONA_TOO_LARGE。
 *
 * @param {string} dir
 * @param {'SOUL'|'IDENTITY'|'USER'} key
 * @param {string} text
 * @returns {Promise<{ok: true, bytes: number, bytesUnicode: number}>}
 */
export async function writePersona(dir, key, text) {
  await mkdir(dir, { recursive: true });
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  const bytes = Buffer.byteLength(normalized, 'utf8');
  if (bytes > PERSONA_FILE_MAX) {
    const err = new Error(
      `${key}.md 有 ${bytes} 字节，超过单文件 ${PERSONA_FILE_MAX} 字节上限；先删几行再保存`,
    );
    /** @type {any} */ (err).code = 'E_PERSONA_TOO_LARGE';
    /** @type {any} */ (err).bytes = bytes;
    throw err;
  }
  const target = personaPath(dir, key);
  const tmp = `${target}.tmp`;
  await writeFile(tmp, normalized, { encoding: 'utf8' });
  await rename(tmp, target);
  return { ok: true, bytes, bytesUnicode: Array.from(normalized).length };
}

/**
 * 「恢复为空」：写空文本，保留文件。
 *
 * @param {string} dir
 * @param {'SOUL'|'IDENTITY'|'USER'} key
 * @returns {Promise<{ok: true}>}
 */
export async function clearPersona(dir, key) {
  await writePersona(dir, key, '');
  return { ok: true };
}

/**
 * 三份文件的字符数、字节数与是否存在。
 *
 * @param {string} dir
 * @returns {Promise<Record<string, {chars: number, bytes: number, exists: boolean}>>}
 */
export async function personaStats(dir) {
  /** @type {Record<string, {chars: number, bytes: number, exists: boolean}>} */
  const out = {};
  for (const { key } of PERSONA_FILES) {
    const p = personaPath(dir, key);
    try {
      const raw = await readFile(p, 'utf8');
      out[key] = {
        chars: Array.from(raw).length,
        bytes: Buffer.byteLength(raw, 'utf8'),
        exists: true,
      };
    } catch (err) {
      if (err && /** @type {any} */ (err).code === 'ENOENT') {
        out[key] = { chars: 0, bytes: 0, exists: false };
        continue;
      }
      throw err;
    }
  }
  return out;
}

/**
 * 把一条建议追加到人格文件末尾（人点「采用」时调用）。
 * 约束：建议条 ≤3 行、≤120 字，结果不得超过 PERSONA_FILE_MAX。
 *
 * @param {string} dir
 * @param {'SOUL'|'IDENTITY'|'USER'} key
 * @param {string} suggestion ≤3 行、≤120 字
 * @returns {Promise<{ok: true, appended: boolean, chars: number} | {ok: false, code: string, message: string}>}
 */
export async function appendPersonaLine(dir, key, suggestion) {
  const text = String(suggestion ?? '')
    .replace(/\r\n?/g, '\n')
    .trim();
  const chars = Array.from(text).length;
  if (chars === 0) return { ok: false, code: 'E_EMPTY', message: '建议条是空的' };
  if (chars > 120) return { ok: false, code: 'E_TOO_LONG', message: `建议条 ${chars} 字，超过 120 字` };
  if (text.split('\n').length > 3) {
    return { ok: false, code: 'E_TOO_LONG', message: '建议条最多 3 行' };
  }
  const current = (await readPersona(dir, key))[key] ?? '';
  const next = current.trim() === '' ? `${text}\n` : `${current.replace(/\n*$/, '')}\n${text}\n`;
  if (Buffer.byteLength(next, 'utf8') > PERSONA_FILE_MAX) {
    return {
      ok: false,
      code: 'E_PERSONA_TOO_LARGE',
      message: '文件会超过 8 KiB；先自己删几行再采用',
    };
  }
  const res = await writePersona(dir, key, next);
  return { ok: true, appended: true, chars: res.bytesUnicode };
}

/**
 * 模型写入人格的唯一入口（`persona_write` 工具走这里）。与 `appendPersonaLine` 的区别：
 * 此路径必须带 evidence，且按同一 evidence 可再次定位并修订。
 *
 * 格式固定：
 *
 *   ```
 *   ## 小标题
 *   一条要求本身：以后该怎么做。
 *   <!-- why: 用户原话：… -->
 *   ```
 *
 * 一条 = 一个 `## 小标题` + 正文 + 一行 `<!-- why: … -->`。
 * 同一 evidence 再写一次视为修订（原地替换正文），不新增段落。
 *
 * @param {string} dir
 * @param {'SOUL'|'IDENTITY'|'USER'} key
 * @param {object} p
 * @param {string} p.title 小标题（≤24 字，不能含换行与 `#`）
 * @param {string} p.rule 正文规则（≤200 字，1–3 行）
 * @param {string} p.evidence 来源（必填：用户原话 / 观察依据）
 * @returns {Promise<
 *   {ok: true, action: 'added'|'revised', key: string, title: string, bytes: number} |
 *   {ok: false, code: string, message: string, hint?: string}
 * >}
 */
export async function writePersonaEntry(dir, key, p) {
  if (!PERSONA_FILES.some((f) => f.key === key)) {
    return {
      ok: false,
      code: 'E_PERSONA_KEY',
      message: `没有 ${key} 这份人格文件`,
      hint: 'key ∈ SOUL / IDENTITY / USER',
    };
  }

  const title = String(p.title ?? '')
    .replace(/[\r\n#]+/g, ' ')
    .trim();
  const rule = String(p.rule ?? '')
    .replace(/\r\n?/g, '\n')
    .trim();
  const evidence = String(p.evidence ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim();

  if (title === '') {
    return { ok: false, code: 'E_PERSONA_SHAPE', message: 'title 是空的', hint: '给这一条起个小标题，例如「称呼」' };
  }
  if (Array.from(title).length > 24) {
    return { ok: false, code: 'E_PERSONA_SHAPE', message: `title 有 ${Array.from(title).length} 字，超过 24 字上限`, hint: '小标题要短' };
  }
  if (rule === '') {
    return { ok: false, code: 'E_PERSONA_SHAPE', message: 'rule 是空的', hint: '写这一条要求本身：它要你以后怎么做' };
  }
  if (Array.from(rule).length > 200) {
    return {
      ok: false,
      code: 'E_PERSONA_SHAPE',
      message: `rule 有 ${Array.from(rule).length} 字，超过 200 字上限`,
      hint: '人格越短越管用；把次要的细节放进案由（evidence）',
    };
  }
  if (rule.split('\n').length > 3) {
    return { ok: false, code: 'E_PERSONA_SHAPE', message: 'rule 最多 3 行', hint: '压成 1–3 行' };
  }
  if (evidence === '') {
    return {
      ok: false,
      code: 'E_PERSONA_NO_EVIDENCE',
      message: 'evidence 是空的',
      hint: '人格条目必须能追溯到"哪句话推出来的"；写「用户原话：…」或具体观察依据',
    };
  }

  const current = (await readPersona(dir, key))[key] ?? '';
  const blocks = splitPersonaBlocks(current);
  const marker = `<!-- why: ${evidence} -->`;

  const existingIndex = blocks.findIndex((b) => b.evidence === evidence);
  /** @type {'added'|'revised'} */
  let action = 'added';
  const body = `## ${title}\n${rule}\n${marker}`;
  if (existingIndex >= 0) {
    blocks[existingIndex] = { title, body: rule, evidence };
    action = 'revised';
  } else {
    blocks.push({ title, body: rule, evidence });
  }

  const next = serializePersonaBlocks(blocks);
  const bytes = Buffer.byteLength(next, 'utf8');
  if (bytes > PERSONA_FILE_MAX) {
    return {
      ok: false,
      code: 'E_PERSONA_TOO_LARGE',
      message: `${key}.md 会变成 ${bytes} 字节，超过单文件 ${PERSONA_FILE_MAX} 字节上限`,
      hint: '人格不是库，装不下就说明这条该进 memory_write；或者先自己删几条过时的',
    };
  }

  await writePersona(dir, key, next);
  return { ok: true, action, key, title, bytes };
}

/**
 * 把人格文件切成「一条一块」：一个 `## 标题` 到下一个 `## 标题` 之前为一块。
 * 无 `##` 的自由段落保留为 raw，序列化时写回文件开头。
 *
 * @param {string} text
 * @returns {{kind: 'raw', text: string} | {kind: 'entry', title: string, body: string, evidence: string}[]}
 */
function splitPersonaBlocks(text) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  /** @type {any[]} */
  const out = [];
  const lines = src.split('\n');
  /** @type {string[]} */
  let pendingRaw = [];
  /** @type {string[]|null} */
  let current = null;

  const flushRaw = () => {
    const raw = pendingRaw.join('\n').trim();
    if (raw !== '') out.push({ kind: 'raw', text: raw });
    pendingRaw = [];
  };

  const flushEntry = () => {
    if (current === null) return;
    const block = current.join('\n').trim();
    current = null;
    if (block === '') return;
    const m = /^##\s+(.+)$/.exec(block.split('\n')[0]);
    if (!m) {
      out.push({ kind: 'raw', text: block });
      return;
    }
    const rest = block.split('\n').slice(1).join('\n');
    const why = /<!--\s*why:\s*(.*?)\s*-->/s.exec(rest);
    const body = rest.replace(/<!--\s*why:[\s\S]*?-->/, '').trim();
    out.push({
      kind: 'entry',
      title: m[1].trim(),
      body,
      evidence: why ? why[1].trim() : '',
    });
  };

  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      flushRaw();
      flushEntry();
      current = [line];
      continue;
    }
    if (current !== null) current.push(line);
    else pendingRaw.push(line);
  }
  flushEntry();
  flushRaw();
  return out;
}

/**
 * @param {any[]} blocks
 * @returns {string}
 */
function serializePersonaBlocks(blocks) {
  /** @type {string[]} */
  const parts = [];
  for (const b of blocks) {
    if (b.kind === 'raw') {
      parts.push(b.text);
      continue;
    }
    const why = b.evidence ? `\n<!-- why: ${b.evidence} -->` : '';
    parts.push(`## ${b.title}\n${b.body}${why}`);
  }
  return parts.length === 0 ? '' : `${parts.join('\n\n')}\n`;
}

/**
 * 列出人格文件里已有的条目。
 *
 * @param {string} dir
 * @param {'SOUL'|'IDENTITY'|'USER'} key
 * @returns {Promise<{title: string, body: string, evidence: string}[]>}
 */
export async function listPersonaEntries(dir, key) {
  const text = (await readPersona(dir, key))[key] ?? '';
  return splitPersonaBlocks(text)
    .filter((b) => b.kind === 'entry')
    .map((b) => ({ title: b.title, body: b.body, evidence: b.evidence }));
}


/**
 * 清理人格目录下残留的 `*.tmp`，返回被删除的文件名。
 *
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
export async function sweepTmp(dir) {
  const { readdir } = await import('node:fs/promises');
  /** @type {string[]} */
  const removed = [];
  let names = [];
  try {
    names = await readdir(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (!name.endsWith('.tmp')) continue;
    try {
      await unlink(join(dir, name));
      removed.push(name);
    } catch {
    }
  }
  return removed;
}
