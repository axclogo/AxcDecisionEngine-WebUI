import type { DecisionSource, EventRow, HostCatalog, LogEntry, Paged, SimulationInput, Strategy, StoredStrategy, StrategyRow, StrategyStatus, TestResult, TraceDetail, VariableDefinition, StoredVariable, VariableRow, VariableKind } from './protocol';

export interface CatalogClient { get(signal?: AbortSignal): Promise<{ protocolVersion: number; host: HostCatalog }> }
export interface VariableClient {
  list(query: { page: number; pageSize: number; q?: string; kind?: VariableKind }, signal?: AbortSignal): Promise<Paged<VariableRow>>;
  definitions(signal?: AbortSignal): Promise<VariableDefinition[]>;
  get(code: string, signal?: AbortSignal): Promise<StoredVariable>;
  create(def: VariableDefinition): Promise<StoredVariable>;
  /** `version` is the record's `updatedAt` the edit started from; the host rejects a newer record with 409 `staleData`. */
  update(code: string, def: VariableDefinition, version?: string): Promise<StoredVariable>;
  remove(code: string): Promise<void>;
  runScriptTests(def: VariableDefinition, signal?: AbortSignal): Promise<TestResult[]>;
  log(code: string, query: { page: number; pageSize: number }, signal?: AbortSignal): Promise<Paged<LogEntry>>;
}
export interface StrategyClient {
  list(query: { page: number; pageSize: number; q?: string; event?: string; status?: StrategyStatus }, signal?: AbortSignal): Promise<Paged<StrategyRow>>;
  get(code: string, signal?: AbortSignal): Promise<StoredStrategy>;
  /** Every strategy definition, optionally only those of one event, in one request (for ordering and set validation). */
  definitions(query: { event?: string }, signal?: AbortSignal): Promise<Strategy[]>;
  create(strategy: Strategy): Promise<StoredStrategy>;
  /** `version` is the record's `updatedAt` the edit started from; the host rejects a newer record with 409 `staleData`. */
  update(code: string, strategy: Strategy, version?: string): Promise<StoredStrategy>;
  setStatus(code: string, status: StrategyStatus): Promise<StoredStrategy>;
  setPriority(code: string, priority: number): Promise<StoredStrategy>;
  remove(code: string): Promise<void>;
  log(code: string, query: { page: number; pageSize: number }, signal?: AbortSignal): Promise<Paged<LogEntry>>;
}
export interface SimulationClient { run(input: SimulationInput, signal?: AbortSignal): Promise<TraceDetail> }
export interface TraceClient {
  events(query: { page: number; pageSize: number; eventCode?: string; hit?: boolean; decision?: string; incomplete?: boolean; from: string; to: string; eventId?: string; source?: DecisionSource }, signal?: AbortSignal): Promise<Paged<EventRow>>;
  detail(eventId: string, signal?: AbortSignal): Promise<TraceDetail>;
}
/** The complete host API, as returned by `createHttpClient`. */
export interface DecisionClient { catalog: CatalogClient; variables: VariableClient; strategies: StrategyClient; simulation: SimulationClient; trace: TraceClient }
/**
 * What a custom client must provide: `DecisionProvider` calls only `catalog.get` and `variables.definitions`; each page
 * also needs the methods listed in `clientRequirements`, so a host embedding one page implements only that page's API.
 * 自定义 client 只需 Provider 的两个方法加上所嵌页面在 `clientRequirements` 中列出的方法。
 */
export type DecisionClientParts = {
  catalog: CatalogClient;
  variables: Pick<VariableClient, 'definitions'> & Partial<VariableClient>;
  strategies?: Partial<StrategyClient>;
  simulation?: Partial<SimulationClient>;
  trace?: Partial<TraceClient>;
};
export type ClientSection = 'variables' | 'strategies' | 'simulation' | 'trace';
type Requirement = { [K in ClientSection]?: readonly (keyof DecisionClient[K])[] };
/** Client methods each SDK surface calls. A surface rendered without them fails with the missing method names. */
export const clientRequirements = {
  VariablesPage: { variables: ['list', 'get', 'create', 'update', 'remove', 'runScriptTests', 'log'] },
  VariableEditor: { variables: ['runScriptTests', 'log'] },
  StrategiesPage: { strategies: ['list', 'get', 'definitions', 'create', 'update', 'setStatus', 'setPriority', 'remove', 'log'] },
  StrategyEditor: { strategies: ['definitions'] },
  SimulationPage: { simulation: ['run'], strategies: ['definitions'] },
  TraceEventsPage: { trace: ['events', 'detail'] },
} as const satisfies Record<string, Requirement>;
export type ClientSurface = keyof typeof clientRequirements;
/** Client sections narrowed to the methods `surface` calls. */
export type SurfaceClient<S extends ClientSurface> = {
  [K in keyof (typeof clientRequirements)[S] & ClientSection]: Pick<DecisionClient[K], Extract<(typeof clientRequirements)[S][K] extends readonly (infer M)[] ? M : never, keyof DecisionClient[K]>>
};
/** Narrows `client` to what `surface` calls; throws an Error naming every method the client lacks. */
export function requireClient<S extends ClientSurface>(client: DecisionClientParts, surface: S): SurfaceClient<S> {
  const requirement: Requirement = clientRequirements[surface];
  const missing = (Object.entries(requirement) as [ClientSection, readonly string[]][]).flatMap(([section, methods]) =>
    methods.filter(method => typeof (client[section] as Record<string, unknown> | undefined)?.[method] !== 'function').map(method => `${section}.${method}`));
  if (missing.length) throw new Error(`${surface} 需要宿主 client 实现：${missing.join('、')} / ${surface} requires client methods: ${missing.join(', ')}`);
  return client as unknown as SurfaceClient<S>;
}
