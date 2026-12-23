import type { DecisionEngine, Issue } from '../src/core';

type RawFunction = (...args: never[]) => unknown;
type RawModule = Record<string, RawFunction | number | object | undefined>;
type EngineLoadOptions = { load?: () => Promise<RawModule>; moduleId?: string };

const call = <T>(fn: RawFunction | undefined, name: string, ...args: unknown[]): T => {
  if (typeof fn !== 'function') throw new Error(`引擎缺少函数式导出 ${name}；请升级适配器 / Missing function export ${name}`);
  return fn(...args as never[]) as T;
};

/**
 * Adapts the current @axclogo/decision-engine module surface to DecisionEngine.
 * The package is optional and is not needed for the fixture-backed Demo.
 */
export async function loadDecisionEngine(options: EngineLoadOptions = {}): Promise<DecisionEngine> {
  const moduleId = options.moduleId ?? '@axclogo/decision-engine';
  const raw = options.load ? await options.load() : await import(/* @vite-ignore */ moduleId) as RawModule;
  const requiredFunctions = ['protocolVersion', 'protocolConstants', 'validateHost', 'validateVariable', 'variableDependencies', 'strategyDependencies', 'definitionHash', 'variableJsonSchema', 'buildCatalog', 'defaultMaxLag', 'trendFromSeries', 'trendFromPeriods', 'runVariableTests', 'validateDecisionSet'] as const;
  const missing = requiredFunctions.filter(name => typeof raw[name] !== 'function');
  if (missing.length) throw new Error(`引擎缺少函数式导出：${missing.join(', ')} / Missing engine exports: ${missing.join(', ')}`);
  const protocolVersion = call<number>(raw.protocolVersion as RawFunction, 'protocolVersion');
  const constants = call<DecisionEngine['PROTOCOL_CONSTANTS']>(raw.protocolConstants as RawFunction, 'protocolConstants');
  if (protocolVersion !== 1) throw new Error(`Unsupported protocol version ${protocolVersion}`);
  const requiredConstants = ['timeUnits', 'windowTypes', 'trendAlgorithms', 'trendCategories', 'seriesPoints', 'outputTypes', 'limits', 'celReserved'] as const;
  for (const key of requiredConstants) {
    const value = constants?.[key];
    if (value === undefined || (key !== 'seriesPoints' && key !== 'limits' && !Array.isArray(value))) throw new Error(`protocolConstants() 缺少或损坏 ${key}`);
  }
  if (!constants.seriesPoints || !Number.isInteger(constants.seriesPoints.min) || !Number.isInteger(constants.seriesPoints.max) || constants.seriesPoints.min > constants.seriesPoints.max) throw new Error('protocolConstants().seriesPoints 不合法');
  if (!constants.limits || typeof constants.limits !== 'object' || Array.isArray(constants.limits)) throw new Error('protocolConstants().limits 不合法');
  return {
    PROTOCOL_VERSION: 1,
    PROTOCOL_CONSTANTS: constants,
    validateHost: host => call<Issue[]>(raw.validateHost as RawFunction, 'validateHost', host),
    validateVariable: (def, host, definitions) => call<Issue[]>(raw.validateVariable as RawFunction, 'validateVariable', def, host, definitions),
    variableDependencies: (def, host, definitions) => call<ReturnType<DecisionEngine['variableDependencies']>>(raw.variableDependencies as RawFunction, 'variableDependencies', def, host, definitions),
    strategyDependencies: (strategy, host, definitions) => call<ReturnType<DecisionEngine['strategyDependencies']>>(raw.strategyDependencies as RawFunction, 'strategyDependencies', strategy, host, definitions),
    definitionHash: def => call<string>(raw.definitionHash as RawFunction, 'definitionHash', def),
    variableJsonSchema: host => call<Record<string, unknown>>(raw.variableJsonSchema as RawFunction, 'variableJsonSchema', host),
    buildCatalog: (host, definitions, event, earlierStrategies) => call<Record<string, unknown>>(raw.buildCatalog as RawFunction, 'buildCatalog', host, definitions, event, earlierStrategies),
    defaultMaxLag: def => call<ReturnType<DecisionEngine['defaultMaxLag']>>(raw.defaultMaxLag as RawFunction, 'defaultMaxLag', def),
    trendFromSeries: (algorithm, points, thresholds, minTotal) => call<ReturnType<DecisionEngine['trendFromSeries']>>(raw.trendFromSeries as RawFunction, 'trendFromSeries', algorithm, points, thresholds, minTotal),
    trendFromPeriods: (current, previous, thresholds, minTotal) => call<ReturnType<DecisionEngine['trendFromPeriods']>>(raw.trendFromPeriods as RawFunction, 'trendFromPeriods', current, previous, thresholds, minTotal),
    runVariableTests: (def, host, definitions) => call<ReturnType<DecisionEngine['runVariableTests']>>(raw.runVariableTests as RawFunction, 'runVariableTests', def, host, definitions),
    validateDecisionSet: (set, host, definitions) => call<Issue[]>(raw.validateDecisionSet as RawFunction, 'validateDecisionSet', set, host, definitions),
  };
}
