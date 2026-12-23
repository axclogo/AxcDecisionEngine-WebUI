import { describe, expect, it } from 'vitest';
import { aggregationTargets, changeAggregation, changeTrendAlgorithm, changeWindow, createVariableDrafts, durationSeconds, formatDuration, formatSeconds, maxLagLimit, providerOutputType, selectedChannel, seriesPointCount, sharedFields, zeroValue } from '../src/core/variable';
import type { AggregateSpec, TrendSpec, VariableDefinition } from '../src/core';
import { demoHost } from './host-seed';
import { mockEngine } from './mock-engine';

const host = demoHost();
const aggregate = (): AggregateSpec => ({ events: ['order'], precondition: null, groupBy: ['user'], function: 'count', window: { type: 'near', count: 30, unit: 'day' }, maxLag: { count: 3, unit: 'day' } });
const trend = (): TrendSpec => ({ scope: { events: ['order'], precondition: null, groupBy: ['user'], function: 'sum', target: 'amount' }, algorithm: 'half', range: { count: 30, unit: 'day' }, interval: { count: 1, unit: 'day' }, thresholds: { up: 20, down: 20 }, minTotal: 10, maxLag: { count: 1, unit: 'hour' } });

describe('core variable helpers', () => {
  it('computes shared fields, targets, and provider output descriptors', () => {
    expect(sharedFields(host, ['order', 'login'])).toEqual(['user', 'channel', 'region', 'createdAt']);
    expect(sharedFields(host, [])).toEqual([]);
    expect(aggregationTargets(host, 'sum', ['order', 'login'])).toEqual([]);
    expect(aggregationTargets(host, 'distinct', ['order', 'login'])).toEqual(['user', 'channel', 'region']);
    expect(providerOutputType(host, 'risk', { model: 'rules' })).toBe('number');
    expect(providerOutputType(host, 'membership', { source: 'crm' })).toBe('enum');
    expect(providerOutputType(host, 'membership', { source: 'legacy' })).toBe('string');
    expect(providerOutputType(host, 'membership', {})).toBe('string');
  });
  it('handles zero values and duration formatting', () => {
    expect(zeroValue('boolean')).toBe(false); expect(zeroValue('array')).toEqual([]); expect(zeroValue('number')).toBe(0);
    expect(durationSeconds({ count: 2, unit: 'hour' })).toBe(7200);
    expect(formatDuration({ count: 2, unit: 'hour' })).toBe('2 时');
    expect(formatSeconds(7200)).toBe('2 时');
    expect(formatSeconds(61)).toBe('61 秒');
  });
  it('calculates max lag limits and selects the freshest eligible channel', () => {
    expect(maxLagLimit({ version: 1, code: 'a', name: 'a', description: '', kind: 'aggregate', spec: aggregate() })).toBe(30 * 86400);
    expect(maxLagLimit({ version: 1, code: 'b', name: 'b', description: '', kind: 'trend', spec: trend() })).toBe(86400);
    expect(selectedChannel(host, { count: 3, unit: 'day' })?.id).toBe('daily');
    expect(selectedChannel(host, { count: 1, unit: 'minute' })?.id).toBe('realtime');
    expect(selectedChannel(host, null)?.id).toBe('daily');
    expect(selectedChannel({ ...host, channels: [] }, null)).toBeNull();
  });
  it('changes aggregation/window/trend drafts without mutating input', () => {
    const scope = aggregate();
    expect(changeAggregation(scope, 'top_n')).toMatchObject({ function: 'top_n', topN: 5 });
    expect(changeAggregation(changeAggregation(scope, 'top_n'), 'sum').topN).toBeUndefined();
    expect(scope.function).toBe('count');
    expect(changeWindow(aggregate(), 'previous', 'day')).toMatchObject({ spec: { maxLag: null }, notice: expect.any(String) });
    expect(changeWindow(aggregate(), 'current', 'minute').spec.window).toEqual({ type: 'current', count: 1, unit: 'day' });
    expect(changeWindow(aggregate(), 'unbounded', 'day').spec.window).toEqual({ type: 'unbounded' });
    expect(changeTrendAlgorithm(trend(), 'yoy')).toMatchObject({ algorithm: 'yoy', offset: { count: 1, unit: 'year' } });
    expect(changeTrendAlgorithm(trend(), 'yoy').range).toBeUndefined();
    expect(seriesPointCount(trend())).toBe(30);
  });
  it('builds all five valid variable drafts with engine-suggested max lag', () => {
    const drafts = createVariableDrafts(host, mockEngine.defaultMaxLag);
    expect(Object.keys(drafts)).toEqual(['aggregate', 'trend', 'lookup', 'expression', 'script']);
    drafts.expression = { ...drafts.expression as Extract<VariableDefinition, { kind: 'expression' }>['spec'], expression: 'amount + 1' };
    const definitions = Object.entries(drafts).map(([kind, spec], index) => ({ version: 1 as const, code: `v_${index}`, name: `v${index}`, description: '', kind, spec } as VariableDefinition));
    expect(definitions.every(def => mockEngine.validateVariable(def, host, definitions).length === 0)).toBe(true);
  });
});
