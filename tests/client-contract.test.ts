import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHttpClient, HttpError } from '../src/client';
import type { TraceDetail } from '../src/core';

const read = (path: string) => JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8'));
const host = read('server/fixtures/host.json');
const seed = read('server/fixtures/demo.json');
const variable = seed.variables[0];
const strategy = seed.strategies[0];
const now = '2026-12-23T00:00:00.000Z';
const record = { definition: variable, createdAt: now, updatedAt: now, updatedBy: 'contract' };
const strategyRecord = { strategy, transitions: ['trial', 'online'], createdAt: now, updatedAt: now, updatedBy: 'contract' };
const page = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 });
const detail: TraceDetail = {
  eventCode: 'order', eventId: 'sim-contract', source: 'simulation', eventRecord: { amount: 1 },
  result: { protocolVersion: 1, setVersion: 'contract', eventCode: 'order', eventId: 'sim-contract', decidedAt: now, hit: false, decision: null, labels: [], incomplete: false, strategies: [], variables: [], frequencyMarks: [] },
  strategies: [], variables: [],
};
const script = { ...variable, code: 'script_contract', kind: 'script', spec: { inputs: [{ name: 'amount', ref: 'amount' }], code: 'function run(input) { return input.amount; }', outputType: 'number', onError: { mode: 'fail' }, timeoutMs: 50, tests: [{ inputs: { amount: 1 }, expected: 1 }] } };
const server = setupServer(
  http.get('/api/catalog', () => HttpResponse.json({ protocolVersion: 1, host })),
  http.get('/api/variables', () => HttpResponse.json(page([{ code: variable.code, name: variable.name, kind: variable.kind, outputType: 'number', referencedBy: 0, updatedBy: 'contract', updatedAt: now }]))),
  http.get('/api/variables/_definitions', () => HttpResponse.json([variable])),
  http.post('/api/variables', () => HttpResponse.json(record, { status: 201 })),
  http.get('/api/variables/:code', () => HttpResponse.json(record)),
  http.put('/api/variables/:code', () => HttpResponse.json(record)),
  http.delete('/api/variables/:code', () => new HttpResponse(null, { status: 204 })),
  http.post('/api/variables/_script-tests', () => HttpResponse.json([{ index: 0, pass: true, value: 1 }])),
  http.get('/api/variables/:code/log', () => HttpResponse.json(page([{ at: now, actor: 'contract', action: 'create', summary: 'created' }]))),
  http.get('/api/strategies/:code/log', () => HttpResponse.json(page([{ at: now, actor: 'contract', action: 'status', summary: 'online' }]))),
  http.get('/api/strategies', () => HttpResponse.json(page([{ code: strategy.code, name: strategy.name, event: strategy.event, mode: strategy.mode, status: strategy.status, priority: strategy.priority, transitions: ['trial', 'online'], updatedBy: 'contract', updatedAt: now }]))),
  http.post('/api/strategies', () => HttpResponse.json(strategyRecord, { status: 201 })),
  http.get('/api/strategies/_definitions', ({ request }) => HttpResponse.json(new URL(request.url).searchParams.get('event') === 'order' ? [strategy] : [])),
  http.get('/api/strategies/:code', () => HttpResponse.json(strategyRecord)),
  http.put('/api/strategies/:code', () => HttpResponse.json(strategyRecord)),
  http.put('/api/strategies/:code/status', () => HttpResponse.json(strategyRecord)),
  http.put('/api/strategies/:code/priority', () => HttpResponse.json(strategyRecord)),
  http.delete('/api/strategies/:code', () => new HttpResponse(null, { status: 204 })),
  http.post('/api/simulation', () => HttpResponse.json(detail)),
  http.get('/api/trace/events', () => HttpResponse.json(page([{ eventId: detail.eventId, eventCode: 'order', decidedAt: now, hit: false, decision: null, incomplete: false, hitCount: 0 }]))),
  http.get('/api/trace/events/:eventId', () => HttpResponse.json(detail)),
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());

describe('shared HTTP route contracts', () => {
  it('covers every documented route through createHttpClient', async () => {
    const routes = read('contract/routes.json') as Array<{ name: string }>;
    expect(routes).toHaveLength(21);
    const client = createHttpClient({ base: '/api' });
    expect((await client.catalog.get()).host).toEqual(host);
    expect((await client.variables.list({ page: 1, pageSize: 20 })).items).toHaveLength(1);
    expect(await client.variables.definitions()).toEqual([variable]);
    expect((await client.variables.create(variable)).definition).toEqual(variable);
    expect((await client.variables.get(variable.code)).definition).toEqual(variable);
    expect((await client.variables.update(variable.code, variable)).definition).toEqual(variable);
    await expect(client.variables.remove(variable.code)).resolves.toBeUndefined();
    expect(await client.variables.runScriptTests(script)).toEqual([{ index: 0, pass: true, value: 1 }]);
    expect((await client.variables.log(variable.code, { page: 1, pageSize: 20 })).items).toHaveLength(1);
    expect((await client.strategies.list({ page: 1, pageSize: 20 })).items).toHaveLength(1);
    expect((await client.strategies.create(strategy)).strategy).toEqual(strategy);
    expect((await client.strategies.get(strategy.code)).strategy).toEqual(strategy);
    expect(await client.strategies.definitions({ event: 'order' })).toEqual([strategy]);
    expect(await client.strategies.definitions({ event: 'login' })).toEqual([]);
    expect((await client.strategies.update(strategy.code, strategy)).strategy).toEqual(strategy);
    expect((await client.strategies.setStatus(strategy.code, 'online')).strategy).toEqual(strategy);
    expect((await client.strategies.setPriority(strategy.code, 10)).strategy).toEqual(strategy);
    await expect(client.strategies.remove(strategy.code)).resolves.toBeUndefined();
    expect((await client.strategies.log(strategy.code, { page: 1, pageSize: 20 })).items).toHaveLength(1);
    expect((await client.simulation.run({ eventCode: 'order', eventRecord: {}, includeDraft: false, pluginMode: 'asConfigured' })).eventId).toBe(detail.eventId);
    expect((await client.trace.events({ page: 1, pageSize: 20, from: now, to: now })).items).toHaveLength(1);
    expect((await client.trace.detail(detail.eventId)).result.hit).toBe(false);
  });

  it('preserves 404, 409 and 422 error envelopes', async () => {
    server.use(
      http.get('/api/variables/missing', () => HttpResponse.json({ error: '不存在' }, { status: 404 })),
      http.post('/api/variables', () => HttpResponse.json({ error: '编码重复' }, { status: 409 })),
      http.post('/api/simulation', () => HttpResponse.json({ error: '校验失败', issues: [{ code: 'type', path: ['eventCode'], params: {} }] }, { status: 422 })),
    );
    const client = createHttpClient({ base: '/api' });
    await expect(client.variables.get('missing')).rejects.toMatchObject({ status: 404, message: '不存在' });
    await expect(client.variables.create(variable)).rejects.toMatchObject({ status: 409, message: '编码重复' });
    const failure = client.simulation.run({ eventCode: 'order', eventRecord: {}, includeDraft: false, pluginMode: 'asConfigured' });
    await expect(failure).rejects.toBeInstanceOf(HttpError);
    await expect(failure).rejects.toMatchObject({ status: 422, issues: [{ code: 'type', path: ['eventCode'], params: {} }] });
  });
});
