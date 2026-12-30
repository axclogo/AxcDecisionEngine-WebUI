import { describe, expect, it } from 'vitest';
import type { ConditionReport } from '@axclogo/uikit/report';
import { executionReport } from '../../src/core/report';
import type { Strategy, StrategyRecord, TraceDetail } from '../../src/core';
import { seedHost as demoHost } from '../engine';

const outputs = { labels: ['HIGH_VALUE'], decision: 'PENDING', interrupt: true };
const report = (matched: boolean): ConditionReport => ({
  schemaVersion: 1, matched, decisiveRules: [{ path: ['rules', 0], matched }],
  trace: { kind: 'group', path: [], combinator: 'and', negated: false, rawMatched: matched, status: matched ? 'matched' : 'notMatched', children: [
    { kind: 'rule', path: ['rules', 0], field: 'amount', label: '金额', dataType: 'number', operator: '>=', valueSource: 'value', value: 1000, status: matched ? 'matched' : 'notMatched', operands: { actual: 1280, expected: 1000 } },
  ] },
});
const strategy = (code: string, patch: Partial<Strategy> = {}): Strategy => ({
  code, name: `策略 ${code}`, description: '', event: 'order', status: 'online', priority: 10, mode: 'normal',
  condition: { combinator: 'and', not: false, rules: [] }, plugin: null, outputs, branches: null, else: null, frequency: null, pluginCall: null, ...patch,
});
const trace = (code: string, patch: Partial<StrategyRecord>): StrategyRecord => ({
  code, status: 'online', priority: 10, conclusion: 'miss', reason: null, branch: null, outputs: null, trace: null, plugin: null, ...patch,
});
const detail = (strategies: Strategy[], traces: StrategyRecord[], hit = false): TraceDetail => ({
  eventCode: 'order', eventId: 'evt-1', source: 'live', eventRecord: {}, strategies, variables: [],
  result: { protocolVersion: 1, setVersion: 'v1', eventCode: 'order', eventId: 'evt-1', decidedAt: '2026-01-01T00:00:00Z', hit, decision: hit ? 'PENDING' : null, labels: [], incomplete: false, strategies: traces, variables: [], frequencyMarks: [] },
});

describe('executionReport', () => {
  it('maps a hit condition strategy to one selected If branch with its engine report', () => {
    const matched = report(true);
    const envelope = executionReport(detail([strategy('a')], [trace('a', { conclusion: 'hit', outputs, trace: { type: 'condition', report: matched } })], true), demoHost());
    expect(envelope).toMatchObject({ schemaVersion: 1, executionId: 'evt-1', status: 'completed', finalDecision: { label: '待定' } });
    expect(envelope.strategies[0]).toMatchObject({ strategyId: 'a', version: 'v1', name: '策略 a', executionOrder: 1, mode: '普通 · 运行中', selectedBranchId: 'if' });
    expect(envelope.strategies[0].branches).toEqual([{ branchId: 'if', label: 'If', configuredDecision: { label: '待定' }, description: '标签 HIGH_VALUE；命中后中断', outcome: { status: 'evaluated', report: matched } }]);
  });
  it('marks branches after the selected one as skipped and selects Else only when the engine chose it', () => {
    const branches = [{ condition: {}, outputs }, { condition: {}, outputs }, { condition: {}, outputs }] as Strategy['branches'];
    const definition = strategy('b', { mode: 'branches', condition: null, branches, else: { outputs } });
    const hitSecond = executionReport(detail([definition], [trace('b', { conclusion: 'hit', branch: 1, trace: { type: 'branches', reports: [report(false), report(true)] } })], true), demoHost());
    expect(hitSecond.strategies[0].selectedBranchId).toBe('branch-1');
    expect(hitSecond.strategies[0].branches.map(branch => [branch.label, branch.outcome.status])).toEqual([['If', 'evaluated'], ['Else if 1', 'evaluated'], ['Else if 2', 'skipped'], ['Else', 'skipped']]);
    const hitElse = executionReport(detail([definition], [trace('b', { conclusion: 'hit', branch: 'else', trace: { type: 'branches', reports: [report(false), report(false), report(false)] } })], true), demoHost());
    expect(hitElse.strategies[0].selectedBranchId).toBe('else');
    expect(hitElse.strategies[0].branches.at(-1)?.outcome).toEqual({ status: 'selectedElse' });
  });
  it('reads plugin strategies as precondition then postcondition', () => {
    const definition = strategy('p', { condition: null, plugin: { version: 1 } });
    const skipped = executionReport(detail([definition], [trace('p', { trace: { type: 'plugin', pre: report(false), post: null } })]), demoHost());
    expect(skipped.strategies[0].mode).toBe('插件 · 运行中');
    expect(skipped.strategies[0].branches.map(branch => [branch.branchId, branch.outcome.status])).toEqual([['pre', 'evaluated'], ['post', 'skipped']]);
    expect(skipped.strategies[0].branches[1].outcome).toEqual({ status: 'skipped', reason: 'preconditionFailed' });
    const failed = executionReport(detail([definition], [trace('p', { conclusion: 'error', reason: { code: 'pluginFailed' }, trace: { type: 'plugin', pre: null, post: null } })]), demoHost());
    expect(failed.strategies[0].branches).toEqual([expect.objectContaining({ branchId: 'post', outcome: { status: 'failed', error: { code: 'pluginFailed' } } })]);
  });
  it('shows strategies the engine never evaluated as not selected, and errors as failures', () => {
    const envelope = executionReport(detail([strategy('x'), strategy('y')], [
      trace('x', { conclusion: 'skipped', reason: { code: 'interrupted' } }),
      trace('y', { conclusion: 'error', reason: { code: 'fieldMissing', detail: ['amount'] } }),
    ]), demoHost());
    expect(envelope.finalDecision).toEqual({ label: '未命中' });
    expect(envelope.strategies.map(item => item.branches[0].outcome)).toEqual([
      { status: 'skipped', reason: 'notSelected' },
      { status: 'failed', error: { code: 'fieldMissing', detail: ['amount'] } },
    ]);
    expect(envelope.strategies.every(item => item.selectedBranchId === undefined)).toBe(true);
  });
});
