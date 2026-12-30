import type { DecisionClient } from './core/client';
import type { Issue } from './core/protocol';
import { z } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string, public issues?: Issue[]) { super(message); this.name = 'HttpError'; }
}

/** Options of `createHttpClient`. */
export type HttpClientOptions = {
  /** Host API prefix; default `/api`. */
  base?: string;
  /** Extra headers read on every request, e.g. auth tokens or tenant ids. */
  headers?: () => Record<string, string>;
  credentials?: RequestCredentials;
  fetch?: typeof fetch;
  /**
   * Turns every response into the route's payload, or throws `HttpError` (with `issues` for field errors).
   * Defaults to `decodeResponse`: plain JSON bodies and the `{ error, issues }` envelope. Gateways that wrap
   * payloads, e.g. `{ code, msg, data }`, only replace this.
   * 把响应解析为路由载荷或抛出 `HttpError`；网关包了一层外壳时只需替换它。
   */
  decode?: (response: Response) => Promise<unknown>;
};
const encode = encodeURIComponent;
const errorEnvelope = z.object({ error: z.string(), issues: z.array(z.object({ code: z.string(), path: z.array(z.union([z.string(), z.number()])), params: z.record(z.string(), z.unknown()) })).optional() });

/** Default `decode`: JSON payloads, empty 204 bodies and the `{ error, issues }` error envelope. */
export async function decodeResponse(response: Response): Promise<unknown> {
  if (!response.ok) {
    const body = errorEnvelope.safeParse(await response.json().catch(() => undefined));
    if (!body.success) throw new HttpError(response.status, `HTTP ${response.status}`);
    throw new HttpError(response.status, body.data.error, body.data.issues as Issue[] | undefined);
  }
  if (response.status === 204) return undefined;
  return await response.json();
}
export function createHttpClient(options: HttpClientOptions = {}): DecisionClient {
  const base = (options.base ?? '/api').replace(/\/$/, '');
  const decode = options.decode ?? decodeResponse;
  const http = options.fetch ?? globalThis.fetch.bind(globalThis);
  async function request<T>(path: string, init: RequestInit & { version?: string } = {}, signal?: AbortSignal): Promise<T> {
    const { version, ...rest } = init;
    const headers = { ...(rest.body ? { 'Content-Type': 'application/json' } : {}), ...(version ? { 'If-Match': `"${version}"` } : {}), ...options.headers?.() };
    const response = await http(`${base}${path}`, { ...rest, credentials: options.credentials, signal, headers });
    return await decode(response) as T;
  }
  const get = <T>(path: string, signal?: AbortSignal) => request<T>(path, {}, signal);
  const send = <T>(method: string, path: string, body?: unknown, signal?: AbortSignal, version?: string) => request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body), version }, signal);
  const query = (values: Record<string, unknown>) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== '') params.set(key, String(value));
    const result = params.toString();
    return result ? `?${result}` : '';
  };
  return {
    catalog: { get: signal => get('/catalog', signal) },
    variables: {
      list: (q, signal) => get(`/variables${query(q)}`, signal),
      definitions: signal => get('/variables/_definitions', signal),
      get: (code, signal) => get(`/variables/${encode(code)}`, signal),
      create: def => send('POST', '/variables', def),
      update: (code, def, version) => send('PUT', `/variables/${encode(code)}`, def, undefined, version),
      remove: code => send('DELETE', `/variables/${encode(code)}`),
      runScriptTests: (def, signal) => send('POST', '/variables/_script-tests', { definition: def }, signal),
      log: (code, q, signal) => get(`/variables/${encode(code)}/log${query(q)}`, signal),
    },
    strategies: {
      definitions: (q, signal) => get(`/strategies/_definitions${query(q)}`, signal),
      list: (q, signal) => get(`/strategies${query(q)}`, signal),
      get: (code, signal) => get(`/strategies/${encode(code)}`, signal),
      create: strategy => send('POST', '/strategies', strategy),
      update: (code, strategy, version) => send('PUT', `/strategies/${encode(code)}`, strategy, undefined, version),
      setStatus: (code, status) => send('PUT', `/strategies/${encode(code)}/status`, { status }),
      setPriority: (code, priority) => send('PUT', `/strategies/${encode(code)}/priority`, { priority }),
      remove: code => send('DELETE', `/strategies/${encode(code)}`),
      log: (code, q, signal) => get(`/strategies/${encode(code)}/log${query(q)}`, signal),
    },
    simulation: { run: (input, signal) => send('POST', '/simulation', input, signal) },
    trace: {
      events: (q, signal) => get(`/trace/events${query(q)}`, signal),
      detail: (eventId, signal) => get(`/trace/events/${encode(eventId)}`, signal),
    },
  };
}
