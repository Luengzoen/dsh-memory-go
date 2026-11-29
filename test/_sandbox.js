// 测试用：把 DSH_HOME 指到项目内 .tmp\dshhome，测完删干净。
//
// 每个测试文件 import 这个模块，即自动获得一份独立的临时目录；进程退出时清掉。

import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const PROJECT_ROOT = resolve(import.meta.dirname, '..');
const TMP_ROOT = join(PROJECT_ROOT, '.tmp');

// 临时目录留在项目内，避免污染宿主
process.env.TEMP = TMP_ROOT;
process.env.TMP = TMP_ROOT;
process.env.TMPDIR = TMP_ROOT;

/** 已打开的库句柄：cleanup 前统一 close，避免 Windows 上 EBUSY。 */
const OPEN_DBS = new Set();

/**
 * 登记一个库，cleanup 时自动关。
 * @template T
 * @param {T & {close: () => void}} db
 * @returns {T}
 */
export function track(db) {
  OPEN_DBS.add(db);
  return db;
}

/**
 * 同步睡一小会（cleanup 是同步上下文）。
 * @param {number} ms
 */
function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

/**
 * 带重试的删除：Windows 上句柄可能还没被 GC 收掉。
 * @param {string} p
 */
function rmWithRetry(p) {
  for (let i = 0; i < 10; i += 1) {
    try {
      rmSync(p, { recursive: true, force: true });
      return;
    } catch (err) {
      if (i === 9) throw err;
      sleepSync(50);
    }
  }
}

/**
 * 建一个隔离的 DSH_HOME（在 .tmp\dshhome-XXXX 下），并把它设成进程环境变量。
 *
 * @param {string} [tag]
 * @returns {{dshHome: string, projectRoot: string, cleanup: () => void}}
 */
export function makeSandbox(tag = 'test') {
  const dshHome = mkdtempSync(join(TMP_ROOT, `dshhome-${tag}-`));
  const projectRoot = mkdtempSync(join(TMP_ROOT, `proj-${tag}-`));
  // 每个夹具自成仓库边界，项目根解析不会上溯到外层仓库
  mkdirSync(join(projectRoot, '.git'), { recursive: true });
  process.env.DSH_HOME = dshHome;
  return {
    dshHome,
    projectRoot,
    cleanup() {
      for (const db of OPEN_DBS) {
        try {
          db.close();
        } catch {
          // 关不掉也要继续清理别的
        }
      }
      OPEN_DBS.clear();
      for (const p of [dshHome, projectRoot]) {
        rmWithRetry(p);
      }
    },
  };
}

/**
 * 断言一个路径确实在项目的 .tmp 里（落盘审计的断言用）。
 *
 * @param {string} p
 * @returns {boolean}
 */
export function insideTmp(p) {
  const rel = relative(TMP_ROOT, resolve(p));
  return !rel.startsWith('..') && !rel.startsWith('/') && !/^[A-Za-z]:/.test(rel);
}

export { PROJECT_ROOT, TMP_ROOT };
export { statSync };
