/**
 * Protocol types. Everything the engine defines comes from `@axclogo/decision-engine/protocol` unchanged; this module
 * only adds what the engine does not own: the host catalog, the typed variable union, the host HTTP records and the
 * typed engine facade. Never redefine an engine type here.
 * 协议类型：引擎定义的一律直接取自 `@axclogo/decision-engine/protocol`；本模块只补充引擎不拥有的部分
 * （宿主目录、带类型的变量联合、宿主 HTTP 记录、类型化引擎门面），不得重复定义引擎类型。
 */
import type {
  AggregateSpec, Branch, Condition, ConditionReport, DataType, DecisionResult, DecisionSet, Dependencies, Duration, ExpressionSpec,
  Frequency, Issue, JsonObject, JsonValue, LookupSpec, NaturalUnit, OutputType, Outputs, ReportNode, ScriptSpec,
  Strategy, StrategyDependencies, StrategyRecord, StrategyTrace, TestResult, TimeUnit, TrendAlgorithm, TrendCategory,
  TrendResult, TrendSpec, VariableRecord,
} from '@axclogo/decision-engine/protocol';

export type {
  AggregateSpec, Branch, Condition, ConditionReport, DataType, DecisionResult, DecisionSet, Dependencies, Duration, ExpressionSpec,
  Frequency, Issue, JsonObject, JsonValue, LookupSpec, NaturalUnit, OutputType, Outputs, ReportNode, ScriptSpec,
  Strategy, StrategyDependencies, StrategyRecord, StrategyTrace, TestResult, TimeUnit, TrendAlgorithm, TrendCategory,
  TrendResult, TrendSpec, VariableRecord,
};

export type IssuePath = Issue['path'];
export type AggregationFunction = AggregateSpec['function'];
/** The grouping and statistic of an aggregate spec. */
export type AggregateScope = Pick<AggregateSpec, 'events' | 'precondition' | 'groupBy' | 'function' | 'target' | 'topN'>;
/** The grouping and statistic of a trend spec; a subset of the aggregate functions. */
export type TrendScope = TrendSpec['scope'];
/** Either scope; the scope editor works on both. */
export type Scope = AggregateScope | TrendScope;
export type FrequencyUnit = Frequency['window']['unit'];
export type Window = AggregateSpec['window'];
export type FailurePolicy = ExpressionSpec['onError'];
export type VariableTest = ExpressionSpec['tests'][number];
export type StrategyStatus = Strategy['status'];

/** A host-catalog output: a data type, with options for enums. */
export type TypedOutput = { type: DataType; options?: string[] };
/** The host catalog the engine validates against (`validateHost`); owned by the host, not the engine. */
export type HostCatalog = {
  protocolVersion: number;
  timezone: string;
  fields: Record<string, { label: string; dataType: DataType; options?: string[] }>;
  events: Record<string, { label: string; fields: string[] }>;
  aggregations: Record<string, { label: string; targetTypes: DataType[] | null; unbounded: boolean; output: 'number' | 'target' | 'array'; topN?: { min: number; max: number } }>;
  providers: Record<string, { label: string; config: Array<{ key: string; label: string; options: string[] }>; outputType: TypedOutput | { byConfigKey: string; map: Record<string, TypedOutput>; default: TypedOutput } }>;
  expression: { functions: string[]; methods: string[] };
  channels: Array<{ id: string; label: string; lag: Duration }>;
  decisionLevels: Array<{ id: string; label: string }>;
  labelRule: { pattern: string; maxLength: number; maxCount: number };
};

/** The engine's `VariableSpec` with `spec` typed by `kind`. */
export type VariableKind = 'aggregate' | 'trend' | 'lookup' | 'expression' | 'script';
type VariableBase = { version: 1; code: string; name: string; description: string };
export type VariableDefinition =
  | (VariableBase & { kind: 'aggregate'; spec: AggregateSpec })
  | (VariableBase & { kind: 'trend'; spec: TrendSpec })
  | (VariableBase & { kind: 'lookup'; spec: LookupSpec })
  | (VariableBase & { kind: 'expression'; spec: ExpressionSpec })
  | (VariableBase & { kind: 'script'; spec: ScriptSpec });

// Host HTTP API records (docs/API.zh-CN.md). / 宿主 HTTP 接口记录。
export type Paged<T> = { items: T[]; total: number; page: number; pageSize: number };
/** `outputTypes`: what the variable produces; a trend produces a number and a category. */
export type VariableRow = { code: string; name: string; kind: VariableKind; outputTypes: DataType[]; referencedBy: number; updatedBy: string; updatedAt: string };
export type StoredVariable = { definition: VariableDefinition; createdAt: string; updatedAt: string; updatedBy: string };
export type StrategyRow = { code: string; name: string; event: string; mode: Strategy['mode']; status: StrategyStatus; priority: number; transitions: StrategyStatus[]; updatedBy: string; updatedAt: string };
export type StoredStrategy = { strategy: Strategy; transitions: StrategyStatus[]; createdAt: string; updatedAt: string; updatedBy: string };
export type LogEntry = { at: string; actor: string; action: 'create' | 'update' | 'remove' | 'status' | 'priority'; summary: string };
export type SimulationInput = { eventCode: string; eventRecord: JsonObject; snapshotVariables?: JsonObject; decidedAt?: string; includeDraft: boolean; pluginMode: 'asConfigured' | 'allLazy' | 'allEager' };
/** Where a stored decision came from: live traffic or a simulation run. */
export type DecisionSource = 'live' | 'simulation';
export type EventRow = { eventId: string; source: DecisionSource; eventCode: string; decidedAt: string; hit: boolean; decision: string | null; incomplete: boolean; hitCount: number };
/** A stored decision: the engine result plus the definitions it was decided with. */
export type TraceDetail = { eventCode: string; eventId: string; source: DecisionSource; eventRecord: JsonObject; result: DecisionResult; strategies: Strategy[]; variables: VariableDefinition[] };

type Range = [min: number, max: number];
/** Size limits the engine enforces, as published in `PROTOCOL_CONSTANTS.limits`. */
export type ProtocolLimits = {
  codeMin: number; codeMax: number; nameMax: number; descriptionMax: number; eventCount: Range; groupByCount: Range;
  testCount: Range; scriptInputs: Range; expressionLength: number; scriptLength: number; strategyNameMax: number;
  strategyDescriptionMax: number; strategyPriority: Range; branches: Range; fieldLength: number; timeoutMs: Range;
  near: Record<TimeUnit, number>;
};
/** `PROTOCOL_CONSTANTS` as the engine publishes it (the engine types it only as `JsonObject`). */
export type ProtocolConstants = {
  timeUnits: TimeUnit[]; windowTypes: Window['type'][]; trendAlgorithms: TrendAlgorithm[]; trendCategories: TrendCategory[];
  seriesPoints: { min: number; max: number }; outputTypes: OutputType[]; limits: ProtocolLimits; celReserved: string[];
};
/** The browser-side engine functions the SDK uses, with the SDK's typed inputs. `adaptDecisionEngine` checks them. */
export type DecisionEngine = {
  PROTOCOL_VERSION: number;
  PROTOCOL_CONSTANTS: ProtocolConstants;
  validateHost(host: HostCatalog): Issue[];
  validateVariable(def: VariableDefinition, host: HostCatalog, definitions: VariableDefinition[]): Issue[];
  variableDependencies(def: VariableDefinition, host: HostCatalog, definitions: VariableDefinition[]): Dependencies;
  strategyDependencies(strategy: Strategy, host: HostCatalog, definitions: VariableDefinition[]): StrategyDependencies;
  definitionHash(def: VariableDefinition): string;
  variableJsonSchema(host: HostCatalog): JsonObject;
  buildCatalog(host: HostCatalog, definitions: VariableDefinition[], event: string, earlierStrategies: string[]): JsonObject;
  defaultMaxLag(def: VariableDefinition): Duration | null;
  trendFromSeries(algorithm: TrendAlgorithm, points: number[], thresholds: { up: number; down: number }, minTotal: number): TrendResult;
  trendFromPeriods(current: number, previous: number, thresholds: { up: number; down: number }, minTotal: number): TrendResult;
  runVariableTests(def: VariableDefinition, host: HostCatalog, definitions: VariableDefinition[]): TestResult[];
  validateDecisionSet(set: DecisionSet, host: HostCatalog, definitions: VariableDefinition[]): Issue[];
};
export const ENGINE_EXPORTS = ['PROTOCOL_VERSION', 'PROTOCOL_CONSTANTS', 'validateHost', 'validateVariable', 'variableDependencies', 'strategyDependencies', 'definitionHash', 'variableJsonSchema', 'buildCatalog', 'defaultMaxLag', 'trendFromSeries', 'trendFromPeriods', 'runVariableTests', 'validateDecisionSet'] as const;
