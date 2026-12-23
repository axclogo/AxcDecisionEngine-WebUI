import type { DecisionClient } from './core/client';
import type { Issue } from './core/protocol';
import { z } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string, public issues?: Issue[]) { super(message); this.name = 'HttpError'; }
}

type Options = { base?: string; headers?: () => Record<string, string>; credentials?: RequestCredentials; fetch?: typeof fetch };
const encode = encodeURIComponent;
const errorEnvelope = z.object({ error: z.string(), issues: z.array(z.object({ code: z.string(), path: z.array(z.union([z.string(), z.number()])), params: z.record(z.string(), z.unknown()) })).optional() });

export function createHttpClient(options: Options = {}): DecisionClient {
  const base = (options.base ?? '/api').replace(/\/$/, '');
  const http = options.fetch ?? globalThis.fetch.bind(globalThis);
  async function request<T>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
    const response = await http(`${base}${path}`, { ...init, credentials: options.credentials, signal, headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers?.() } });
    if (!response.ok) {
      const body = errorEnvelope.safeParse(await response.json().catch(() => undefined));
      if (!body.success) throw new HttpError(response.status, `HTTP ${response.status}`);
      throw new HttpError(response.status, body.data.error, body.data.issues as Issue[] | undefined);
    }
    if (response.status === 204) return undefined as T;
    return await response.json() as T;
  }
  const get = <T>(path: string, signal?: AbortSignal) => request<T>(path, {}, signal);
  const send = <T>(method: string, path: string, body?: unknown, signal?: AbortSignal) => request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, signal);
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
      create: (def, signal) => send('POST', '/variables', def, signal),
      update: (code, def, signal) => send('PUT', `/variables/${encode(code)}`, def, signal),
      remove: code => send('DELETE', `/variables/${encode(code)}`),
      runScriptTests: (def, signal) => send('POST', '/variables/_script-tests', { definition: def }, signal),
      log: (code, q, signal) => get(`/variables/${encode(code)}/log${query(q)}`, signal),
    },
    strategies: {
      list: (q, signal) => get(`/strategies${query(q)}`, signal),
      get: (code, signal) => get(`/strategies/${encode(code)}`, signal),
      create: strategy => send('POST', '/strategies', strategy),
      update: (code, strategy) => send('PUT', `/strategies/${encode(code)}`, strategy),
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
