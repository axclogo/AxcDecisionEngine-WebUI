import { describe, expect, it } from 'vitest';
import type { AggregateSpec, TrendSpec } from './protocol';
import { changeTrendAlgorithm, changeWindow, createVariableDrafts, maxLagLimit, selectedChannel, seriesPointCount, sharedFields } from './variable';
import type { HostCatalog } from './protocol';

const host: HostCatalog = {
  protocolVersion: 1, timezone: 'Asia/Shanghai', fields: { a: { label: 'A', dataType: 'string' }, b: { label: 'B', dataType: 'number' } },
  events: { one: { label: 'One', fields: ['a', 'b'] }, two: { label: 'Two', fields: ['a'] } },
  aggregations: {}, providers: {}, expression: { functions: [], methods: [] },
  channels: [{ id: 'fast', label: 'Fast', lag: { count: 2, unit: 'second' } }, { id: 'slow', label: 'Slow', lag: { count: 1, unit: 'minute' } }],
  decisionLevels: [], labelRule: { pattern: '', maxLength: 32, maxCount: 10 },
};
const aggregate = (window: AggregateSpec['window']): AggregateSpec => ({ events: ['one'], precondition: null, groupBy: ['a'], function: 'count', window, maxLag: null });

describe('variable protocol helpers', () => {
  it('intersects event fields in host order', () => {
    expect(sharedFields(host, ['one', 'two'])).toEqual(['a']);
  });
  it('normalizes windows and clears maxLag for previous', () => {
    expect(changeWindow(aggregate({ type: 'near', count: 10, unit: 'minute' }), 'unbounded', 'minute').spec.window).toEqual({ type: 'unbounded' });
    const previous = changeWindow(aggregate({ type: 'near', count: 10, unit: 'minute' }), 'previous', 'minute');
    expect(previous.spec.window).toEqual({ type: 'previous', count: 1, unit: 'day' });
    expect(previous.spec.maxLag).toBeNull();
    expect(previous.notice).toContain('已改为不限');
  });
  it('switches trend field groups without retaining incompatible keys', () => {
    const base: TrendSpec = { scope: { events: ['one'], precondition: null, groupBy: ['a'], function: 'count' }, algorithm: 'mom', period: { count: 7, unit: 'day' }, thresholds: { up: 1, down: 1 }, minTotal: 1, maxLag: null };
    const series = changeTrendAlgorithm(base, 'half');
    expect(series.period).toBeUndefined();
    expect(seriesPointCount(series)).toBe(30);
    const yoy = changeTrendAlgorithm(series, 'yoy');
    expect(yoy.range).toBeUndefined();
    expect(yoy.offset).toEqual({ count: 1, unit: 'year' });
  });
  it('creates invalid but renderable drafts for an empty host catalog', () => {
    const drafts = createVariableDrafts({ ...host, events: {}, providers: {} }, () => null);
    expect((drafts.aggregate as AggregateSpec).events).toEqual([]);
    expect((drafts.trend as TrendSpec).scope.events).toEqual([]);
    expect((drafts.lookup as { provider: string }).provider).toBe('');
    expect((drafts.script as { inputs: unknown[] }).inputs).toEqual([]);
  });
  it('selects the slowest eligible channel', () => {
    expect(selectedChannel(host, { count: 5, unit: 'second' })?.id).toBe('fast');
    expect(selectedChannel(host, null)?.id).toBe('slow');
    expect(maxLagLimit({ version: 1, code: 'a', name: 'A', description: '', kind: 'aggregate', spec: aggregate({ type: 'near', count: 10, unit: 'minute' }) })).toBe(600);
  });
});
