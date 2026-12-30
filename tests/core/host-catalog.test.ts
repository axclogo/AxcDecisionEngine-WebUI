import { describe, expect, it } from 'vitest';
import type { DecisionResult, JsonObject, JsonValue, VariableDefinition } from '../../src/core';
import { engine as adapted, rawEngine, seedDefinitions, seedHost as demoHost, seedStrategies } from '../engine';
import { hostClient, unique } from '../host';

const raw = rawEngine as unknown as Record<string, (...args: unknown[]) => unknown>;
async function engineAndRaw() { return { engine: adapted, raw }; }

// WebUI owns these contract cases so tests do not drift with uncommitted sibling fixtures.
// WebUI 自持契约用例，避免测试随兄弟仓库未提交 fixtures 漂移。
describe('real decision engine contract through the SDK adapter', () => {
  it('loads protocol constants and accepts the Demo host, variables and strategies', async () => {
    const { engine } = await engineAndRaw();
    const host = demoHost();
    const definitions = seedDefinitions();
    expect(engine.PROTOCOL_VERSION).toBe(1);
    expect(engine.PROTOCOL_CONSTANTS.seriesPoints).toEqual({ min: 4, max: 366 });
    expect(engine.PROTOCOL_CONSTANTS.trendAlgorithms).toEqual(['mom', 'yoy', 'half', 'slope', 'streak']);
    expect(engine.validateHost(host)).toEqual([]);
    for (const definition of definitions) expect(engine.validateVariable(definition, host, definitions.filter(item => item.code !== definition.code)), definition.code).toEqual([]);
    expect(engine.validateDecisionSet({ version: 1, strategies: seedStrategies() }, host, definitions)).toEqual([]);
  });

  it('reports exact event and field dependencies for every Demo variable kind', async () => {
    const { engine } = await engineAndRaw();
    const host = demoHost();
    const definitions = seedDefinitions();
    expect(definitions.map(definition => engine.variableDependencies(definition, host, definitions.filter(item => item.code !== definition.code)))).toEqual([
      { events: ['order'], fields: ['user'], variables: [] },
      { events: ['order'], fields: ['amount', 'user'], variables: [] },
      { events: [], fields: ['user'], variables: [] },
    ]);
  });

  it('computes trend series and runs expression tests with the real engine', async () => {
    const { engine } = await engineAndRaw();
    expect(engine.trendFromSeries('half', [1, 2, 3, 4], { up: 20, down: 20 }, 1)).toEqual({
      value: 133.33, category: 'up', detail: { total: 10, before: 3, after: 7 },
    });
    const definition: VariableDefinition = {
      version: 1, code: 'payable_amount', name: '应付金额', description: '', kind: 'expression',
      spec: { event: 'order', expression: 'amount + 1.0', outputType: 'number', onError: { mode: 'fail' }, tests: [{ inputs: { amount: 2 }, expected: 3 }] },
    };
    expect(engine.runVariableTests(definition, demoHost(), [definition])).toEqual([
      expect.objectContaining({ index: 0, pass: true, value: 3 }),
    ]);
  });

  it('runs every expression function and method the Demo host enables, including the IF-style conditional', async () => {
    const { engine } = await engineAndRaw();
    const host = demoHost();
    const cases: Array<[string, 'number' | 'string' | 'boolean', JsonObject, JsonValue]> = [
      ['amount >= 5000.0 ? "高" : amount >= 1000.0 ? "中" : "低"', 'string', { amount: 1680 }, '中'],
      ['double(size(region)) + double(region.size())', 'number', { region: 'shanghai' }, 16],
      ['double(int(amount) % 7)', 'number', { amount: 1680 }, 0],
      ['string(int(amount))', 'string', { amount: 1680 }, '1680'],
      ['matches(user, "^u-") && user.matches("[0-9]+$")', 'boolean', { user: 'u-1001' }, true],
      ['region.contains("ngh") && region.startsWith("shang") && region.endsWith("hai")', 'boolean', { region: 'shanghai' }, true],
      ['[1, 2, 3].all(x, x > 0) && [1, 2, 3].exists(x, x == 2) && [1, 2, 3].exists_one(x, x > 2)', 'boolean', { amount: 1 }, true],
      ['double(size([1, 2, 3].filter(x, x > 1).map(x, x * 2)))', 'number', { amount: 1 }, 2],
    ];
    const used = new Set<string>();
    for (const [expression, outputType, inputs, expected] of cases) {
      for (const name of [...host.expression.functions, ...host.expression.methods]) if (expression.includes(`${name}(`)) used.add(name);
      const definition: VariableDefinition = { version: 1, code: 'cel_probe', name: '探测', description: '', kind: 'expression', spec: { event: 'order', expression, outputType, onError: { mode: 'fail' }, tests: [{ inputs, expected }] } };
      expect(engine.validateVariable(definition, host, []), expression).toEqual([]);
      expect(engine.runVariableTests(definition, host, []), expression).toEqual([expect.objectContaining({ pass: true, value: expected })]);
    }
    // has() only appears on object fields, so it is covered by the engine's own tests.
    expect([...host.expression.functions, ...host.expression.methods].filter(name => !used.has(name) && name !== 'has')).toEqual([]);
  });
  it('reports incomplete expressions as syntax issues instead of panicking', async () => {
    // The editor validates on every keystroke, so half-typed CEL must come back as an issue.
    // 编辑器逐键校验，未写完的 CEL 必须返回问题而不是让引擎崩溃。
    const { engine } = await engineAndRaw();
    const host = demoHost();
    for (const expression of ['amount >', '"abc', '(', 'amount >>', '1 +', 'size(']) {
      const definition: VariableDefinition = { version: 1, code: 'cel_probe', name: '探测', description: '', kind: 'expression', spec: { event: 'order', expression, outputType: 'number', onError: { mode: 'fail' }, tests: [] } };
      const issues = engine.validateVariable(definition, host, []);
      expect(issues.map(issue => issue.code), expression).toContain('expressionSyntax');
      expect(issues.map(issue => issue.code), expression).not.toContain('engineFailure');
    }
  });
  it('merges max, min and avg snapshots with the current event', async () => {
    const { raw } = await engineAndRaw();
    const host = demoHost();
    expect(Object.keys(host.aggregations)).toEqual(['count', 'distinct', 'sum', 'max', 'min', 'avg', 'last', 'top_n']);
    const variable = (code: string, fn: string): VariableDefinition => ({ version: 1, code, name: code, description: '', kind: 'aggregate', spec: { events: ['order'], precondition: null, groupBy: ['user'], function: fn as 'max', target: 'amount', window: { type: 'near', count: 1, unit: 'day' }, maxLag: null } });
    const definitions = [variable('amount_max', 'max'), variable('amount_avg', 'avg')];
    const strategy = { ...seedStrategies()[0], code: 'merge_probe', status: 'online' as const, frequency: null, condition: { combinator: 'and' as const, not: false, rules: [{ field: 'amount_max', operator: '>=', value: 0 }, { field: 'amount_avg', operator: '>=', value: 0 }] } };
    const compiled = raw.compile({ version: 1, strategies: [strategy] }, host, definitions) as { status: string; compiled: unknown; issues?: unknown };
    expect(compiled.status, JSON.stringify(compiled.issues)).toBe('ok');
    const eventRecord = { user: 'u-merge', amount: 500, channel: 'web', region: 'beijing', createdAt: '2026-12-23T10:00:00Z' };
    const plan = raw.plan(compiled.compiled, 'order', 'evt-merge', eventRecord) as { variables: Array<{ code: string; definitionHash: string }> };
    const hash = (code: string) => plan.variables.find(item => item.code === code)!.definitionHash;
    const watermark = '2026-12-23T10:00:00Z';
    const step = raw.decide(compiled.compiled, {
      eventCode: 'order', eventId: 'evt-merge', eventRecord, snapshot: { fields: eventRecord, variables: {
        amount_max: { status: 'ok', value: 200, watermark, includesCurrent: false, definitionHash: hash('amount_max') },
        amount_avg: { status: 'ok', sum: 300, count: 3, watermark, includesCurrent: false, definitionHash: hash('amount_avg') },
      } }, frequencyExecuted: [], decidedAt: '2026-12-23T10:00:00.000Z', pluginMode: 'asConfigured',
    }) as { status: string; result: DecisionResult };
    const value = (code: string) => step.result.variables.find(item => item.code === code);
    expect(value('amount_max')).toMatchObject({ state: 'ok', value: 500, merged: true });
    expect(value('amount_avg')).toMatchObject({ state: 'ok', value: 200, merged: true });
  });
  it('the reference host decides the seeded order event with a complete trace', async () => {
    const detail = await hostClient().simulation.run({ eventCode: 'order', eventRecord: { user: unique('u'), amount: 1680, channel: 'web', region: 'beijing' }, includeDraft: false, pluginMode: 'asConfigured' });
    // The host seeds the strategies online: the high-value strategy hits and interrupts the rest.
    expect(detail).toMatchObject({ source: 'simulation', result: { hit: true, decision: 'PENDING', labels: ['high_value'], incomplete: false } });
    expect(detail.result.strategies[0]).toMatchObject({ code: 'high_value_order', conclusion: 'hit' });
    const trace = detail.result.strategies[0].trace;
    // The engine records AxcEval ConditionReports, which the trace viewer passes to UIKit's report views.
    expect(trace?.type === 'condition' && trace.report).toMatchObject({ schemaVersion: 1, matched: true, trace: { kind: 'group', status: 'matched' }, decisiveRules: [{ path: ['rules', 0], matched: true }] });
  });
});
