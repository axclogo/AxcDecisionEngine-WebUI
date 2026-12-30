/**
 * The SDK's only access to the engine. A session binds the engine to one validated host catalog and one set of
 * variable definitions; components ask it questions and get values or issues back, never exceptions. Drafts are
 * often incomplete and the engine aborts on some of them, so every call is guarded here, once.
 * SDK 访问引擎的唯一入口：会话绑定引擎、已校验的宿主目录与一组变量定义；组件只拿到结果或问题，不接触异常。
 */
import type { ConditionCatalog } from '@axclogo/uikit/condition';
import { toConditionCatalog } from './condition';
import { emptySnapshot, isSourceKind, sampleValue } from './engine-rules';
import { draftIssues } from './issues';
import { providerOutput } from './variable';
import type {
  DecisionEngine, Dependencies, Duration, HostCatalog, Issue, JsonObject, ProtocolConstants, Strategy, StrategyDependencies,
  TestResult, TrendResult, TrendSpec, VariableDefinition,
} from './protocol';

/** A value, or the issue that explains why the engine could not produce it. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; issue: Issue };

/** Which stored definition a draft replaces: its code when editing, nothing when creating. */
export type DraftContext = { replaces?: string };

export type EngineSession = {
  readonly host: HostCatalog;
  readonly definitions: readonly VariableDefinition[];
  readonly constants: ProtocolConstants;
  /** Definitions a draft may reference: all stored ones except the one it replaces. */
  contextFor(draft: DraftContext): VariableDefinition[];
  validateVariable(def: VariableDefinition, draft: DraftContext): Issue[];
  variableDependencies(def: VariableDefinition, draft: DraftContext): Outcome<Dependencies>;
  runExpressionTests(def: VariableDefinition, draft: DraftContext): Outcome<TestResult[]>;
  defaultMaxLag(def: VariableDefinition): Duration | null;
  variableJsonSchema(): Outcome<JsonObject>;
  trendFromSeries(spec: TrendSpec, points: number[]): Outcome<TrendResult>;
  trendFromPeriods(spec: TrendSpec, current: number, previous: number): Outcome<TrendResult>;
  strategyDependencies(strategy: Strategy): Outcome<StrategyDependencies>;
  /** The condition catalog of `event` for a strategy that runs after `earlier` (codes). */
  conditionCatalog(event: string, earlier: string[]): Outcome<ConditionCatalog>;
  /** Issues of `draft` as part of the set `others + draft`, with paths relative to the draft. */
  validateStrategy(draft: Strategy, others: Strategy[]): Issue[];
  /** Source variables (aggregate, trend, lookup) the strategies reach, directly or through other variables. */
  sourceVariables(strategies: Strategy[]): Outcome<string[]>;
  /** The engine's empty snapshot of each source variable, as of `watermark`. */
  emptySnapshots(codes: string[], watermark: string): Record<string, JsonObject>;
};

function engineFailure(error: unknown, path: Issue['path'] = []): Issue {
  return { code: 'engineFailure', path, params: { detail: error instanceof Error ? error.message : String(error) } };
}
function attempt<T>(run: () => T, path?: Issue['path']): Outcome<T> {
  try { return { ok: true, value: run() }; } catch (error) { return { ok: false, issue: engineFailure(error, path) }; }
}
/** Where an engine abort on a draft is reported: on the expression for expressions, else on the spec. */
const failurePath = (def: VariableDefinition): Issue['path'] => def.kind === 'expression' ? ['spec', 'expression'] : ['spec'];

export function createEngineSession(engine: DecisionEngine, host: HostCatalog, definitions: readonly VariableDefinition[]): EngineSession {
  const all = [...definitions];
  const byCode = new Map(all.map(def => [def.code, def]));
  const contextFor = ({ replaces }: DraftContext) => replaces === undefined ? all : all.filter(def => def.code !== replaces);
  const validateVariable = (def: VariableDefinition, draft: DraftContext): Issue[] => {
    const result = attempt(() => engine.validateVariable(def, host, contextFor(draft)), failurePath(def));
    return result.ok ? result.value : [result.issue];
  };
  /** The engine computes dependencies and tests only for valid definitions; drafts report their first issue. */
  const whenValid = <T>(def: VariableDefinition, draft: DraftContext, run: (context: VariableDefinition[]) => T): Outcome<T> => {
    const issues = validateVariable(def, draft);
    if (issues.length) return { ok: false, issue: issues[0] };
    return attempt(() => run(contextFor(draft)), failurePath(def));
  };
  return {
    host,
    definitions: all,
    constants: engine.PROTOCOL_CONSTANTS,
    contextFor,
    validateVariable,
    variableDependencies: (def, draft) => whenValid(def, draft, context => engine.variableDependencies(def, host, context)),
    runExpressionTests: (def, draft) => whenValid(def, draft, context => engine.runVariableTests(def, host, context)),
    defaultMaxLag: def => {
      const result = attempt(() => engine.defaultMaxLag(def));
      return result.ok ? result.value : null;
    },
    variableJsonSchema: () => attempt(() => engine.variableJsonSchema(host)),
    trendFromSeries: (spec, points) => attempt(() => engine.trendFromSeries(spec.algorithm, points, spec.thresholds, spec.minTotal)),
    trendFromPeriods: (spec, current, previous) => attempt(() => engine.trendFromPeriods(current, previous, spec.thresholds, spec.minTotal)),
    strategyDependencies: strategy => attempt(() => engine.strategyDependencies(strategy, host, all)),
    conditionCatalog: (event, earlier) => attempt(() => toConditionCatalog(engine.buildCatalog(host, all, event, earlier))),
    validateStrategy: (draft, others) => {
      // The engine reports a duplicate code at its later occurrence, so the draft goes last.
      const result = attempt(() => engine.validateDecisionSet({ version: 1, strategies: [...others, draft] }, host, all));
      return result.ok ? draftIssues(result.value, others.length) : [result.issue];
    },
    sourceVariables: strategies => attempt(() => {
      const found = new Set<string>();
      const visited = new Set<string>();
      const visit = (code: string) => {
        if (visited.has(code)) return;
        visited.add(code);
        const def = byCode.get(code);
        if (!def) return;
        if (isSourceKind(def.kind)) found.add(code);
        engine.variableDependencies(def, host, all.filter(other => other.code !== code)).variables.forEach(visit);
      };
      strategies.forEach(strategy => engine.strategyDependencies(strategy, host, all).variables.forEach(visit));
      return [...found].sort();
    }),
    emptySnapshots: (codes, watermark) => Object.fromEntries(codes.flatMap(code => {
      const def = byCode.get(code);
      if (!def) return [];
      const lookupValue = def.kind === 'lookup' ? sampleValue(providerOutput(host, def.spec.provider, def.spec.config)) : null;
      return [[code, emptySnapshot(def, engine.definitionHash(def), watermark, lookupValue)]];
    })),
  };
}
