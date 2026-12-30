import { describe, expect, it } from 'vitest';
import type { DecisionEngine, Strategy, VariableDefinition } from '../../src/core';
import { createEngineSession } from '../../src/core/session';
import { engine, seedDefinitions, seedHost, seedSession, seedStrategies } from '../engine';

const expression = (code: string, text: string): VariableDefinition => ({ version: 1, code, name: code, description: '', kind: 'expression', spec: { event: 'order', expression: text, outputType: 'number', onError: { mode: 'fail' }, tests: [{ inputs: { amount: 1, order_count_30d: 2 }, expected: 3 }] } });

describe('engine session: variables', () => {
  it('validates a draft against every stored definition except the one it replaces', () => {
    const session = seedSession();
    const duplicate = { ...seedDefinitions()[0], name: '改名' };
    expect(session.validateVariable(duplicate, { replaces: duplicate.code })).toEqual([]);
    expect(session.contextFor({}).map(def => def.code)).toContain(duplicate.code);
    expect(session.contextFor({ replaces: duplicate.code }).map(def => def.code)).not.toContain(duplicate.code);
  });
  it('reports what the engine rejects as issues, and an engine abort as one engineFailure issue', () => {
    const session = seedSession();
    expect(session.validateVariable(expression('half', 'amount >'), {}).map(issue => issue.code)).toContain('expressionSyntax');
    const aborting = { ...engine, validateVariable: () => { throw new Error('unreachable'); } } as DecisionEngine;
    const guarded = createEngineSession(aborting, seedHost(), seedDefinitions());
    expect(guarded.validateVariable(expression('half', 'amount'), {})).toEqual([{ code: 'engineFailure', path: ['spec', 'expression'], params: { detail: 'unreachable' } }]);
    expect(guarded.validateVariable(seedDefinitions()[0], {})[0].path).toEqual(['spec']);
  });
  it('gives dependencies and test results only for valid definitions', () => {
    const session = seedSession();
    expect(session.variableDependencies(expression('sum', 'amount + double(order_count_30d)'), {})).toEqual({ ok: true, value: { events: ['order'], fields: ['amount'], variables: ['order_count_30d'] } });
    const invalid = session.variableDependencies(expression('sum', 'amount +'), {});
    expect(invalid.ok).toBe(false);
    expect(session.runExpressionTests(expression('sum', 'amount + double(order_count_30d)'), {})).toEqual({ ok: true, value: [expect.objectContaining({ index: 0, pass: true, value: 3 })] });
  });
  it('runs trend trials with the spec thresholds', () => {
    const session = seedSession();
    const trend = seedDefinitions().find(def => def.kind === 'trend')!;
    if (trend.kind !== 'trend') throw new Error('seed trend');
    expect(session.trendFromSeries(trend.spec, [100, 100, 300, 300])).toMatchObject({ ok: true, value: { category: 'up' } });
    expect(session.trendFromSeries(trend.spec, [1, 2])).toMatchObject({ ok: true, value: { category: 'insufficient' } });
    expect(session.trendFromPeriods(trend.spec, 100, 100)).toMatchObject({ ok: true, value: { category: expect.any(String) } });
    expect(session.defaultMaxLag(trend)).toEqual(engine.defaultMaxLag(trend));
    expect(session.variableJsonSchema()).toEqual({ ok: true, value: engine.variableJsonSchema(seedHost()) });
  });
});

describe('engine session: strategies', () => {
  const strategies = seedStrategies();
  it('validates a draft as the last member of its event set, with paths relative to the draft', () => {
    const session = seedSession();
    const draft: Strategy = { ...strategies[0], code: strategies[1].code, name: '' };
    const issues = session.validateStrategy(draft, strategies.filter(item => item.code !== strategies[0].code));
    expect(issues.map(issue => [issue.code, issue.path])).toEqual(expect.arrayContaining([['required', ['name']], ['duplicateStrategy', ['code']]]));
  });
  it('builds the condition catalog of an event from fields, variables and earlier strategies', () => {
    const session = seedSession();
    const catalog = session.conditionCatalog('order', [strategies[0].code]);
    expect(catalog.ok).toBe(true);
    if (!catalog.ok) return;
    const names = catalog.value.fields.map(field => field.name);
    expect(names).toEqual(expect.arrayContaining(['amount', 'order_count_30d', 'order_amount_half.category', 'risk_score']));
    expect(catalog.value.fields.find(field => field.name === 'channel')).toMatchObject({ dataType: 'enum', options: expect.arrayContaining([expect.objectContaining({ value: 'app' })]) });
  });
  it('finds the source variables strategies reach, through expressions, and their empty snapshots', () => {
    const definitions = [...seedDefinitions(), expression('derived', 'amount + double(order_count_30d)')];
    const session = createEngineSession(engine, seedHost(), definitions);
    const strategy: Strategy = { ...strategies[0], condition: { combinator: 'and', not: false, rules: [{ field: 'derived', operator: '>', value: 1 }] } };
    const sources = session.sourceVariables([strategy]);
    expect(sources).toEqual({ ok: true, value: ['order_count_30d'] });
    const snapshots = session.emptySnapshots(['order_count_30d', 'risk_score', 'missing'], '2026-01-01T00:00:00Z');
    expect(Object.keys(snapshots)).toEqual(['order_count_30d', 'risk_score']);
    expect(snapshots.order_count_30d).toMatchObject({ status: 'ok', value: 0, watermark: '2026-01-01T00:00:00Z', definitionHash: engine.definitionHash(definitions[0]) });
    expect(snapshots.risk_score).toEqual({ status: 'ok', value: 0 });
    expect(session.strategyDependencies(strategy)).toEqual({ ok: true, value: { fields: [], variables: ['derived'] } });
  });
});
