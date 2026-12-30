import { ENGINE_EXPORTS, type DecisionEngine, type HostCatalog } from './protocol';

/** Protocol version this SDK speaks. */
export const SUPPORTED_PROTOCOL_VERSION = 1;
const CONSTANT_LISTS = ['timeUnits', 'windowTypes', 'trendAlgorithms', 'trendCategories', 'outputTypes', 'celReserved'] as const;

/**
 * Turns an initialized `@axclogo/decision-engine` module (any target: web, node or bundler) into the typed engine the
 * SDK uses. It checks that every required function and the protocol constants are present and that the protocol
 * version is supported, and throws an `Error` naming what is missing otherwise. It does not initialize WASM: call the
 * module's `init()` first. The returned functions are the module's own, unwrapped.
 * 把已初始化的 `@axclogo/decision-engine` 模块（web、node 或 bundler 均可）转换为 SDK 使用的类型化引擎；
 * 检查必需函数、协议常量与协议版本，缺失时抛出指明缺失项的 Error。不负责初始化 WASM，请先调用模块的 init()。
 */
export function adaptDecisionEngine(module: unknown): DecisionEngine {
  if (typeof module !== 'object' || module === null) throw new TypeError('adaptDecisionEngine 需要已初始化的引擎模块 / expects an initialized engine module');
  const raw = module as Record<string, unknown>;
  const missing = ENGINE_EXPORTS.filter(name => name === 'PROTOCOL_VERSION' || name === 'PROTOCOL_CONSTANTS' ? raw[name] === undefined : typeof raw[name] !== 'function');
  if (missing.length) throw new Error(`引擎缺少必需导出：${missing.join(', ')} / Missing engine exports: ${missing.join(', ')}`);
  if (raw.PROTOCOL_VERSION !== SUPPORTED_PROTOCOL_VERSION) throw new Error(`不支持的引擎协议版本 ${String(raw.PROTOCOL_VERSION)} / Unsupported protocol version ${String(raw.PROTOCOL_VERSION)}`);
  const constants = raw.PROTOCOL_CONSTANTS as Partial<DecisionEngine['PROTOCOL_CONSTANTS']> | null;
  if (!constants || typeof constants !== 'object') throw new Error('PROTOCOL_CONSTANTS 缺失 / missing');
  for (const key of CONSTANT_LISTS) if (!Array.isArray(constants[key])) throw new Error(`PROTOCOL_CONSTANTS 缺少或损坏 ${key} / invalid ${key}`);
  const points = constants.seriesPoints;
  if (!points || !Number.isInteger(points.min) || !Number.isInteger(points.max) || points.min > points.max) throw new Error('PROTOCOL_CONSTANTS.seriesPoints 不合法 / invalid seriesPoints');
  if (!constants.limits || typeof constants.limits !== 'object' || Array.isArray(constants.limits)) throw new Error('PROTOCOL_CONSTANTS.limits 不合法 / invalid limits');
  return raw as unknown as DecisionEngine;
}

/** Checks a host catalog response against the engine: same protocol version and a catalog the engine accepts. */
export function checkHostCatalog(engine: DecisionEngine, catalog: { protocolVersion: number; host: HostCatalog }): HostCatalog {
  if (catalog.protocolVersion !== engine.PROTOCOL_VERSION) {
    throw new Error(`协议版本不一致：宿主 ${catalog.protocolVersion}，引擎 ${engine.PROTOCOL_VERSION} / Protocol version mismatch: host ${catalog.protocolVersion}, engine ${engine.PROTOCOL_VERSION}`);
  }
  const issues = engine.validateHost(catalog.host);
  if (issues.length) throw new Error(`宿主目录校验失败 / Invalid host catalog: ${issues.map(i => `${i.code} ${JSON.stringify(i.path)}`).join('; ')}`);
  return catalog.host;
}
