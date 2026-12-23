import type { EventRow, HostCatalog, Issue, LogEntry, Paged, SimulationInput, Strategy, StrategyRecord, StrategyRow, StrategyStatus, TestResult, TraceDetail, VariableDefinition, VariableRecord, VariableRow, VariableKind } from './protocol';

export type { VariableKind };
export interface CatalogClient { get(signal?: AbortSignal): Promise<{ protocolVersion: number; host: HostCatalog }> }
export interface VariableClient {
  list(query: { page: number; pageSize: number; q?: string; kind?: VariableKind }, signal?: AbortSignal): Promise<Paged<VariableRow>>;
  definitions(signal?: AbortSignal): Promise<VariableDefinition[]>;
  get(code: string, signal?: AbortSignal): Promise<VariableRecord>;
  create(def: VariableDefinition, signal?: AbortSignal): Promise<VariableRecord>;
  update(code: string, def: VariableDefinition, signal?: AbortSignal): Promise<VariableRecord>;
  remove(code: string): Promise<void>;
  runScriptTests(def: VariableDefinition, signal?: AbortSignal): Promise<TestResult[]>;
  log(code: string, query: { page: number; pageSize: number }, signal?: AbortSignal): Promise<Paged<LogEntry>>;
}
export interface StrategyClient {
  list(query: { page: number; pageSize: number; q?: string; event?: string; status?: StrategyStatus }, signal?: AbortSignal): Promise<Paged<StrategyRow>>;
  get(code: string, signal?: AbortSignal): Promise<StrategyRecord>;
  create(strategy: Strategy): Promise<StrategyRecord>;
  update(code: string, strategy: Strategy): Promise<StrategyRecord>;
  setStatus(code: string, status: StrategyStatus): Promise<StrategyRecord>;
  setPriority(code: string, priority: number): Promise<StrategyRecord>;
  remove(code: string): Promise<void>;
  log(code: string, query: { page: number; pageSize: number }, signal?: AbortSignal): Promise<Paged<LogEntry>>;
}
export interface SimulationClient { run(input: SimulationInput, signal?: AbortSignal): Promise<TraceDetail> }
export interface TraceClient {
  events(query: { page: number; pageSize: number; eventCode?: string; hit?: boolean; decision?: string; incomplete?: boolean; from: string; to: string; eventId?: string }, signal?: AbortSignal): Promise<Paged<EventRow>>;
  detail(eventId: string, signal?: AbortSignal): Promise<TraceDetail>;
}
export interface DecisionClient { catalog: CatalogClient; variables: VariableClient; strategies: StrategyClient; simulation: SimulationClient; trace: TraceClient }
export type { Issue };
