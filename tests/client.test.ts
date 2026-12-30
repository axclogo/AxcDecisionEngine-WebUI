import { describe, expect, it, vi } from 'vitest';
import { createHttpClient, HttpError } from '../src/client';

function jsonResponse(body: unknown, status = 200) { return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }); }

describe('createHttpClient', () => {
  it('maps every SDK resource to the documented HTTP route and query', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => jsonResponse({ ok: true }));
    const client = createHttpClient({ base: '/api/', fetch: fetchMock, headers: () => ({ 'X-Demo': '1' }) });
    await client.catalog.get();
    await client.variables.list({ page: 2, pageSize: 5, q: 'a b', kind: 'trend' });
    await client.variables.definitions();
    await client.variables.get('a/b');
    await client.variables.create({} as never);
    await client.variables.update('a/b', {} as never);
    await client.variables.runScriptTests({} as never);
    await client.variables.log('a/b', { page: 1, pageSize: 10 });
    await client.variables.remove('a/b');
    await client.strategies.list({ page: 1, pageSize: 10, q: 'x', event: 'order', status: 'online' });
    await client.strategies.get('s');
    await client.strategies.create({} as never);
    await client.strategies.update('s', {} as never);
    await client.strategies.setStatus('s', 'online');
    await client.strategies.setPriority('s', 20);
    await client.strategies.log('s', { page: 1, pageSize: 10 });
    await client.strategies.remove('s');
    await client.simulation.run({} as never);
    await client.trace.events({ page: 1, pageSize: 10, from: '2026-01-01', to: '2026-01-02', eventCode: 'order', hit: false, decision: 'PASS', incomplete: false, eventId: 'e' });
    await client.trace.detail('e/1');
    const calls = fetchMock.mock.calls.map(([url, init]) => [String(url), init?.method ?? 'GET']);
    expect(calls).toEqual([
      ['/api/catalog', 'GET'], ['/api/variables?page=2&pageSize=5&q=a+b&kind=trend', 'GET'], ['/api/variables/_definitions', 'GET'], ['/api/variables/a%2Fb', 'GET'],
      ['/api/variables', 'POST'], ['/api/variables/a%2Fb', 'PUT'], ['/api/variables/_script-tests', 'POST'], ['/api/variables/a%2Fb/log?page=1&pageSize=10', 'GET'], ['/api/variables/a%2Fb', 'DELETE'],
      ['/api/strategies?page=1&pageSize=10&q=x&event=order&status=online', 'GET'], ['/api/strategies/s', 'GET'], ['/api/strategies', 'POST'], ['/api/strategies/s', 'PUT'], ['/api/strategies/s/status', 'PUT'], ['/api/strategies/s/priority', 'PUT'], ['/api/strategies/s/log?page=1&pageSize=10', 'GET'], ['/api/strategies/s', 'DELETE'],
      ['/api/simulation', 'POST'], ['/api/trace/events?page=1&pageSize=10&from=2026-01-01&to=2026-01-02&eventCode=order&hit=false&decision=PASS&incomplete=false&eventId=e', 'GET'], ['/api/trace/events/e%2F1', 'GET'],
    ]);
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ 'X-Demo': '1' });
  });

  it('surfaces HTTP issues and handles 204', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => jsonResponse({ error: 'bad input', issues: [{ code: 'required', path: ['code'], params: {} }] }, 422));
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'bad input', issues: [{ code: 'required', path: ['code'], params: {} }] }, 422)).mockResolvedValueOnce(jsonResponse({ error: 'bad input', issues: [{ code: 'required', path: ['code'], params: {} }] }, 422)).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = createHttpClient({ fetch: fetchMock });
    await expect(client.variables.remove('x')).rejects.toMatchObject({ status: 422, issues: [{ code: 'required' }] });
    const error = await client.variables.remove('x').catch(value => value);
    expect(error).toBeInstanceOf(HttpError);
    await expect(client.variables.remove('x')).resolves.toBeUndefined();
  });
  it('serializes query filters and request headers', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => jsonResponse({ items: [], total: 0, page: 1, pageSize: 20 }));
    const client = createHttpClient({ base: '/api/', fetch: fetch as typeof globalThis.fetch, headers: () => ({ Authorization: 'Bearer token' }) });
    await client.strategies.list({ page: 1, pageSize: 20, status: 'online' });
    expect(fetch.mock.calls[0][0]).toBe('/api/strategies?page=1&pageSize=20&status=online');
    expect(fetch.mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer token' });
  });
  it('keeps false filters and handles 204', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => jsonResponse(null, 204));
    const client = createHttpClient({ fetch: fetch as typeof globalThis.fetch });
    await client.trace.events({ page: 1, pageSize: 20, hit: false, from: 'a', to: 'b' });
    expect(fetch.mock.calls[0][0]).toContain('hit=false');
    await expect(client.variables.remove('code')).resolves.toBeUndefined();
    expect(fetch.mock.calls[1][1]?.method).toBe('DELETE');
  });
  it('rejects malformed error envelopes without inventing server details', async () => {
    const client = createHttpClient({ fetch: vi.fn(async () => jsonResponse({ unexpected: true }, 500)) as typeof globalThis.fetch });
    await expect(client.catalog.get()).rejects.toMatchObject({ status: 500, message: 'HTTP 500' });
  });
  it('throws HttpError with server issues', async () => {
    const issues = [{ code: 'required', path: ['name'], params: {} }];
    const client = createHttpClient({ fetch: vi.fn<typeof globalThis.fetch>(async () => jsonResponse({ error: 'invalid', issues }, 422)) as typeof globalThis.fetch });
    await expect(client.variables.create({} as never)).rejects.toMatchObject({ name: 'HttpError', status: 422, message: 'invalid', issues });
    await expect(client.variables.create({} as never)).rejects.toBeInstanceOf(HttpError);
  });
  it('lets a gateway that wraps payloads replace only the decoder', async () => {
    // e.g. a platform gateway answering `{ code, msg, data }` with HTTP 200 for business errors.
    const issues = [{ code: 'required', path: ['name'], params: {} }];
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse({ code: 0, msg: 'ok', data: { protocolVersion: 1, host: {} } }))
      .mockResolvedValueOnce(jsonResponse({ code: 422, msg: '名称必填', data: { issues } }));
    const client = createHttpClient({
      fetch,
      decode: async response => {
        const body = await response.json() as { code: number; msg: string; data: { issues?: typeof issues } };
        if (body.code !== 0) throw new HttpError(body.code, body.msg, body.data.issues);
        return body.data;
      },
    });
    await expect(client.catalog.get()).resolves.toEqual({ protocolVersion: 1, host: {} });
    await expect(client.variables.create({} as never)).rejects.toMatchObject({ status: 422, message: '名称必填', issues });
  });

  it('forwards cancellation signals to fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({}), { status: 200 }));
    const client = createHttpClient({ fetch: fetchMock });
    const signal = AbortSignal.abort();
    await client.simulation.run({} as never, signal);
    await client.variables.runScriptTests({} as never, signal);
    expect(fetchMock.mock.calls.map(call => call[1]?.signal)).toEqual([signal, signal]);
  });
});
