// 统一日志出口：优先走宿主 logger；未绑定时 error 级退回 console.error。

/** @type {{debug?: Function, info?: Function, warn?: Function, error?: Function} | null} */
let sink = null;

/**
 * 绑定日志出口；传 null 表示解绑。
 *
 * @param {{debug?: Function, info?: Function, warn?: Function, error?: Function} | null} logger
 */
export function setLogger(logger) {
  sink = logger ?? null;
}

const PREFIX = '[dsh-memory-go]';

/**
 * @param {string} msg
 * @param {unknown[]} rest
 */
export function debug(msg, ...rest) {
  if (sink?.debug) sink.debug(`${PREFIX} ${msg}`, ...rest);
}

/**
 * @param {string} msg
 * @param {unknown[]} rest
 */
export function info(msg, ...rest) {
  if (sink?.info) sink.info(`${PREFIX} ${msg}`, ...rest);
}

/**
 * @param {string} msg
 * @param {unknown[]} rest
 */
export function warn(msg, ...rest) {
  if (sink?.warn) sink.warn(`${PREFIX} ${msg}`, ...rest);
}

/**
 * @param {string} msg
 * @param {unknown[]} rest
 */
export function error(msg, ...rest) {
  if (sink?.error) sink.error(`${PREFIX} ${msg}`, ...rest);
  else console.error(`${PREFIX} ${msg}`, ...rest);
}
