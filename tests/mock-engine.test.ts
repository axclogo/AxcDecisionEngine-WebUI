import { describe, expect, it } from 'vitest';
import { prepareEngine } from '../src/core/engine';
import { ENGINE_EXPORTS } from '../src/core/protocol';
import type { VariableDefinition } from '../src/core';
import { mockEngine, protocolConstants, protocolVersion, sha256, trendFromPeriods, trendFromSeries, validateDecisionSet, validateHost, validateVariable, variableDependencies } from './mock-engine';
import { demoHost } from './host-seed';
import { seedDefinitions, seedStrategies } from './fixture-client';

const host = demoHost(); const definitions = seedDefinitions(); const strategies = seedStrategies();

describe('explicit Demo mock engine', () => {
  it('satisfies every SDK export and prepares against the §6.4 host', async () => {
    expect(ENGINE_EXPORTS.every(key => mockEngine[key] !== undefined)).toBe(true);
    expect(protocolVersion()).toBe(1);
    expect(protocolConstants()).toEqual(mockEngine.PROTOCOL_CONSTANTS);
    expect(validateHost(host)).toEqual([]);
    await expect(prepareEngine(mockEngine, async () => ({ protocolVersion: 1, host }))).resolves.toEqual(host);
  });
  it('exports the raw function-shaped surface expected by the adapter', async () => {
    const { loadDecisionEngine } = await import('../scripts/adapt-engine');
    const adapted = await loadDecisionEngine({ load: async () => ({ protocolVersion, protocolConstants, validateHost, validateVariable, variableDependencies, definitionHash: mockEngine.definitionHash, validateDecisionSet, variableJsonSchema: mockEngine.variableJsonSchema, buildCatalog: mockEngine.buildCatalog, defaultMaxLag: mockEngine.defaultMaxLag, trendFromSeries, trendFromPeriods, runVariableTests: mockEngine.runVariableTests, strategyDependencies: mockEngine.strategyDependencies }) });
    expect(adapted.PROTOCOL_VERSION).toBe(1);
    expect(adapted.PROTOCOL_CONSTANTS.seriesPoints).toEqual({ min: 4, max: 366 });
    expect(adapted.validateHost(host)).toEqual([]);
  });
  it('rejects incomplete and malformed raw engine modules before wrapping them', async () => {
    const { loadDecisionEngine } = await import('../scripts/adapt-engine');
    const raw = { protocolVersion, protocolConstants, validateHost, validateVariable, variableDependencies, definitionHash: mockEngine.definitionHash, validateDecisionSet, variableJsonSchema: mockEngine.variableJsonSchema, buildCatalog: mockEngine.buildCatalog, defaultMaxLag: mockEngine.defaultMaxLag, trendFromSeries, trendFromPeriods, runVariableTests: mockEngine.runVariableTests, strategyDependencies: mockEngine.strategyDependencies };
    await expect(loadDecisionEngine({ load: async () => ({ ...raw, validateHost: undefined }) })).rejects.toThrow('validateHost');
    await expect(loadDecisionEngine({ load: async () => ({ ...raw, protocolVersion: () => 2 }) })).rejects.toThrow('Unsupported protocol version');
    await expect(loadDecisionEngine({ load: async () => ({ ...raw, protocolConstants: () => ({ ...protocolConstants(), seriesPoints: { min: 9, max: 2 } }) }) })).rejects.toThrow('seriesPoints');
  });
  it('rejects malformed host and variable shapes', () => {
    expect(validateHost({ ...host, protocolVersion: 2 }).some(issue => issue.path[0] === 'protocolVersion')).toBe(true);
    expect(validateHost({ ...host, providers: { membership: { ...host.providers.membership, config: [] } } }).some(issue => issue.code === 'providerConfig')).toBe(true);
    const bad = { ...definitions[0], code: 'x' } as VariableDefinition;
    expect(validateVariable(bad, host, definitions).some(issue => issue.path[0] === 'code')).toBe(true);
    expect(validateVariable({ ...definitions[0], kind: 'aggregate', spec: { ...definitions[0].spec, events: ['missing'] } } as VariableDefinition, host, definitions).some(issue => issue.code === 'unknownEvent')).toBe(true);
    expect(validateDecisionSet({ version: 1, strategies: [{ ...strategies[0], outputs: { ...strategies[0].outputs!, decision: 'INVALID' } }] }, host, definitions).some(issue => issue.code === 'unknownDecisionLevel')).toBe(true);
  });
  it('computes dependency sets and stable definition hashes', () => {
    expect(variableDependencies(definitions[0], host, definitions)).toEqual({ events: ['order'], fields: ['user'], variables: [] });
    const expression: VariableDefinition = { version: 1, code: 'double', name: 'double', description: '', kind: 'expression', spec: { event: 'order', expression: 'risk_score + amount', outputType: 'number', onError: { mode: 'fail' }, tests: [{ inputs: {}, expected: 1 }] } };
    expect(variableDependencies(expression, host, definitions)).toEqual({ events: ['order'], fields: ['amount'], variables: ['risk_score'] });
    expect(mockEngine.definitionHash(definitions[0])).toMatch(/^[a-f0-9]{64}$/);
    expect(mockEngine.definitionHash(definitions[0])).toBe(mockEngine.definitionHash(structuredClone(definitions[0])));
    expect(mockEngine.definitionHash(definitions[0])).not.toBe(mockEngine.definitionHash(definitions[1]));
    expect(sha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
  it('suggests protocol v1 default max lag', () => {
    expect(mockEngine.defaultMaxLag(definitions[0])).toEqual({ count: 3, unit: 'day' });
    expect(mockEngine.defaultMaxLag(definitions[1])).toEqual({ count: 2, unit: 'hour' });
    expect(mockEngine.defaultMaxLag(definitions[2])).toBeNull();
  });
  it('implements real trend arithmetic, rounding, thresholds, and insufficient data', () => {
    expect(trendFromSeries('half', [10, 20, 30, 60], { up: 30, down: 30 }, 0)).toEqual({ value: 200, category: 'up', detail: { total: 120, before: 30, after: 90 } });
    expect(trendFromSeries('half', [0, 0, 5, 5], { up: 30, down: 30 }, 0)).toMatchObject({ value: null, category: 'up' });
    expect(trendFromSeries('slope', [1, 2, 3, 4], { up: 10, down: 10 }, 0)).toEqual({ value: 40, category: 'up', detail: { total: 10, mean: 2.5 } });
    expect(trendFromSeries('streak', [1, 2, 3, 2], { up: 1, down: 1 }, 0)).toMatchObject({ value: -2, category: 'down', detail: { run: -2 } });
    expect(trendFromSeries('half', [1, 2, 3, 4], { up: 1, down: 1 }, 11)).toMatchObject({ value: null, category: 'insufficient' });
    expect(trendFromPeriods(120, 100, { up: 10, down: 10 }, 0)).toEqual({ value: 20, category: 'up', detail: { total: 220, current: 120, previous: 100 } });
    expect(trendFromPeriods(5, 0, { up: 10, down: 10 }, 0)).toMatchObject({ value: null, category: 'up' });
    expect(trendFromPeriods(1, 1, { up: 10, down: 10 }, 100)).toMatchObject({ category: 'insufficient' });
    expect(() => trendFromSeries('mom', [1, 2], { up: 1, down: 1 }, 0)).toThrow('trendFromPeriods');
  });
  it('builds catalog entries and honestly reports unavailable script execution', async () => {
    const catalog = mockEngine.buildCatalog(host, definitions, 'order', ['previous_hit']);
    const fields = catalog.fields as Array<{ name: string }>;
    expect(fields.map(field => field.name)).toContain('order_amount_half.value');
    expect(fields.map(field => field.name)).toContain('engine.hit_strategies');
    const script: VariableDefinition = { version: 1, code: 'script_demo', name: 'script', description: '', kind: 'script', spec: { inputs: [{ name: 'value', ref: 'amount' }], code: 'function run(input) { return input.value; }', outputType: 'number', onError: { mode: 'fail' }, timeoutMs: 50, tests: [{ inputs: { value: 1 }, expected: 1 }] } };
    expect(mockEngine.runVariableTests(script, host, definitions)).toEqual([{ index: 0, pass: false, reason: 'noScriptRuntime', detail: expect.any(String) }]);
    const raw = await import('./mock-engine');
    expect(raw.compile().status).toBe('invalid');
    expect(() => raw.decide()).toThrow('does not provide production execution');
  });
});
