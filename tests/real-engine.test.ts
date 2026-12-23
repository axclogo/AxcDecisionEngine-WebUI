import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { loadDecisionEngine } from '../scripts/adapt-engine';
import { demoHost } from './host-seed';
import { seedDefinitions, seedStrategies } from './fixture-client';
import type { DecisionResult, VariableDefinition } from '../src/core';

const require = createRequire(import.meta.url);

async function engineAndRaw() {
  const raw = require('@axclogo/decision-engine/node') as Record<string, (...args: unknown[]) => unknown>;
  const engine = await loadDecisionEngine({ load: async () => raw });
  return { engine, raw };
}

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

  it('compiles, plans and executes the Demo decision set with a complete trace', async () => {
    const { raw } = await engineAndRaw();
    const host = demoHost();
    const definitions = seedDefinitions();
    const strategies = seedStrategies().map(strategy => ({ ...strategy, status: 'online' as const }));
    const compiled = raw.compile({ version: 1, strategies }, host, definitions) as { status: string; compiled: unknown };
    expect(compiled.status).toBe('ok');
    const eventRecord = { user: 'u-contract', amount: 1680, channel: 'web', region: 'beijing', createdAt: '2026-12-23T10:00:00Z' };
    const plan = raw.plan(compiled.compiled, 'order', 'evt-contract', eventRecord) as { fields: string[]; variables: unknown[] };
    expect([...plan.fields].sort()).toEqual(['amount', 'user']);
    expect(plan.variables).toEqual([]);
    const step = raw.decide(compiled.compiled, {
      eventCode: 'order', eventId: 'evt-contract', eventRecord,
      snapshot: { fields: eventRecord, variables: {} }, frequencyExecuted: [],
      decidedAt: '2026-12-23T10:00:00.000Z', pluginMode: 'asConfigured',
    }) as { status: string; result: DecisionResult };
    expect(step.status).toBe('done');
    expect(step.result).toMatchObject({ hit: true, decision: 'REVIEW', labels: ['HIGH_VALUE'], incomplete: false });
    expect(step.result.strategies.map(strategy => [strategy.code, strategy.conclusion])).toEqual([
      ['high_value_order', 'hit'], ['order_received', 'skipped'],
    ]);
    expect(step.result.strategies[0].trace?.type).toBe('condition');
  });
});
