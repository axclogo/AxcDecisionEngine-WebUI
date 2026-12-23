import { describe, expect, it } from 'vitest';
import type { SimulationInput, Strategy, VariableDefinition } from '../src/core';
import { createFixtureClient, seedDefinitions } from './fixture-client';
import { mockEngine } from './mock-engine';

const input: SimulationInput = { eventCode: 'order', eventRecord: { user: 'u-2', amount: 2000, channel: 'app' }, snapshotVariables: { risk_score: 90 }, includeDraft: false, pluginMode: 'asConfigured' };

describe('fixture DecisionClient', () => {
  it('implements catalog, pagination, filters, and immutable reads', async () => {
    const client = createFixtureClient();
    expect((await client.catalog.get()).host.providers.membership.outputType).toHaveProperty('byConfigKey', 'source');
    const all = await client.variables.list({ page: 1, pageSize: 100 });
    expect(all.total).toBe(3);
    expect((await client.variables.list({ page: 2, pageSize: 2 })).items).toHaveLength(1);
    expect((await client.variables.list({ page: 1, pageSize: 10, q: '风险' })).items.map(row => row.code)).toEqual(['risk_score']);
    expect((await client.variables.list({ page: 1, pageSize: 10, kind: 'trend' })).items.map(row => row.code)).toEqual(['order_amount_half']);
    expect((await client.strategies.list({ page: 1, pageSize: 10, status: 'online', event: 'order' })).total).toBe(2);
    const record = await client.variables.get('risk_score'); record.definition.name = 'changed';
    expect((await client.variables.get('risk_score')).definition.name).toBe('风险评分');
    await expect(client.variables.get('missing')).rejects.toThrow('not found');
  });
  it('supports complete variable CRUD, logs, and reference protection', async () => {
    const client = createFixtureClient();
    const definition: VariableDefinition = { version: 1, code: 'new_expression', name: '新表达式', description: '', kind: 'expression', spec: { event: 'order', expression: 'amount * 2', outputType: 'number', onError: { mode: 'fail' }, tests: [{ inputs: {}, expected: 2 }] } };
    await client.variables.create(definition);
    await expect(client.variables.create(definition)).rejects.toThrow('已存在');
    const updated = await client.variables.update('new_expression', { ...definition, name: '更新后的表达式' });
    expect(updated.definition.name).toBe('更新后的表达式');
    expect((await client.variables.log('new_expression', { page: 1, pageSize: 10 })).items.map(entry => entry.action)).toEqual(['create', 'update']);
    await client.variables.remove('new_expression');
    await expect(client.variables.get('new_expression')).rejects.toThrow('not found');
    const referenced = await client.strategies.get('high_value_order');
    await client.strategies.update(referenced.strategy.code, { ...referenced.strategy, condition: { combinator: 'and', not: false, rules: [{ field: 'risk_score', operator: '>', value: 50 }] } });
    await expect(client.variables.remove('risk_score')).rejects.toThrow('引用');
    await expect(client.variables.remove('order_count_30d')).resolves.toBeUndefined();
    expect((await client.variables.log('order_count_30d', { page: 1, pageSize: 10 })).items.at(-1)?.action).toBe('remove');
    await expect(client.variables.create({ ...definition, spec: { ...definition.spec, event: 'unknown' } } as VariableDefinition)).rejects.toThrow('unknownEvent');
  });
  it('supports strategy CRUD, status transitions, priority, and logs', async () => {
    const client = createFixtureClient();
    const base = (await client.strategies.get('high_value_order')).strategy;
    const draft: Strategy = { ...base, code: 'new_draft', name: '草稿', status: 'draft' };
    await client.strategies.create(draft);
    await expect(client.strategies.create(draft)).rejects.toThrow('已存在');
    await client.strategies.setStatus('new_draft', 'trial');
    await client.strategies.setStatus('new_draft', 'online');
    await client.strategies.setPriority('new_draft', 200);
    const record = await client.strategies.get('new_draft');
    expect(record.strategy.status).toBe('online'); expect(record.strategy.priority).toBe(200); expect(record.transitions).toEqual(['draft', 'trial', 'online']);
    await client.strategies.update('new_draft', { ...record.strategy, description: 'changed' });
    await client.strategies.remove('new_draft');
    await expect(client.strategies.get('new_draft')).rejects.toThrow('not found');
    expect((await client.strategies.log('new_draft', { page: 1, pageSize: 20 })).items.map(entry => entry.action)).toEqual(['create', 'status', 'status', 'priority', 'update', 'remove']);
    await expect(client.strategies.setPriority('high_value_order', 0)).rejects.toThrow('outOfRange');
  });
  it('simulates strategies, stores trace detail, and filters trace events', async () => {
    const client = createFixtureClient();
    const trace = await client.simulation.run(input);
    expect(trace.eventId).toMatch(/^sim-/);
    expect(trace.result).toMatchObject({ hit: true, decision: 'REVIEW', labels: ['HIGH_VALUE'], incomplete: false });
    expect(trace.result.strategies.map(item => item.conclusion)).toEqual(['hit', 'skipped']);
    expect(await client.trace.detail(trace.eventId)).toEqual(trace);
    const events = await client.trace.events({ page: 1, pageSize: 10, from: '2020-01-01T00:00:00Z', to: '2030-01-01T00:00:00Z', hit: true, decision: 'REVIEW', eventCode: 'order', incomplete: false, eventId: trace.eventId });
    expect(events.total).toBe(1); expect(events.items[0].hitCount).toBe(1);
    expect((await client.trace.events({ page: 1, pageSize: 10, from: '2020-01-01T00:00:00Z', to: '2030-01-01T00:00:00Z', hit: false })).total).toBe(0);
    await expect(client.simulation.run({ ...input, eventCode: 'missing' })).rejects.toThrow('Unknown event');
    await expect(client.trace.detail('missing')).rejects.toThrow('not found');
  });
  it('honors includeDraft, snapshots, supplied decision time, and abort signals', async () => {
    const client = createFixtureClient();
    const original = (await client.strategies.get('order_received')).strategy;
    await client.strategies.create({ ...original, code: 'draft_only', status: 'draft', priority: 1, outputs: { labels: ['DRAFT'], decision: 'REJECT', interrupt: true } });
    const excluded = await client.simulation.run({ ...input, includeDraft: false });
    expect(excluded.result.labels).not.toContain('DRAFT');
    const included = await client.simulation.run({ ...input, includeDraft: true, decidedAt: '2026-02-01T00:00:00Z' });
    expect(included.result.decision).toBe('REJECT');
    expect(included.result.decidedAt).toBe('2026-02-01T00:00:00Z');
    expect(included.variables).toHaveLength(3);
    const controller = new AbortController(); controller.abort();
    await expect(client.variables.list({ page: 1, pageSize: 10 }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockEngine.validateHost((await client.catalog.get()).host)).toEqual([]);
  });
  it('can start without seed data and reset restores the fixture', async () => {
    const empty = createFixtureClient({ seed: false });
    expect((await empty.variables.definitions()).length).toBe(0);
    expect((await empty.strategies.list({ page: 1, pageSize: 10 })).total).toBe(0);
    const def = seedDefinitions()[0];
    await empty.variables.create(def);
    empty.reset();
    expect((await empty.variables.definitions()).length).toBe(3);
    expect((await empty.trace.events({ page: 1, pageSize: 10, from: '2020-01-01T00:00:00Z', to: '2030-01-01T00:00:00Z' })).total).toBe(1);
  });
});
