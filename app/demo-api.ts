import type { DataType, Issue, Outputs, Paged, TraceDetail } from '../src/core';

export type DemoFieldDefinition = { code: string; label: string; dataType: DataType; options?: string[] };
export type DemoEventDefinition = { code: string; label: string; fields: string[] };
export type DemoCatalogPage<T> = { items: T[]; total: number };
export type DemoIngestRequest = { eventCode: string; eventRecord: Record<string, unknown>; includeDraft?: boolean; decidedAt?: string };
export type StrategyHit = {
  eventId: string;
  eventCode: string;
  decidedAt: string;
  decision: string | null;
  conclusion: 'hit' | 'trialHit';
  branch: number | 'else' | null;
  outputs: Outputs | null;
};

export interface DemoFieldsClient {
  list(signal?: AbortSignal): Promise<DemoCatalogPage<DemoFieldDefinition>>;
  get(code: string, signal?: AbortSignal): Promise<DemoFieldDefinition>;
  create(definition: DemoFieldDefinition, signal?: AbortSignal): Promise<DemoFieldDefinition>;
  update(code: string, definition: DemoFieldDefinition, signal?: AbortSignal): Promise<DemoFieldDefinition>;
  remove(code: string, signal?: AbortSignal): Promise<void>;
}

export interface DemoEventsClient {
  list(signal?: AbortSignal): Promise<DemoCatalogPage<DemoEventDefinition>>;
  get(code: string, signal?: AbortSignal): Promise<DemoEventDefinition>;
  create(definition: DemoEventDefinition, signal?: AbortSignal): Promise<DemoEventDefinition>;
  update(code: string, definition: DemoEventDefinition, signal?: AbortSignal): Promise<DemoEventDefinition>;
  remove(code: string, signal?: AbortSignal): Promise<void>;
}

export type DemoHitsQuery = { page: number; pageSize: number };

export interface DemoApi {
  fields: DemoFieldsClient;
  events: DemoEventsClient;
  ingest(request: DemoIngestRequest, signal?: AbortSignal): Promise<TraceDetail>;
  hits(code: string, query: DemoHitsQuery, signal?: AbortSignal): Promise<Paged<StrategyHit>>;
}

export class DemoApiError extends Error {
  readonly status: number;
  readonly issues?: Issue[];

  constructor(message: string, status: number, issues?: Issue[]) {
    super(message);
    this.name = 'DemoApiError';
    this.status = status;
    this.issues = issues;
  }
}

type ErrorBody = { error?: unknown; issues?: unknown };
const copy = <T>(value: T): T => structuredClone(value);
const encode = encodeURIComponent;

async function readError(response: Response): Promise<DemoApiError> {
  let body: ErrorBody = {};
  try { body = await response.json() as ErrorBody; } catch { /* 代理可能返回空响应或非 JSON 错误。/ A proxy may return an empty or non-JSON error. */ }
  const message = typeof body.error === 'string' ? body.error : typeof body.error === 'object' && body.error !== null ? JSON.stringify(body.error) : `请求失败 / Request failed (${response.status})`;
  const issues = Array.isArray(body.issues) ? body.issues as Issue[] : undefined;
  return new DemoApiError(message, response.status, issues);
}

/** Demo 专用传输层；框架无关的 DecisionClient 契约保持不变。/ Demo-only transport; the DecisionClient contract stays unchanged. */
export function createHttpDemoApi(base = '/api'): DemoApi {
  const root = base.replace(/\/+$/, '');
  async function request<T>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${root}${path}`, {
      ...init,
      signal,
      headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
    });
    if (!response.ok) throw await readError(response);
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }
  const save = <T>(path: string, value: unknown, method: 'POST' | 'PUT', signal?: AbortSignal) => request<T>(path, { method, body: JSON.stringify(value) }, signal);
  const resource = <T>(collection: string) => ({
    list: (signal?: AbortSignal) => request<DemoCatalogPage<T>>(`/host/${collection}`, {}, signal),
    get: (code: string, signal?: AbortSignal) => request<T>(`/host/${collection}/${encode(code)}`, {}, signal),
    create: (definition: T, signal?: AbortSignal) => save<T>(`/host/${collection}`, definition, 'POST', signal),
    update: (code: string, definition: T, signal?: AbortSignal) => save<T>(`/host/${collection}/${encode(code)}`, definition, 'PUT', signal),
    remove: (code: string, signal?: AbortSignal) => request<void>(`/host/${collection}/${encode(code)}`, { method: 'DELETE' }, signal),
  });
  return {
    fields: resource<DemoFieldDefinition>('fields'),
    events: resource<DemoEventDefinition>('events'),
    ingest: (input, signal) => request<TraceDetail>('/demo/ingest', { method: 'POST', body: JSON.stringify(input) }, signal),
    hits: (code, query, signal) => {
      const search = new URLSearchParams({ page: String(query.page), pageSize: String(query.pageSize) });
      return request<Paged<StrategyHit>>(`/strategies/${encode(code)}/hits?${search}`, {}, signal);
    },
  };
}

/** Demo 页面与 fixture 断言共用。/ Shared by Demo pages and fixture assertions. */
export function demoErrorMessage(error: unknown): string {
  return String(error instanceof Error ? error.message : error);
}

export function demoErrorIssues(error: unknown): Issue[] {
  return error instanceof DemoApiError && error.issues ? copy(error.issues) : [];
}


