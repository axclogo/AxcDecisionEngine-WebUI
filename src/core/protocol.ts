import type { ConditionValue } from '@axclogo/uikit/condition';

/** UI protocol types follow the engine guide; real-engine fixture tests guard against semantic drift. / UI 协议类型按引擎指南维护，并由真实引擎 fixture 测试防止语义漂移。 */
export type IssuePath = Array<string | number>;
export type Issue = { code: string; path: IssuePath; params: Record<string, unknown> };
export type DataType = 'string' | 'number' | 'boolean' | 'date' | 'datetime' | 'enum' | 'array';
export type ValueType = Exclude<DataType, 'enum'>;
export type TimeUnit = 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year';
export type Duration = { count: number; unit: TimeUnit };
export type OutputType = { type: DataType; options?: string[] };
export type HostCatalog = {
  protocolVersion: number;
  timezone: string;
  fields: Record<string, { label: string; dataType: DataType; options?: string[] }>;
  events: Record<string, { label: string; fields: string[] }>;
  aggregations: Record<string, { label: string; targetTypes: DataType[] | null; unbounded: boolean; output: 'number' | 'target' | 'array'; topN?: { min: number; max: number } }>;
  providers: Record<string, { label: string; config: Array<{ key: string; label: string; options: string[] }>; outputType: OutputType | { byConfigKey: string; map: Record<string, OutputType>; default: OutputType } }>;
  expression: { functions: string[]; methods: string[] };
  channels: Array<{ id: string; label: string; lag: Duration }>;
  decisionLevels: Array<{ id: string; label: string }>;
  labelRule: { pattern: string; maxLength: number; maxCount: number };
};
export type Condition = ConditionValue;
export type AggregationFunction = 'count' | 'sum' | 'distinct' | 'last' | 'top_n';
export type Scope = {
  events: string[]; precondition: Condition | null; groupBy: string[]; function: AggregationFunction;
  target?: string; topN?: number;
};
export type Window = { type: 'near'; count: number; unit: TimeUnit } | { type: 'current' | 'previous'; count: 1; unit: TimeUnit } | { type: 'unbounded' };
export type AggregateSpec = Scope & { window: Window; maxLag: Duration | null };
export type TrendAlgorithm = 'mom' | 'yoy' | 'half' | 'slope' | 'streak';
export type TrendSpec = {
  scope: Scope; algorithm: TrendAlgorithm; period?: Duration; offset?: Duration; range?: Duration; interval?: Duration;
  thresholds: { up: number; down: number }; minTotal: number; maxLag: Duration | null;
};
export type LookupSpec = { provider: string; config: Record<string, string>; key: string; onMissing: FailurePolicy };
export type ExpressionSpec = { event: string | null; expression: string; outputType: ValueType; onError: FailurePolicy; tests: VariableTest[] };
export type ScriptSpec = { inputs: Array<{ name: string; ref: string }>; code: string; outputType: ValueType; onError: FailurePolicy; timeoutMs: number; tests: VariableTest[] };
export type FailurePolicy = { mode: 'fail' } | { mode: 'default'; value: unknown };
export type VariableKind = 'aggregate' | 'trend' | 'lookup' | 'expression' | 'script';
type VariableBase = { version: 1; code: string; name: string; description: string };
export type VariableDefinition =
  | (VariableBase & { kind: 'aggregate'; spec: AggregateSpec })
  | (VariableBase & { kind: 'trend'; spec: TrendSpec })
  | (VariableBase & { kind: 'lookup'; spec: LookupSpec })
  | (VariableBase & { kind: 'expression'; spec: ExpressionSpec })
  | (VariableBase & { kind: 'script'; spec: ScriptSpec });
export type VariableTest = { inputs: Record<string, unknown>; expected: unknown };
export type TestResult = { index: number; pass: boolean; value?: unknown; reason?: 'missingInput' | 'runtimeError' | 'typeMismatch' | 'timeout' | 'mismatch' | 'noScriptRuntime'; detail?: unknown };
export type VariableDependencies = { events: string[]; fields: string[]; variables: string[] };
export type StrategyDependencies = { fields: string[]; variables: string[] };
export type TrendResult = { value: number | null; category: 'up' | 'down' | 'flat' | 'insufficient'; detail: { total: number; before?: number; after?: number; mean?: number; run?: number; current?: number; previous?: number } };
export type StrategyStatus = 'draft' | 'trial' | 'online' | 'offline';
export type Outputs = { labels: string[]; decision: string | null; interrupt: boolean };
export type Branch = { condition: Condition; outputs: Outputs };
export type Strategy = {
  code: string; name: string; description: string; event: string; status: StrategyStatus; priority: number;
  mode: 'normal' | 'branches'; condition: Condition | null; plugin: Record<string, unknown> | null;
  outputs: Outputs | null; branches: Branch[] | null; else: { outputs: Outputs } | null;
  frequency: { key: string; window: Duration } | null; pluginCall: 'lazy' | 'eager' | null;
};
export type DecisionSet = { version: 1; strategies: Strategy[] };
export type Paged<T> = { items: T[]; total: number; page: number; pageSize: number };
export type VariableRow = { code: string; name: string; kind: VariableKind; outputType: string; referencedBy: number; updatedBy: string; updatedAt: string };
export type VariableRecord = { definition: VariableDefinition; createdAt: string; updatedAt: string; updatedBy: string };
export type StrategyRow = { code: string; name: string; event: string; mode: Strategy['mode']; status: StrategyStatus; priority: number; transitions: StrategyStatus[]; updatedBy: string; updatedAt: string };
export type StrategyRecord = { strategy: Strategy; transitions: StrategyStatus[]; createdAt: string; updatedAt: string; updatedBy: string };
export type LogEntry = { at: string; actor: string; action: 'create' | 'update' | 'remove' | 'status' | 'priority'; summary: string };
export type SimulationInput = { eventCode: string; eventRecord: Record<string, unknown>; snapshotVariables?: Record<string, unknown>; decidedAt?: string; includeDraft: boolean; pluginMode: 'asConfigured' | 'allLazy' | 'allEager' };
export type EventRow = { eventId: string; eventCode: string; decidedAt: string; hit: boolean; decision: string | null; incomplete: boolean; hitCount: number };
export type VariableTrace = { code: string; kind: VariableKind; state: 'ok' | 'null' | 'defaulted' | 'failed' | 'notNeeded'; reason: string | null; value: unknown; watermark: string | null; merged: boolean | null };
export type StrategyTrace = {
  code: string; status: StrategyStatus; priority: number; conclusion: 'hit' | 'trialHit' | 'miss' | 'error' | 'skipped';
  reason: null | { code: string; detail?: unknown }; branch: number | 'else' | null; outputs: Outputs | null;
  trace: { type: 'condition'; simulation: unknown } | { type: 'branches'; simulations: unknown[] } | { type: 'plugin'; pre: unknown; post: unknown } | null;
  plugin: null | { requestId: string; called: boolean; used: boolean; degraded: 'dependsOnEarlierHits' | null };
};
export type DecisionResult = {
  protocolVersion: number; setVersion: string; eventCode: string; eventId: string; decidedAt: string;
  hit: boolean; decision: string | null; labels: string[]; incomplete: boolean;
  strategies: StrategyTrace[]; variables: VariableTrace[]; frequencyMarks: Array<{ strategy: string; status: StrategyStatus; key: { field: string; value: unknown }; window: Duration }>;
};
export type TraceDetail = { eventCode: string; eventId: string; eventRecord: Record<string, unknown>; result: DecisionResult; strategies: Strategy[]; variables: VariableDefinition[] };
export type DecisionEngine = {
  PROTOCOL_VERSION: number;
  PROTOCOL_CONSTANTS: { timeUnits: TimeUnit[]; windowTypes: Window['type'][]; trendAlgorithms: TrendAlgorithm[]; trendCategories: TrendResult['category'][]; seriesPoints: { min: number; max: number }; outputTypes: ValueType[]; limits: Record<string, number>; celReserved: string[] };
  validateHost(host: HostCatalog): Issue[];
  validateVariable(def: VariableDefinition, host: HostCatalog, definitions: VariableDefinition[]): Issue[];
  variableDependencies(def: VariableDefinition, host: HostCatalog, definitions: VariableDefinition[]): VariableDependencies;
  strategyDependencies(strategy: Strategy, host: HostCatalog, definitions: VariableDefinition[]): StrategyDependencies;
  definitionHash(def: VariableDefinition): string;
  variableJsonSchema(host: HostCatalog): Record<string, unknown>;
  buildCatalog(host: HostCatalog, definitions: VariableDefinition[], event: string, earlierStrategies: string[]): Record<string, unknown>;
  defaultMaxLag(def: VariableDefinition): Duration | null;
  trendFromSeries(algorithm: TrendAlgorithm, points: number[], thresholds: { up: number; down: number }, minTotal: number): TrendResult;
  trendFromPeriods(current: number, previous: number, thresholds: { up: number; down: number }, minTotal: number): TrendResult;
  runVariableTests(def: VariableDefinition, host: HostCatalog, definitions: VariableDefinition[]): TestResult[];
  validateDecisionSet(set: DecisionSet, host: HostCatalog, definitions: VariableDefinition[]): Issue[];
};
export const ENGINE_EXPORTS = ['PROTOCOL_VERSION', 'PROTOCOL_CONSTANTS', 'validateHost', 'validateVariable', 'variableDependencies', 'strategyDependencies', 'definitionHash', 'variableJsonSchema', 'buildCatalog', 'defaultMaxLag', 'trendFromSeries', 'trendFromPeriods', 'runVariableTests', 'validateDecisionSet'] as const;
