/** Variable editing: host-catalog lookups, labels and the draft transitions the editors apply. / 变量编辑辅助。 */
import { channelMeetsLag, durationSeconds, isNaturalUnit, largestUnit, sampleValue, trendTakesOffset, trendUsesSeries, unitSeconds, windowTakesMaxLag } from './engine-rules';
import type { AggregateSpec, DataType, Duration, HostCatalog, JsonObject, Scope, TimeUnit, TrendSpec, TypedOutput, VariableDefinition, VariableKind } from './protocol';

export const TIME_UNIT_LABELS: Record<TimeUnit, string> = { second: '秒', minute: '分', hour: '时', day: '天', week: '周', month: '月', quarter: '季', year: '年' };
/** Chinese names of output and field data types. */
export const DATA_TYPE_LABELS: Record<DataType, string> = { string: '文本', number: '数字', boolean: '布尔', date: '日期', datetime: '日期时间', array: '数组', enum: '枚举' };
export function dataTypeLabel(type: string): string { return (DATA_TYPE_LABELS as Record<string, string>)[type] ?? type; }
/** Kind names and the order the AI assistant must prefer them in (lower first). */
export const KIND_LABELS: Record<VariableKind, { label: string; priority: number }> = { aggregate: { label: '累计', priority: 1 }, trend: { label: '趋势', priority: 1 }, lookup: { label: '静态', priority: 1 }, expression: { label: '表达式', priority: 2 }, script: { label: '脚本', priority: 3 } };
export const VARIABLE_KINDS = Object.keys(KIND_LABELS) as VariableKind[];
export function isVariableKind(kind: unknown): kind is VariableKind { return typeof kind === 'string' && Object.hasOwn(KIND_LABELS, kind); }
/** The label of a kind as the engine reports it in a decision (`VariableRecord.kind` is a plain string). */
export function kindLabel(kind: string): string { return isVariableKind(kind) ? KIND_LABELS[kind].label : kind; }

export function sharedFields(host: HostCatalog, events: readonly string[]): string[] {
  const [first] = events;
  if (!first) return [];
  return (host.events[first]?.fields ?? []).filter(field => events.every(event => host.events[event]?.fields.includes(field)));
}
export function aggregationTargets(host: HostCatalog, fn: string, events: readonly string[]): string[] {
  const types = host.aggregations[fn]?.targetTypes;
  return types ? sharedFields(host, events).filter(field => types.includes(host.fields[field].dataType)) : [];
}

/** A lookup provider's output (type and enum options) for its configuration. */
export function providerOutput(host: HostCatalog, provider: string, config: JsonObject): TypedOutput {
  const output = host.providers[provider].outputType;
  if (!('byConfigKey' in output)) return output;
  const selected = config[output.byConfigKey];
  return (typeof selected === 'string' ? output.map[selected] : undefined) ?? output.default;
}
/** Each config key set to its first option. */
export function defaultProviderConfig(host: HostCatalog, provider: string): Record<string, string> {
  return Object.fromEntries((host.providers[provider]?.config ?? []).map(item => [item.key, item.options[0]]));
}

/** Unit names after a number in sentences (`10 分钟`); TIME_UNIT_LABELS stays compact for pickers. */
const DURATION_UNIT_NAMES: Record<TimeUnit, string> = { ...TIME_UNIT_LABELS, minute: '分钟', hour: '小时' };
export function formatDuration(value: Duration): string { return `${value.count} ${DURATION_UNIT_NAMES[value.unit]}`; }
export function formatSeconds(seconds: number): string {
  if (seconds === 0) return '0 秒';
  const unit = largestUnit(seconds);
  return `${seconds / unitSeconds(unit)} ${DURATION_UNIT_NAMES[unit]}`;
}

/** The slowest host channel that meets `maxLag` (the reference host's choice, the cheapest that is fresh enough). */
export function selectedChannel(host: HostCatalog, maxLag: Duration | null) {
  return host.channels.filter(channel => channelMeetsLag(channel, maxLag)).sort((a, b) => durationSeconds(a.lag) - durationSeconds(b.lag)).at(-1) ?? null;
}

/** Switches the statistic; only `top_n` keeps a `topN`. */
export function changeAggregation<S extends Scope>(scope: S, fn: S['function']): S {
  const next = { ...scope, function: fn } as S & { topN?: number };
  if (fn !== 'top_n') delete next.topN;
  else next.topN ??= 5;
  return next;
}
export function changeWindow(spec: AggregateSpec, type: AggregateSpec['window']['type'], unit: TimeUnit): { spec: AggregateSpec; notice?: string } {
  const window: AggregateSpec['window'] = type === 'unbounded' ? { type } : type === 'near' ? { type, count: 1, unit } : { type, count: 1, unit: isNaturalUnit(unit) ? unit : 'day' };
  if (!windowTakesMaxLag(window)) return { spec: { ...spec, window, maxLag: null }, notice: '“上一”窗口不配数据新鲜度，已改为不限。' };
  return { spec: { ...spec, window } };
}
/** Switches the trend algorithm: only the durations it reads remain, with these defaults. */
export function changeTrendAlgorithm(spec: TrendSpec, algorithm: TrendSpec['algorithm']): TrendSpec {
  const next: TrendSpec = { ...spec, algorithm };
  delete next.period; delete next.offset; delete next.range; delete next.interval;
  if (trendUsesSeries(algorithm)) return { ...next, range: { count: 30, unit: 'day' }, interval: { count: 1, unit: 'day' } };
  return { ...next, period: { count: 7, unit: 'day' }, ...(trendTakesOffset(algorithm) ? { offset: { count: 1, unit: 'year' } } : {}) };
}

type Specs = { [K in VariableKind]: Extract<VariableDefinition, { kind: K }>['spec'] };
/** A starting spec of every kind for this host; `defaultMaxLag` is the engine's suggestion for a spec. */
export function createVariableDrafts(host: HostCatalog, defaultMaxLag: (def: VariableDefinition) => Duration | null): Specs {
  const event = Object.keys(host.events)[0];
  const events = event ? [event] : [];
  const groupBy = sharedFields(host, events).slice(0, 1);
  const base = { version: 1 as const, code: '', name: '', description: '' };
  const aggregate: AggregateSpec = { events, precondition: null, groupBy, function: 'count', window: { type: 'near', count: 30, unit: 'day' }, maxLag: { count: 3, unit: 'day' } };
  aggregate.maxLag = defaultMaxLag({ ...base, kind: 'aggregate', spec: aggregate }) ?? aggregate.maxLag;
  const trend: TrendSpec = { scope: { events, precondition: null, groupBy, function: 'count' }, algorithm: 'half', range: { count: 30, unit: 'day' }, interval: { count: 1, unit: 'day' }, thresholds: { up: 30, down: 30 }, minTotal: 10, maxLag: { count: 2, unit: 'hour' } };
  trend.maxLag = defaultMaxLag({ ...base, kind: 'trend', spec: trend }) ?? trend.maxLag;
  const provider = Object.keys(host.providers)[0] ?? '';
  const config = defaultProviderConfig(host, provider);
  const key = (event ? host.events[event]?.fields[0] : undefined) ?? '';
  return {
    aggregate,
    trend,
    lookup: { provider, config, key, onMissing: { mode: 'default', value: provider ? sampleValue(providerOutput(host, provider, config)) : '' } },
    expression: { event: event ?? null, expression: '', outputType: 'number', onError: { mode: 'fail' }, tests: [{ inputs: {}, expected: null }] },
    script: { inputs: key ? [{ name: 'value', ref: key }] : [], code: 'function run(input) {\n  return input.value;\n}', outputType: 'string', onError: { mode: 'fail' }, timeoutMs: 50, tests: [{ inputs: { value: '' }, expected: '' }] },
  };
}
/** A definition of `kind` with `spec`; the kind and spec types are checked together. */
export function withKind<K extends VariableKind>(base: Pick<VariableDefinition, 'version' | 'code' | 'name' | 'description'>, kind: K, spec: Specs[K]): VariableDefinition {
  return { ...base, kind, spec } as VariableDefinition;
}
export type VariableSpecs = Specs;
