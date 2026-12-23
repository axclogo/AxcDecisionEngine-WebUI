import { describe, expect, it, vi } from 'vitest';
import { createHttpClient, HttpError } from './client';

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('createHttpClient', () => {
  it('serializes query filters and request headers', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json({ items: [], total: 0, page: 1, pageSize: 20 }));
    const client = createHttpClient({ base: '/api/', fetch: fetch as typeof globalThis.fetch, headers: () => ({ Authorization: 'Bearer token' }) });
    await client.strategies.list({ page: 1, pageSize: 20, status: 'online' });
    expect(fetch.mock.calls[0][0]).toBe('/api/strategies?page=1&pageSize=20&status=online');
    expect(fetch.mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer token' });
  });
  it('keeps false filters and handles 204', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json(null, 204));
    const client = createHttpClient({ fetch: fetch as typeof globalThis.fetch });
    await client.trace.events({ page: 1, pageSize: 20, hit: false, from: 'a', to: 'b' });
    expect(fetch.mock.calls[0][0]).toContain('hit=false');
    await expect(client.variables.remove('code')).resolves.toBeUndefined();
    expect(fetch.mock.calls[1][1]?.method).toBe('DELETE');
  });
  it('rejects malformed error envelopes without inventing server details', async () => {
    const client = createHttpClient({ fetch: vi.fn(async () => json({ unexpected: true }, 500)) as typeof globalThis.fetch });
    await expect(client.catalog.get()).rejects.toMatchObject({ status: 500, message: 'HTTP 500' });
  });
  it('throws HttpError with server issues', async () => {
    const issues = [{ code: 'required', path: ['name'], params: {} }];
    const client = createHttpClient({ fetch: vi.fn<typeof globalThis.fetch>(async () => json({ error: 'invalid', issues }, 422)) as typeof globalThis.fetch });
    await expect(client.variables.create({} as never)).rejects.toMatchObject({ name: 'HttpError', status: 422, message: 'invalid', issues });
    await expect(client.variables.create({} as never)).rejects.toBeInstanceOf(HttpError);
  });
});
