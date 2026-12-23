import type { AggregateSpec, DataType, Duration, HostCatalog, Scope, TimeUnit, TrendSpec, VariableDefinition, VariableKind } from './protocol';

export const TIME_UNIT_SECONDS: Record<TimeUnit, number> = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, quarter: 7776000, year: 31536000 };
export const NATURAL_UNITS: TimeUnit[] = ['hour', 'day', 'week', 'month', 'quarter', 'year'];
export const TIME_UNIT_LABELS: Record<TimeUnit, string> = { second: '秒', minute: '分', hour: '时', day: '天', week: '周', month: '月', quarter: '季', year: '年' };
export const KIND_LABELS: Record<VariableKind, { label: string; priority: number }> = { aggregate: { label: '累计', priority: 1 }, trend: { label: '趋势', priority: 1 }, lookup: { label: '静态', priority: 1 }, expression: { label: '表达式', priority: 2 }, script: { label: '脚本', priority: 3 } };

export function sharedFields(host: HostCatalog, events: string[]): string[] {
  if (!events.length) return [];
  return events[0] ? (host.events[events[0]]?.fields ?? []).filter(field => events.every(event => host.events[event]?.fields.includes(field))) : [];
}

export function aggregationTargets(host: HostCatalog, fn: string, events: string[]): string[] {
  const aggregation = host.aggregations[fn];
  return aggregation?.targetTypes ? sharedFields(host, events).filter(field => aggregation.targetTypes!.includes(host.fields[field].dataType)) : [];
}

export function providerOutputType(host: HostCatalog, provider: string, config: Record<string, string>): DataType {
  const output = host.providers[provider].outputType;
  return 'byConfigKey' in output ? (output.map[config[output.byConfigKey]] ?? output.default).type : output.type;
}

export function zeroValue(type: DataType): unknown {
  return type === 'boolean' ? false : type === 'number' ? 0 : type === 'array' ? [] : '';
}

export function durationSeconds(value: Duration): number { return value.count * TIME_UNIT_SECONDS[value.unit]; }
export function formatDuration(value: Duration): string { return `${value.count} ${TIME_UNIT_LABELS[value.unit]}`; }
export function formatSeconds(seconds: number): string {
  if (seconds === 0) return '0 秒';
  const units: TimeUnit[] = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second'];
  const unit = units.find(candidate => seconds % TIME_UNIT_SECONDS[candidate] === 0) ?? 'second';
  return `${seconds / TIME_UNIT_SECONDS[unit]} ${TIME_UNIT_LABELS[unit]}`;
}

export function maxLagLimit(def: VariableDefinition): number | null {
  if (def.kind === 'aggregate') {
    const window = (def.spec as AggregateSpec).window;
    return window.type === 'unbounded' ? null : durationSeconds(window);
  }
  if (def.kind === 'trend') {
    const spec = def.spec as TrendSpec;
    return durationSeconds(spec.algorithm === 'mom' || spec.algorithm === 'yoy' ? spec.period! : spec.interval!);
  }
  return null;
}

export function selectedChannel(host: HostCatalog, maxLag: Duration | null) {
  if (!host.channels.length) return null;
  const candidates = maxLag === null ? host.channels : host.channels.filter(channel => durationSeconds(channel.lag) <= durationSeconds(maxLag));
  return [...candidates].sort((a, b) => durationSeconds(a.lag) - durationSeconds(b.lag)).at(-1) ?? null;
}

export function changeAggregation(scope: Scope, fn: string): Scope {
  const next = { ...scope, function: fn as Scope['function'] };
  if (fn !== 'top_n') delete next.topN;
  else next.topN ??= 5;
  return next;
}

export function changeWindow(spec: AggregateSpec, type: AggregateSpec['window']['type'], unit: TimeUnit): { spec: AggregateSpec; notice?: string } {
  const next: AggregateSpec = { ...spec };
  if (type === 'unbounded') next.window = { type };
  else if (type === 'near') next.window = { type, count: 1, unit };
  else next.window = { type, count: 1, unit: NATURAL_UNITS.includes(unit) ? unit : 'day' };
  if (type === 'previous') {
    next.maxLag = null;
    return { spec: next, notice: '“上一”窗口不配数据新鲜度，已改为不限。' };
  }
  return { spec: next };
}

export function changeTrendAlgorithm(spec: TrendSpec, algorithm: TrendSpec['algorithm']): TrendSpec {
  const next: TrendSpec = { ...spec, algorithm };
  delete next.period; delete next.offset; delete next.range; delete next.interval;
  if (algorithm === 'mom') next.period = { count: 7, unit: 'day' };
  if (algorithm === 'yoy') { next.period = { count: 7, unit: 'day' }; next.offset = { count: 1, unit: 'year' }; }
  if (algorithm === 'half' || algorithm === 'slope' || algorithm === 'streak') {
    next.range = { count: 30, unit: 'day' }; next.interval = { count: 1, unit: 'day' };
  }
  return next;
}

export function seriesPointCount(spec: TrendSpec): number {
  return Math.round(durationSeconds(spec.range!) / durationSeconds(spec.interval!));
}

export function createVariableDrafts(host: HostCatalog, defaultMaxLag: (def: VariableDefinition) => Duration | null): Record<VariableKind, VariableDefinition['spec']> {
  const events = Object.keys(host.events);
  const event = events[0];
  const groupBy = event ? sharedFields(host, [event]) : [];
  const aggregate: AggregateSpec = { events: event ? [event] : [], precondition: null, groupBy: groupBy.slice(0, 1), function: 'count', window: { type: 'near', count: 30, unit: 'day' }, maxLag: { count: 3, unit: 'day' } };
  aggregate.maxLag = defaultMaxLag({ kind: 'aggregate', spec: aggregate } as VariableDefinition) ?? aggregate.maxLag;
  const trend: TrendSpec = { scope: { events: event ? [event] : [], precondition: null, groupBy: groupBy.slice(0, 1), function: 'count' }, algorithm: 'half', range: { count: 30, unit: 'day' }, interval: { count: 1, unit: 'day' }, thresholds: { up: 30, down: 30 }, minTotal: 10, maxLag: { count: 2, unit: 'hour' } };
  trend.maxLag = defaultMaxLag({ kind: 'trend', spec: trend } as VariableDefinition) ?? trend.maxLag;
  const provider = Object.keys(host.providers)[0] ?? '';
  const config = Object.fromEntries((host.providers[provider]?.config ?? []).map(item => [item.key, item.options[0]]));
  const key = (event ? host.events[event]?.fields[0] : undefined) ?? groupBy[0] ?? '';
  const lookup = { provider, config, key, onMissing: { mode: 'default' as const, value: zeroValue(provider ? providerOutputType(host, provider, config) : 'string') } };
  const expression = { event: event ?? null, expression: '', outputType: 'number' as const, onError: { mode: 'fail' as const }, tests: [{ inputs: {}, expected: null }] };
  const script = { inputs: key ? [{ name: 'value', ref: key }] : [], code: 'function run(input) {\n  return input.value;\n}', outputType: 'string' as const, onError: { mode: 'fail' as const }, timeoutMs: 50, tests: [{ inputs: { value: '' }, expected: '' }] };
  return { aggregate, trend, lookup, expression, script };
}
