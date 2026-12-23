import { ENGINE_EXPORTS, type DecisionEngine, type HostCatalog } from './protocol';
export { ENGINE_EXPORTS } from './protocol';

export function assertDecisionEngine(engine: DecisionEngine): void {
  const missing = ENGINE_EXPORTS.filter(key => engine?.[key] === undefined);
  if (missing.length) throw new Error(`DecisionEngine 缺少必需导出：${missing.join(', ')} / Missing required engine exports: ${missing.join(', ')}`);
}

export async function prepareEngine(engine: DecisionEngine, loadHost: () => Promise<{ protocolVersion: number; host: HostCatalog }>) {
  assertDecisionEngine(engine);
  const catalog = await loadHost();
  if (catalog.protocolVersion !== engine.PROTOCOL_VERSION) {
    throw new Error(`协议版本不一致：宿主 ${catalog.protocolVersion}，引擎 ${engine.PROTOCOL_VERSION} / Protocol version mismatch: host ${catalog.protocolVersion}, engine ${engine.PROTOCOL_VERSION}`);
  }
  const issues = engine.validateHost(catalog.host);
  if (issues.length) throw new Error(`宿主目录校验失败 / Invalid host catalog: ${issues.map(i => `${i.code} ${JSON.stringify(i.path)}`).join('; ')}`);
  return catalog.host;
}
