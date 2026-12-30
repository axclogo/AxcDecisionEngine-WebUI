/**
 * Engine rules the engine enforces but does not publish yet. Each entry copies engine behaviour so the editors can
 * guide the user before the engine rejects the input; the engine stays the judge (`validateVariable`,
 * `validateDecisionSet`). Every entry is listed in docs/ENGINE-REQUESTS.md and is deleted once the engine exports it.
 * No other module may restate these rules.
 * 引擎已执行但尚未公开的规则。这里是唯一的临时副本，仅用于编辑器提前引导，最终判定仍以引擎校验为准；
 * 每一项都登记在 docs/ENGINE-REQUESTS.md，引擎公开后即删除。其他模块不得重复这些规则。
 */
import type { AggregateSpec, Duration, FrequencyUnit, HostCatalog, JsonObject, JsonValue, NaturalUnit, TimeUnit, TrendAlgorithm, TrendScope, TrendSpec, TypedOutput, VariableDefinition } from './protocol';

/** Seconds per time unit, as the engine counts durations (a month is 30 days, a quarter 90, a year 365). */
const TIME_UNIT_SECONDS: Record<TimeUnit, number> = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, quarter: 7776000, year: 31536000 };
export function durationSeconds(value: Duration): number { return value.count * TIME_UNIT_SECONDS[value.unit]; }
/** Largest unit that divides `seconds` evenly, for messages; the engine reports limits in seconds. */
export function largestUnit(seconds: number): TimeUnit {
  const units: TimeUnit[] = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second'];
  return units.find(unit => seconds % TIME_UNIT_SECONDS[unit] === 0) ?? 'second';
}
export function unitSeconds(unit: TimeUnit): number { return TIME_UNIT_SECONDS[unit]; }

/** Units of `current` / `previous` windows (`NaturalUnit` as a runtime list). */
export const NATURAL_UNITS: readonly NaturalUnit[] = ['hour', 'day', 'week', 'month', 'quarter', 'year'];
export function isNaturalUnit(unit: TimeUnit): unit is NaturalUnit { return (NATURAL_UNITS as readonly TimeUnit[]).includes(unit); }

/** Statistics a trend scope may use (`TrendScope['function']` as a runtime list). */
export const TREND_FUNCTIONS: readonly TrendScope['function'][] = ['count', 'sum', 'distinct'];
/** Trend algorithms that read a series (`range` + `interval`); the others compare two periods (`period`). */
export function trendUsesSeries(algorithm: TrendAlgorithm): boolean { return algorithm === 'half' || algorithm === 'slope' || algorithm === 'streak'; }
/** `yoy` compares with the same period an `offset` earlier; only it takes an offset. */
export function trendTakesOffset(algorithm: TrendAlgorithm): boolean { return algorithm === 'yoy'; }
/** The names a trend's two outputs are referenced by in conditions and expressions. */
export function trendOutputNames(code: string): [value: string, category: string] { return [`${code}.value`, `${code}.category`]; }
/** Points of a series trend: `range / interval`, which the engine bounds by `PROTOCOL_CONSTANTS.seriesPoints`. */
export function seriesPointCount(spec: Pick<TrendSpec, 'range' | 'interval'>): number {
  return spec.range && spec.interval ? Math.round(durationSeconds(spec.range) / durationSeconds(spec.interval)) : Number.NaN;
}

/** Longest data lag, in seconds, the engine accepts for a spec (`maxLagTooLong`); `null` when unbounded. */
export function maxLagLimit(spec: AggregateSpec | TrendSpec): number | null {
  if ('window' in spec) return spec.window.type === 'unbounded' ? null : durationSeconds(spec.window);
  const fallback = { count: 1, unit: 'day' } as const;
  return durationSeconds(trendUsesSeries(spec.algorithm) ? spec.interval ?? fallback : spec.period ?? fallback);
}
/** `previous` windows read a closed period and take no `maxLag` (`maxLagNotAllowed`). */
export function windowTakesMaxLag(window: AggregateSpec['window']): boolean { return window.type !== 'previous'; }

/** A channel serves a variable when its lag is at most the variable's `maxLag` (`noChannel` otherwise). */
export function channelMeetsLag(channel: HostCatalog['channels'][number], maxLag: Duration | null): boolean {
  return maxLag === null || durationSeconds(channel.lag) <= durationSeconds(maxLag);
}

/**
 * The order the engine runs one event's strategies in: priority, then code by code point (not locale order).
 * 引擎执行同一事件策略的顺序：优先级，其次按编码码点（不是本地化排序）。
 */
export function runOrder(a: { priority: number; code: string }, b: { priority: number; code: string }): number {
  return a.priority - b.priority || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
}

/** The data-lag rules as a sentence, for the AI assistant's prompt. */
export const MAX_LAG_RULE_TEXT = '累计和趋势必须给 maxLag（null 表示不限），须短于窗口（趋势短于比较周期或点间隔）；上一窗口填 null。';

/** Units of a frequency-control window and its longest span (30 days). */
export const FREQUENCY_UNITS: readonly FrequencyUnit[] = ['minute', 'hour', 'day'];
export const FREQUENCY_MAX_SECONDS = 30 * 86400;
export function frequencyMaxCount(unit: FrequencyUnit): number { return FREQUENCY_MAX_SECONDS / TIME_UNIT_SECONDS[unit]; }

/** A value the engine accepts for `output`: the first enum option, parseable dates, otherwise the type's zero. */
export function sampleValue(output: TypedOutput): JsonValue {
  switch (output.type) {
    case 'enum': return output.options?.[0] ?? '';
    case 'date': return '1970-01-01';
    case 'datetime': return '1970-01-01T00:00:00Z';
    case 'boolean': return false;
    case 'number': return 0;
    case 'array': return [];
    default: return '';
  }
}

/** Aggregations whose snapshot may be `status: 'none'` (no value in the window yet). */
const NO_DATA_FUNCTIONS: ReadonlySet<AggregateSpec['function']> = new Set(['last', 'max', 'min', 'avg']);
export function snapshotMayBeEmpty(def: VariableDefinition): boolean { return def.kind === 'aggregate' && NO_DATA_FUNCTIONS.has(def.spec.function); }

/**
 * The snapshot shape the engine expects for a source variable with nothing counted yet (`snapshotShape` otherwise).
 * Lookups carry only a status and value; aggregates and trends also carry `definitionHash` and `watermark`.
 */
export function emptySnapshot(def: VariableDefinition, definitionHash: string, watermark: string, lookupValue: JsonValue): JsonObject {
  if (def.kind === 'lookup') return { status: 'ok', value: lookupValue };
  const base = { definitionHash, watermark };
  if (def.kind === 'aggregate') {
    const fn = def.spec.function;
    if (NO_DATA_FUNCTIONS.has(fn)) return { ...base, status: 'none' };
    if (fn === 'distinct') return { ...base, status: 'ok', value: 0, currentSeen: false, includesCurrent: false };
    if (fn === 'top_n') return { ...base, status: 'ok', value: [], currentCount: 0, includesCurrent: false };
    return { ...base, status: 'ok', value: 0, includesCurrent: false };
  }
  if (def.kind === 'trend') {
    const spec = def.spec;
    return trendUsesSeries(spec.algorithm)
      ? { ...base, status: 'ok', includesCurrent: false, series: Array.from({ length: Math.max(0, seriesPointCount(spec) || 0) }, () => 0) }
      : { ...base, status: 'ok', includesCurrent: false, current: 0, previous: 0 };
  }
  throw new TypeError(`${def.kind} 变量由引擎计算，没有快照 / ${def.kind} variables have no snapshot`);
}
/** An `ok` snapshot body for an aggregate whose empty snapshot is `none`; `avg` keeps its sum and count. */
export function okSnapshotBody(def: VariableDefinition): JsonObject {
  return def.kind === 'aggregate' && def.spec.function === 'avg' ? { status: 'ok', sum: 0, count: 1, includesCurrent: false } : { status: 'ok', value: null, includesCurrent: false };
}
/** Variable kinds the host reads from outside the engine and that a simulation can therefore replay. */
export function isSourceKind(kind: VariableDefinition['kind']): boolean { return kind === 'aggregate' || kind === 'trend' || kind === 'lookup'; }
