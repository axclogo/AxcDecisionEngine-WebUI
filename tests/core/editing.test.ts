import { describe, expect, it } from 'vitest';
import type { AggregateSpec, Strategy, TrendSpec, VariableDefinition } from '../../src/core';
import { emptyCondition, fromEditorCondition, fromOptionalEditorCondition, hostConditionFields, toConditionCatalog, toEditorCondition } from '../../src/core/condition';
import { changeMode, createStrategy, decisionText, earlierStrategies, editStrategy } from '../../src/core/strategy';
import { aggregationTargets, changeAggregation, changeTrendAlgorithm, changeWindow, createVariableDrafts, dataTypeLabel, formatDuration, formatSeconds, kindLabel, providerOutput, selectedChannel, sharedFields, withKind } from '../../src/core/variable';
import { engine, seedHost, seedSession, seedStrategies } from '../engine';

const host = seedHost();
const aggregate = (): AggregateSpec => ({ events: ['order'], precondition: null, groupBy: ['user'], function: 'count', window: { type: 'near', count: 30, unit: 'day' }, maxLag: { count: 3, unit: 'day' } });
const trend = (): TrendSpec => ({ scope: { events: ['order'], precondition: null, groupBy: ['user'], function: 'sum', target: 'amount' }, algorithm: 'half', range: { count: 30, unit: 'day' }, interval: { count: 1, unit: 'day' }, thresholds: { up: 20, down: 20 }, minTotal: 10, maxLag: { count: 1, unit: 'hour' } });

describe('variable editing', () => {
  it('reads shared fields, aggregation targets and provider outputs from the host', () => {
    expect(sharedFields(host, ['order', 'login'])).toEqual(host.events.order.fields.filter(field => host.events.login.fields.includes(field)));
    expect(sharedFields(host, [])).toEqual([]);
    expect(aggregationTargets(host, 'count', ['order'])).toEqual([]);
    expect(aggregationTargets(host, 'sum', ['order'])).toEqual(['amount']);
    expect(providerOutput(host, 'membership', { source: 'crm' })).toMatchObject({ type: 'enum' });
    expect(providerOutput(host, 'membership', { source: 42 })).toEqual(host.providers.membership.outputType && 'default' in host.providers.membership.outputType ? host.providers.membership.outputType.default : null);
  });
  it('formats durations and labels', () => {
    expect(formatDuration({ count: 2, unit: 'hour' })).toBe('2 小时');
    expect(formatSeconds(7200)).toBe('2 小时');
    expect(formatSeconds(61)).toBe('61 秒');
    expect(formatSeconds(0)).toBe('0 秒');
    expect(dataTypeLabel('enum')).toBe('枚举');
    expect(dataTypeLabel('typedArray')).toBe('typedArray');
    expect(kindLabel('lookup')).toBe('静态');
    expect(kindLabel('future')).toBe('future');
  });
  it('selects the slowest channel that meets the data lag', () => {
    const lags = host.channels.map(channel => channel.lag);
    expect(selectedChannel(host, null)?.id).toBe(host.channels.at(-1)?.id);
    expect(selectedChannel(host, lags[0])?.id).toBe(host.channels[0].id);
    expect(selectedChannel({ ...host, channels: [] }, null)).toBeNull();
  });
  it('switches statistics, windows and trend algorithms without keeping stale fields', () => {
    expect(changeAggregation(aggregate(), 'top_n')).toMatchObject({ function: 'top_n', topN: 5 });
    expect(changeAggregation(changeAggregation(aggregate(), 'top_n'), 'sum')).not.toHaveProperty('topN');
    expect(changeWindow(aggregate(), 'previous', 'minute')).toMatchObject({ spec: { window: { type: 'previous', count: 1, unit: 'day' }, maxLag: null }, notice: expect.stringContaining('不限') });
    expect(changeWindow(aggregate(), 'current', 'hour').spec.window).toEqual({ type: 'current', count: 1, unit: 'hour' });
    expect(changeWindow(aggregate(), 'unbounded', 'day').spec.window).toEqual({ type: 'unbounded' });
    expect(changeWindow(aggregate(), 'near', 'minute').spec.window).toEqual({ type: 'near', count: 1, unit: 'minute' });
    const yoy = changeTrendAlgorithm(trend(), 'yoy');
    expect(yoy).toMatchObject({ algorithm: 'yoy', period: { count: 7, unit: 'day' }, offset: { count: 1, unit: 'year' } });
    expect(yoy).not.toHaveProperty('range');
    expect(changeTrendAlgorithm(yoy, 'mom')).not.toHaveProperty('offset');
    expect(changeTrendAlgorithm(yoy, 'streak')).toMatchObject({ range: { count: 30, unit: 'day' }, interval: { count: 1, unit: 'day' } });
  });
  it('starts every kind from a draft the engine accepts once it has a code, a name and an expression', () => {
    const session = seedSession();
    const drafts = createVariableDrafts(host, def => session.defaultMaxLag(def));
    const base = { version: 1 as const, code: 'draft_probe', name: '草稿', description: '' };
    const defs: VariableDefinition[] = [
      withKind(base, 'aggregate', drafts.aggregate), withKind(base, 'trend', drafts.trend), withKind(base, 'lookup', drafts.lookup),
      withKind(base, 'expression', { ...drafts.expression, expression: 'amount', tests: [{ inputs: { amount: 1 }, expected: 1 }] }),
      withKind(base, 'script', drafts.script),
    ];
    for (const def of defs) expect(engine.validateVariable(def, host, []), def.kind).toEqual([]);
    const empty = createVariableDrafts({ ...host, events: {}, providers: {} }, () => null);
    expect(empty.aggregate.events).toEqual([]);
    expect(empty.lookup.provider).toBe('');
    expect(empty.script.inputs).toEqual([]);
  });
});

describe('strategy editing', () => {
  const base = (): Strategy => ({ ...createStrategy(host), code: 's1', name: 'S1', condition: { combinator: 'and', not: false, rules: [{ field: 'amount', operator: '>', value: 1 }] } });
  it('creates a draft on the first host event', () => {
    expect(createStrategy(host)).toMatchObject({ code: '', status: 'draft', priority: 1, event: Object.keys(host.events)[0], mode: 'normal' });
  });
  it('changing the event clears what read the old event and moves the frequency key to the new event', () => {
    const strategy = { ...base(), frequency: { key: 'amount', window: { count: 1, unit: 'day' as const } } };
    const { strategy: next } = editStrategy(strategy, { type: 'event', event: 'login' }, host);
    expect(next).toMatchObject({ event: 'login', condition: null, plugin: null, pluginCall: null, outputs: strategy.outputs, frequency: { key: host.events.login.fields[0] } });
    const branches = editStrategy(changeMode(strategy, 'branches').strategy, { type: 'event', event: 'login' }, host).strategy;
    expect(branches.branches).toEqual([{ condition: emptyCondition(), outputs: strategy.outputs }]);
  });
  it('switches modes, keeping the first branch and reporting what was dropped', () => {
    const branched = changeMode(base(), 'branches').strategy;
    expect(branched).toMatchObject({ mode: 'branches', condition: null, outputs: null, branches: [{ condition: base().condition }] });
    const more = editStrategy(editStrategy(branched, { type: 'addBranch' }, host).strategy, { type: 'else', outputs: { labels: [], decision: 'PASS', interrupt: false } }, host).strategy;
    const normal = changeMode(more, 'normal');
    expect(normal.strategy).toMatchObject({ mode: 'normal', condition: base().condition, branches: null, else: null });
    expect(normal.notice).toBe('已清除不再可用的 1 个分支和 Else。');
    expect(changeMode({ ...base(), plugin: { version: 1 } }, 'branches').notice).toContain('插件');
    expect(changeMode(base(), 'normal').strategy).toEqual(base());
  });
  it('edits branches, plugins and frequency', () => {
    const branched = changeMode(base(), 'branches').strategy;
    const two = editStrategy(branched, { type: 'addBranch' }, host).strategy;
    expect(two.branches).toHaveLength(2);
    const outputs = { labels: ['A'], decision: null, interrupt: false };
    expect(editStrategy(two, { type: 'branch', index: 1, branch: { condition: emptyCondition(), outputs } }, host).strategy.branches?.[1].outputs).toEqual(outputs);
    expect(editStrategy(two, { type: 'removeBranch', index: 0 }, host).strategy.branches).toHaveLength(1);
    expect(editStrategy(two, { type: 'else', outputs: null }, host).strategy.else).toBeNull();
    const plugin = editStrategy(base(), { type: 'usePlugin', plugin: { version: 1 } }, host).strategy;
    expect(plugin).toMatchObject({ condition: null, plugin: { version: 1 }, pluginCall: 'lazy' });
    expect(editStrategy(plugin, { type: 'plugin', plugin: { version: 2 } }, host).strategy.plugin).toEqual({ version: 2 });
    expect(editStrategy(plugin, { type: 'useCondition' }, host).strategy).toMatchObject({ plugin: null, pluginCall: null });
    expect(editStrategy(base(), { type: 'frequency', frequency: null }, host).strategy.frequency).toBeNull();
    expect(editStrategy(base(), { type: 'patch', patch: { name: 'x' } }, host).strategy.name).toBe('x');
    expect(editStrategy(base(), { type: 'condition', condition: emptyCondition() }, host).strategy.condition).toEqual(emptyCondition());
    expect(editStrategy(base(), { type: 'outputs', outputs }, host).strategy.outputs).toEqual(outputs);
  });
  it('finds the strategies that run before a draft, in run order', () => {
    const strategies = seedStrategies();
    const draft = { ...strategies[0], code: 'zz', priority: 30 };
    expect(earlierStrategies(draft, strategies)).toEqual(['high_value_order', 'risky_channel_order']);
    expect(earlierStrategies({ ...draft, event: 'login' }, strategies)).toEqual([]);
  });
  it('describes final decisions by host decision level', () => {
    expect(decisionText({ hit: false, decision: null }, host)).toBe('未命中');
    expect(decisionText({ hit: true, decision: null }, host)).toBe('命中（无决策等级）');
    expect(decisionText({ hit: true, decision: host.decisionLevels[0].id }, host)).toBe(host.decisionLevels[0].label);
    expect(decisionText({ hit: true, decision: 'UNKNOWN' }, host)).toBe('UNKNOWN');
  });
});

describe('condition adapter', () => {
  it('passes stored groups to the editor and starts anything else empty', () => {
    const group = { combinator: 'or', not: true, rules: [{ field: 'amount', operator: '>', value: 1 }] };
    expect(toEditorCondition(group)).toBe(group);
    expect(toEditorCondition(null)).toEqual({ combinator: 'and', not: false, rules: [] });
    expect(toEditorCondition({ rules: 'x' })).toEqual({ combinator: 'and', not: false, rules: [] });
    expect(fromEditorCondition(toEditorCondition(group))).toBe(group);
    expect(fromOptionalEditorCondition({ combinator: 'and', not: false, rules: [] })).toBeNull();
  });
  it('builds editor fields from host fields and from the engine catalog', () => {
    expect(hostConditionFields(host, ['amount', 'channel', 'missing'])).toEqual([
      { name: 'amount', label: host.fields.amount.label, dataType: 'number' },
      { name: 'channel', label: host.fields.channel.label, dataType: 'enum', options: (host.fields.channel.options ?? []).map(value => ({ value, label: value })) },
    ]);
    expect(toConditionCatalog({ fields: [{ name: 'a', label: 'A' }, { name: 'b', label: 'B', dataType: 'number' }] })).toEqual({ fields: [{ name: 'a', label: 'A', dataType: 'string', options: undefined }, { name: 'b', label: 'B', dataType: 'number' }] });
    expect(toConditionCatalog({})).toEqual({ fields: [] });
  });
});
