/**
 * The SDK copies a few engine rules the engine does not publish (src/core/engine-rules.ts). Each copy is checked here
 * against the real engine, so a change in the engine fails these tests instead of drifting silently.
 * 引擎未公开、SDK 暂时复制的规则逐条与真实引擎对照；引擎一变，这里即失败。
 */
import { describe, expect, it } from 'vitest';
import type { AggregateSpec, Strategy, TimeUnit, TrendSpec, VariableDefinition } from '../../src/core';
import {
  channelMeetsLag, durationSeconds, emptySnapshot, FREQUENCY_UNITS, frequencyMaxCount, isNaturalUnit, maxLagLimit, NATURAL_UNITS, okSnapshotBody,
  runOrder, sampleValue, seriesPointCount, snapshotMayBeEmpty, TREND_FUNCTIONS, trendTakesOffset, trendUsesSeries, windowTakesMaxLag,
} from '../../src/core/engine-rules';
import { providerOutput } from '../../src/core/variable';
import { engine, rawEngine, seedDefinitions, seedHost, seedStrategies } from '../engine';

const host = seedHost();
const UNITS = engine.PROTOCOL_CONSTANTS.timeUnits;
const variable = <K extends VariableDefinition['kind']>(kind: K, spec: Extract<VariableDefinition, { kind: K }>['spec']) => ({ version: 1, code: 'probe', name: '探测', description: '', kind, spec }) as VariableDefinition;
const aggregate = (patch: Partial<AggregateSpec> = {}) => variable('aggregate', { events: ['order'], precondition: null, groupBy: ['user'], function: 'count', window: { type: 'near', count: 10, unit: 'minute' }, maxLag: null, ...patch });
const trend = (patch: Partial<TrendSpec> = {}) => variable('trend', { scope: { events: ['order'], precondition: null, groupBy: ['user'], function: 'count' }, algorithm: 'half', range: { count: 30, unit: 'day' }, interval: { count: 1, unit: 'day' }, thresholds: { up: 1, down: 1 }, minTotal: 1, maxLag: null, ...patch });
const codes = (def: VariableDefinition) => engine.validateVariable(def, host, []).map(issue => issue.code);
const issue = (def: VariableDefinition, code: string) => engine.validateVariable(def, host, []).find(item => item.code === code);

describe('durations and data lag', () => {
  it('counts every unit as the engine does: the engine reports a window as its maxLag limit in seconds', () => {
    for (const unit of UNITS) {
      const window = { type: 'near' as const, count: 2, unit };
      expect(issue(aggregate({ window, maxLag: window }), 'maxLagTooLong')?.params.limit, unit).toBe(durationSeconds(window));
    }
  });
  it('maxLag must stay below the limit maxLagLimit gives', () => {
    for (const def of [aggregate({ window: { type: 'near', count: 3, unit: 'hour' } }), trend(), trend({ algorithm: 'mom', range: undefined, interval: undefined, period: { count: 7, unit: 'day' } })]) {
      const spec = def.spec as AggregateSpec | TrendSpec;
      const limit = maxLagLimit(spec)!;
      expect(codes({ ...def, spec: { ...spec, maxLag: { count: limit - 1, unit: 'second' } } } as VariableDefinition)).not.toContain('maxLagTooLong');
      expect(issue({ ...def, spec: { ...spec, maxLag: { count: limit, unit: 'second' } } } as VariableDefinition, 'maxLagTooLong')?.params.limit).toBe(limit);
    }
    expect(maxLagLimit(aggregate({ window: { type: 'unbounded' } }).spec as AggregateSpec)).toBeNull();
  });
  it('previous windows take no maxLag', () => {
    expect(windowTakesMaxLag({ type: 'previous', count: 1, unit: 'day' })).toBe(false);
    expect(codes(aggregate({ window: { type: 'previous', count: 1, unit: 'day' }, maxLag: { count: 1, unit: 'minute' } }))).toContain('maxLagNotAllowed');
    for (const type of ['near', 'current'] as const) expect(windowTakesMaxLag({ type, count: 1, unit: 'day' })).toBe(true);
  });
});

describe('windows and trends', () => {
  it('natural units are exactly the units current windows accept', () => {
    for (const unit of UNITS) {
      const accepted = !codes(aggregate({ window: { type: 'current', count: 1, unit: unit as 'day' } })).includes('windowNotAllowed');
      expect(isNaturalUnit(unit), unit).toBe(accepted);
    }
    expect([...NATURAL_UNITS]).toEqual(UNITS.filter(isNaturalUnit));
  });
  it('trend scopes accept exactly the trend statistics', () => {
    for (const fn of Object.keys(host.aggregations)) {
      const target = host.aggregations[fn].targetTypes ? (fn === 'distinct' || fn === 'top_n' || fn === 'last' ? 'user' : 'amount') : undefined;
      const def = trend({ scope: { events: ['order'], precondition: null, groupBy: ['user'], function: fn as 'count', ...(target ? { target } : {}) } });
      expect((TREND_FUNCTIONS as readonly string[]).includes(fn), fn).toBe(!codes(def).includes('trendNeedsNumber'));
    }
  });
  it('counts series points as the engine does, and only series algorithms read them', () => {
    const short = trend({ range: { count: 3, unit: 'day' } });
    expect(issue(short, 'seriesPoints')?.params.points).toBe(seriesPointCount(short.spec as TrendSpec));
    expect(seriesPointCount(trend({ range: { count: 1, unit: 'month' } }).spec as TrendSpec)).toBe(30);
    expect(codes(trend({ range: { count: 1, unit: 'month' } }))).not.toContain('seriesPoints');
  });
  it('each algorithm reads exactly the durations the engine requires of it', () => {
    for (const algorithm of engine.PROTOCOL_CONSTANTS.trendAlgorithms) {
      const required = engine.validateVariable(trend({ algorithm, range: undefined, interval: undefined }), host, []).filter(item => item.code === 'required').map(item => item.path.at(-1));
      expect(required.includes('range') && required.includes('interval'), algorithm).toBe(trendUsesSeries(algorithm));
      expect(required.includes('period'), algorithm).toBe(!trendUsesSeries(algorithm));
      expect(required.includes('offset'), algorithm).toBe(trendTakesOffset(algorithm));
    }
  });
});

describe('channels and run order', () => {
  it('a channel serves a variable exactly when the engine finds no noChannel', () => {
    const fastest = host.channels.map(channel => durationSeconds(channel.lag)).sort((a, b) => a - b)[0];
    for (const seconds of [fastest - 1, fastest, fastest + 1]) {
      const maxLag = { count: seconds, unit: 'second' as const };
      const served = host.channels.some(channel => channelMeetsLag(channel, maxLag));
      expect(codes(aggregate({ window: { type: 'near', count: 30, unit: 'day' }, maxLag })).includes('noChannel'), String(seconds)).toBe(!served);
    }
  });
  it('orders strategies as the engine runs them: priority, then code by code point', () => {
    const base = { ...seedStrategies()[1], status: 'online' as const, frequency: null };
    const strategies = ['ab_x', 'ab1', 'aa', 'a_b', 'a9', 'ba', 'zz'].map((code, index) => ({ ...base, code, priority: code === 'zz' ? 1 : 5 + (index % 2) }));
    const compiled = rawEngine.compile({ version: 1, strategies }, host, seedDefinitions());
    if (compiled.status !== 'ok') throw new Error(JSON.stringify(compiled.issues));
    const step = rawEngine.decide(compiled.compiled, { eventCode: 'order', eventId: 'order-probe', eventRecord: { amount: 1 }, snapshot: { fields: { amount: 1 }, variables: {} }, frequencyExecuted: [], decidedAt: '2026-01-01T00:00:00Z' });
    if (step.status !== 'done') throw new Error('paused');
    expect(step.result.strategies.map(item => item.code)).toEqual([...strategies].sort(runOrder).map(item => item.code));
  });
});

describe('frequency control', () => {
  const strategy = (window: { count: number; unit: TimeUnit }) => ({ ...seedStrategies()[0], frequency: { key: 'user', window } }) as Strategy;
  const setCodes = (item: Strategy) => engine.validateDecisionSet({ version: 1, strategies: [item] }, host, seedDefinitions()).map(found => found.code);
  it('accepts its units up to 30 days and nothing else', () => {
    for (const unit of UNITS) {
      const allowed = (FREQUENCY_UNITS as readonly string[]).includes(unit);
      expect(setCodes(strategy({ count: 1, unit })).length === 0, unit).toBe(allowed);
      if (!allowed) continue;
      const max = frequencyMaxCount(unit as 'day');
      expect(setCodes(strategy({ count: max, unit })), unit).toEqual([]);
      expect(setCodes(strategy({ count: max + 1, unit })), unit).toEqual(['outOfRange']);
    }
  });
});

describe('sample values and snapshots', () => {
  it('sample values are defaults the engine accepts for every provider output', () => {
    for (const [provider, item] of Object.entries(host.providers)) for (const option of item.config[0]?.options ?? [undefined]) {
      const config = option === undefined ? {} : { [item.config[0].key]: option };
      const def = variable('lookup', { provider, config, key: 'user', onMissing: { mode: 'default', value: sampleValue(providerOutput(host, provider, config)) } });
      expect(codes(def), `${provider} ${option}`).toEqual([]);
    }
    for (const type of engine.PROTOCOL_CONSTANTS.outputTypes) {
      const def = variable('expression', { event: 'order', expression: 'amount', outputType: type, onError: { mode: 'default', value: sampleValue({ type }) }, tests: [{ inputs: { amount: 1 }, expected: 1 }] });
      expect(codes(def), type).not.toContain('defaultValueType');
    }
  });
  it('empty snapshots have the shape the engine decides with, for every source kind and statistic', () => {
    const at = '2026-01-01T00:00:00Z';
    const targets: Record<string, string | undefined> = { count: undefined, distinct: 'user', sum: 'amount', max: 'amount', min: 'amount', avg: 'amount', last: 'amount', top_n: 'user' };
    const sources: VariableDefinition[] = [
      ...Object.keys(host.aggregations).map(fn => ({ ...aggregate({ function: fn as 'count', ...(targets[fn] ? { target: targets[fn] } : {}), ...(fn === 'top_n' ? { topN: 3 } : {}), window: { type: 'near', count: 1, unit: 'day' } }), code: `agg_${fn}` })),
      ...engine.PROTOCOL_CONSTANTS.trendAlgorithms.map(algorithm => ({ ...trend({ algorithm, ...(trendUsesSeries(algorithm) ? {} : { range: undefined, interval: undefined, period: { count: 7, unit: 'day' }, ...(algorithm === 'yoy' ? { offset: { count: 1, unit: 'year' } } : {}) }) }), code: `trend_${algorithm}` })),
      { ...variable('lookup', { provider: 'risk', config: { model: 'rules' }, key: 'user', onMissing: { mode: 'fail' } }), code: 'lookup_risk' },
    ];
    const rules = sources.map(def => ({ field: def.kind === 'trend' ? `${def.code}.category` : def.code, operator: 'notNull', value: null }));
    const strategy: Strategy = { ...seedStrategies()[0], status: 'online', frequency: null, condition: { combinator: 'or', not: false, rules } };
    const compiled = rawEngine.compile({ version: 1, strategies: [strategy] }, host, sources);
    expect(compiled.status, JSON.stringify(compiled)).toBe('ok');
    if (compiled.status !== 'ok') return;
    const eventRecord = { user: 'u-1', amount: 5, channel: 'app', region: 'sh' };
    const plan = rawEngine.plan(compiled.compiled, 'order', 'evt', eventRecord);
    const variables = Object.fromEntries(sources.map(def => [def.code, emptySnapshot(def, engine.definitionHash(def), at, def.kind === 'lookup' ? sampleValue(providerOutput(host, def.spec.provider, def.spec.config)) : null)]));
    const decided = (snapshots: typeof variables) => rawEngine.decide(compiled.compiled, { eventCode: 'order', eventId: 'evt', eventRecord, snapshot: { fields: Object.fromEntries(plan.fields.map(name => [name, eventRecord[name as keyof typeof eventRecord]])), variables: snapshots }, frequencyExecuted: [], decidedAt: at });
    const step = decided(variables);
    expect(step.status).toBe('done');
    // An `ok` body replaces `none` for the statistics whose empty snapshot has no value.
    const ok = Object.fromEntries(sources.filter(snapshotMayBeEmpty).map(def => [def.code, { ...variables[def.code], ...okSnapshotBody(def) }]));
    expect(Object.keys(ok).sort()).toEqual(['agg_avg', 'agg_last', 'agg_max', 'agg_min']);
    expect(decided({ ...variables, ...ok }).status).toBe('done');
  });
  it('expressions and scripts have no snapshot', () => {
    const def = variable('expression', { event: 'order', expression: 'amount', outputType: 'number', onError: { mode: 'fail' }, tests: [] });
    expect(() => emptySnapshot(def, '', '', null)).toThrow(TypeError);
  });
});
