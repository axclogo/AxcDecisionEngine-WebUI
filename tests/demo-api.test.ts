import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHttpDemoApi, DemoApiError, type DemoEventDefinition, type DemoFieldDefinition } from '../app/demo-api';
import type { TraceDetail } from '../src/core';

const field: DemoFieldDefinition = { code: 'a/b', label: '字段', dataType: 'string' };
const event: DemoEventDefinition = { code: 'order', label: '下单', fields: ['a/b'] };
const detail: TraceDetail = {
  eventCode: 'order', eventId: 'sim-1', eventRecord: { amount: 1680 },
  result: { protocolVersion: 1, setVersion: '1', eventCode: 'order', eventId: 'sim-1', decidedAt: '2026-02-01T00:00:00Z', hit: true, decision: 'REVIEW', labels: ['HIGH_VALUE'], incomplete: false, strategies: [], variables: [], frequencyMarks: [] },
  strategies: [], variables: [],
};
type Call = { method: string; url: string; body?: unknown };
const calls: Call[] = [];
const pathOf = (url: string) => { const parsed = new URL(url); return `${parsed.pathname}${parsed.search}`; };
const definitionResponse = async (request: Request) => {
  try { const body = await request.json(); calls.push({ method: request.method, url: pathOf(request.url), body }); return HttpResponse.json(body); }
  catch (error) { return HttpResponse.text(String(error), { status: 500 }); }
};
const server = setupServer(
  http.get('/api/host/fields', () => { calls.push({ method: 'GET', url: '/api/host/fields' }); return HttpResponse.json({ items: [field], total: 1 }); }),
  http.get('/api/host/fields/:code', ({ params }) => { calls.push({ method: 'GET', url: `/api/host/fields/${params.code}` }); return HttpResponse.json(field); }),
  http.post('/api/host/fields', ({ request }) => definitionResponse(request)),
  http.put('/api/host/fields/:code', ({ request }) => definitionResponse(request)),
  http.delete('/api/host/fields/:code', ({ params }) => { calls.push({ method: 'DELETE', url: `/api/host/fields/${params.code}` }); return new HttpResponse(null, { status: 204 }); }),
  http.get('/api/host/events', () => { calls.push({ method: 'GET', url: '/api/host/events' }); return HttpResponse.json({ items: [event], total: 1 }); }),
  http.get('/api/host/events/:code', ({ params }) => { calls.push({ method: 'GET', url: `/api/host/events/${params.code}` }); return HttpResponse.json(event); }),
  http.post('/api/host/events', ({ request }) => definitionResponse(request)),
  http.put('/api/host/events/:code', ({ request }) => definitionResponse(request)),
  http.delete('/api/host/events/:code', ({ params }) => { calls.push({ method: 'DELETE', url: `/api/host/events/${params.code}` }); return new HttpResponse(null, { status: 204 }); }),
  http.post('/api/demo/ingest', async ({ request }) => { calls.push({ method: 'POST', url: pathOf(request.url), body: await request.json() }); return HttpResponse.json(detail); }),
  http.get('/api/strategies/:code/hits', ({ request, params }) => { calls.push({ method: 'GET', url: pathOf(request.url).replace(encodeURIComponent(String(params.code)), String(params.code)) }); return HttpResponse.json({ items: [], total: 0, page: Number(new URL(request.url).searchParams.get('page')), pageSize: Number(new URL(request.url).searchParams.get('pageSize')) }); }),
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); calls.length = 0; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('createHttpDemoApi MSW contract', () => {
  it('covers every field and event method, path, body, and 204 response', async () => {
    const api = createHttpDemoApi('/api/');
    expect((await api.fields.list()).items).toEqual([field]);
    expect(await api.fields.get('a/b')).toEqual(field);
    expect(await api.fields.create(field)).toEqual(field);
    expect(await api.fields.update('a/b', field)).toEqual(field);
    await expect(api.fields.remove('a/b')).resolves.toBeUndefined();
    expect((await api.events.list()).items).toEqual([event]);
    expect(await api.events.get('order')).toEqual(event);
    expect(await api.events.create(event)).toEqual(event);
    expect(await api.events.update('order', event)).toEqual(event);
    await expect(api.events.remove('order')).resolves.toBeUndefined();
    expect(calls.map(({ method, url }) => [method, url])).toEqual([
      ['GET', '/api/host/fields'], ['GET', '/api/host/fields/a/b'], ['POST', '/api/host/fields'], ['PUT', '/api/host/fields/a%2Fb'], ['DELETE', '/api/host/fields/a/b'],
      ['GET', '/api/host/events'], ['GET', '/api/host/events/order'], ['POST', '/api/host/events'], ['PUT', '/api/host/events/order'], ['DELETE', '/api/host/events/order'],
    ]);
    expect(calls.filter(call => call.method === 'POST' || call.method === 'PUT').map(call => call.body)).toEqual([field, field, event, event]);
  });

  it('posts realtime input including decidedAt and queries strategy hits with pagination', async () => {
    const api = createHttpDemoApi();
    const input = { eventCode: 'order', eventRecord: { amount: 1680 }, includeDraft: true, decidedAt: '2026-02-01T00:00:00Z' };
    expect(await api.ingest(input)).toEqual(detail);
    expect(await api.hits('high_value_order', { page: 2, pageSize: 5 })).toEqual({ items: [], total: 0, page: 2, pageSize: 5 });
    expect(calls).toEqual([
      { method: 'POST', url: '/api/demo/ingest', body: input },
      { method: 'GET', url: '/api/strategies/high_value_order/hits?page=2&pageSize=5' },
    ]);
  });

  it('preserves error envelopes, issues, and non-JSON failures', async () => {
    server.use(
      http.post('/api/host/fields', () => HttpResponse.json({ error: '编码重复', issues: [{ code: 'duplicate', path: ['code'], params: { value: field.code } }] }, { status: 409 })),
      http.get('/api/host/events/missing', () => HttpResponse.json({ error: '事件不存在' }, { status: 404 })),
      http.get('/api/strategies/broken/hits', () => new HttpResponse('bad gateway', { status: 502 })),
    );
    const api = createHttpDemoApi();
    const failure = await api.fields.create(field).catch(error => error);
    expect(failure).toBeInstanceOf(DemoApiError);
    expect(failure).toMatchObject({ status: 409, message: '编码重复', issues: [{ code: 'duplicate', path: ['code'], params: { value: 'a/b' } }] });
    await expect(api.events.get('missing')).rejects.toMatchObject({ status: 404, message: '事件不存在' });
    await expect(api.hits('broken', { page: 1, pageSize: 20 })).rejects.toThrow('Request failed (502)');
  });

  it('forwards AbortSignal and propagates fetch aborts', async () => {
    // jsdom and Node Fetch use different AbortSignal realms; inspect the transport boundary directly.
    const controller = new AbortController();
    const fetchMock = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    vi.stubGlobal('fetch', fetchMock);
    const api = createHttpDemoApi();
    const pending = api.fields.list(controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal);
  });
});
