import { decodeResponse, type DataType, type JsonObject, type Outputs, type Paged, type TraceDetail } from '@axclogo/decision-workbench';

export type DemoFieldDefinition = { code: string; label: string; dataType: DataType; options?: string[] };
export type DemoEventDefinition = { code: string; label: string; fields: string[] };
export type DemoCatalogPage<T> = { items: T[]; total: number };
export type DemoIngestRequest = { eventCode: string; eventRecord: JsonObject; includeDraft?: boolean; decidedAt?: string };
export type StrategyHit = {
  eventId: string; eventCode: string; decidedAt: string; decision: string | null;
  conclusion: 'hit' | 'trialHit'; branch: number | 'else' | null; outputs: Outputs | null;
};

/** One editable host-catalog collection (fields or events). */
export interface DemoCatalogResource<T> {
  list(signal?: AbortSignal): Promise<DemoCatalogPage<T>>;
  create(definition: T): Promise<T>;
  update(code: string, definition: T): Promise<T>;
  remove(code: string): Promise<void>;
}

/** The reference host's Demo-only routes, beside the SDK's `DecisionClient`. / Demo 专用接口，独立于 SDK 的 DecisionClient。 */
export interface DemoApi {
  fields: DemoCatalogResource<DemoFieldDefinition>;
  events: DemoCatalogResource<DemoEventDefinition>;
  ingest(request: DemoIngestRequest, signal?: AbortSignal): Promise<TraceDetail>;
  hits(code: string, query: { page: number; pageSize: number }, signal?: AbortSignal): Promise<Paged<StrategyHit>>;
}

const encode = encodeURIComponent;

/** `http` replaces the global fetch, e.g. to add credentials. */
export function createHttpDemoApi(base = '/api', http: typeof fetch = (input, init) => fetch(input, init)): DemoApi {
  const root = base.replace(/\/+$/, '');
  async function request<T>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
    const response = await http(`${root}${path}`, { ...init, signal, headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
    return await decodeResponse(response) as T;
  }
  const resource = <T>(collection: string): DemoCatalogResource<T> => ({
    list: signal => request(`/host/${collection}`, {}, signal),
    create: definition => request(`/host/${collection}`, { method: 'POST', body: JSON.stringify(definition) }),
    update: (code, definition) => request(`/host/${collection}/${encode(code)}`, { method: 'PUT', body: JSON.stringify(definition) }),
    remove: code => request(`/host/${collection}/${encode(code)}`, { method: 'DELETE' }),
  });
  return {
    fields: resource('fields'),
    events: resource('events'),
    ingest: (input, signal) => request('/demo/ingest', { method: 'POST', body: JSON.stringify(input) }, signal),
    hits: (code, query, signal) => request(`/strategies/${encode(code)}/hits?${new URLSearchParams({ page: String(query.page), pageSize: String(query.pageSize) })}`, {}, signal),
  };
}
