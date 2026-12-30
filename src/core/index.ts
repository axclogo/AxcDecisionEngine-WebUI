// Public interface only; UI helpers stay internal to the SDK.
// 只导出接口；界面辅助函数留在 SDK 内部。
export * from './protocol';
export {
  clientRequirements,
  type CatalogClient, type ClientSection, type ClientSurface, type DecisionClient, type DecisionClientParts,
  type SimulationClient, type StrategyClient, type SurfaceClient, type TraceClient, type VariableClient,
} from './client';
export { adaptDecisionEngine, SUPPORTED_PROTOCOL_VERSION } from './engine';
export { formatIssue, issueMessages } from './issues';
// Labels and formatting of protocol values, for host pages that show decisions next to the SDK's.
// 协议取值的标签与格式化，供宿主页面与 SDK 页面保持一致。
export { DATA_TYPE_LABELS, KIND_LABELS, dataTypeLabel, kindLabel } from './variable';
export { branchText, CONCLUSION_LABELS, decisionLevelLabel, decisionText, STRATEGY_STATUS_LABELS } from './strategy';
export { formatHostDateTime } from './time';
export type { EngineSession, Outcome, DraftContext } from './session';
