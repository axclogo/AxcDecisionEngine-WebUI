import type {
  DecisionClient, DecisionResult, EventRow, HostCatalog, LogEntry, Paged, SimulationInput,
  Strategy, StrategyRecord, StrategyRow, StrategyStatus, TraceDetail, VariableDefinition, VariableRecord, VariableRow,
} from '../src/core';
import { providerOutputType } from '../src/core/variable';
import { demoHost } from './host-seed';
import { mockEngine, type DemoEngine } from './mock-engine';

const now = () => new Date().toISOString();
const copy = <T>(value: T): T => structuredClone(value);
const page = <T>(items: T[], query: { page: number; pageSize: number }): Paged<T> => {
  const safePage = Math.max(1, Math.trunc(query.page)); const pageSize = Math.max(1, Math.trunc(query.pageSize));
  return { items: copy(items.slice((safePage - 1) * pageSize, safePage * pageSize)), total: items.length, page: safePage, pageSize };
};
const throwAborted = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('Aborted', 'AbortError'); };

export function seedDefinitions(): VariableDefinition[] {
  return [
    { version: 1, code: 'order_count_30d', name: '30天下单次数', description: '按用户统计近期订单量', kind: 'aggregate', spec: { events: ['order'], precondition: null, groupBy: ['user'], function: 'count', window: { type: 'near', count: 30, unit: 'day' }, maxLag: { count: 3, unit: 'day' } } },
    { version: 1, code: 'order_amount_half', name: '订单金额趋势', description: '近30天前后半段金额变化', kind: 'trend', spec: { scope: { events: ['order'], precondition: null, groupBy: ['user'], function: 'sum', target: 'amount' }, algorithm: 'half', range: { count: 30, unit: 'day' }, interval: { count: 1, unit: 'day' }, thresholds: { up: 20, down: 20 }, minTotal: 100, maxLag: { count: 2, unit: 'hour' } } },
    { version: 1, code: 'risk_score', name: '风险评分', description: '规则模型风险评分', kind: 'lookup', spec: { provider: 'risk', config: { model: 'rules' }, key: 'user', onMissing: { mode: 'default', value: 0 } } },
  ];
}

export function seedStrategies(): Strategy[] {
  return [
    { code: 'high_value_order', name: '高价值订单', description: '金额超过1000进入人工审核', event: 'order', status: 'online', priority: 10, mode: 'normal', condition: { combinator: 'and', not: false, rules: [{ field: 'amount', operator: '>=', value: 1000 }] }, plugin: null, outputs: { labels: ['HIGH_VALUE'], decision: 'REVIEW', interrupt: true }, branches: null, else: null, frequency: { key: 'user', window: { count: 1, unit: 'day' } }, pluginCall: null },
    { code: 'order_received', name: '订单接收', description: '其他订单正常通过', event: 'order', status: 'online', priority: 100, mode: 'normal', condition: { combinator: 'and', not: false, rules: [{ field: 'amount', operator: '>=', value: 0 }] }, plugin: null, outputs: { labels: ['ORDER_RECEIVED'], decision: 'PASS', interrupt: false }, branches: null, else: null, frequency: null, pluginCall: null },
  ];
}

function definitionRow(def: VariableDefinition, record: VariableRecord, strategies: Strategy[]): VariableRow {
  let outputType = def.kind === 'trend' ? 'number' : 'string';
  if (def.kind === 'lookup') { const spec = def.spec as Extract<VariableDefinition, { kind: 'lookup' }>['spec']; outputType = providerOutputType(demoHost(), spec.provider, spec.config); }
  if (def.kind === 'expression' || def.kind === 'script') outputType = (def.spec as Extract<VariableDefinition, { kind: 'expression' }>['spec']).outputType;
  if (def.kind === 'aggregate') { const spec = def.spec as Extract<VariableDefinition, { kind: 'aggregate' }>['spec']; outputType = spec.function === 'top_n' ? 'array' : spec.function === 'count' ? 'number' : demoHost().fields[spec.target ?? '']?.dataType ?? 'string'; }
  return { code: def.code, name: def.name, kind: def.kind, outputType, referencedBy: strategies.filter(strategy => JSON.stringify(strategy.condition).includes(def.code) || JSON.stringify(strategy.branches).includes(def.code)).length, updatedBy: record.updatedBy, updatedAt: record.updatedAt };
}

export function createFixtureClient(options: { host?: HostCatalog; engine?: DemoEngine; seed?: boolean } = {}): DecisionClient & {
  /** Demo/test helpers, deliberately outside the production DecisionClient API. */
  reset(): void;
  snapshot(): { host: HostCatalog; definitions: VariableDefinition[]; strategies: Strategy[]; traces: TraceDetail[] };
} {
  const host = options.host ?? demoHost(); const engine = options.engine ?? mockEngine;
  const variables = new Map<string, VariableRecord>(); const strategies = new Map<string, StrategyRecord>(); let traces: TraceDetail[] = [];
  const variableLogs = new Map<string, LogEntry[]>(); const strategyLogs = new Map<string, LogEntry[]>();
  const append = (logs: Map<string, LogEntry[]>, code: string, action: LogEntry['action'], summary: string) => logs.set(code, [...(logs.get(code) ?? []), { at: now(), actor: 'demo@local', action, summary }]);
  const findVariable = (code: string) => { const record = variables.get(code); if (!record) throw new Error(`变量不存在 / Variable not found: ${code}`); return record; };
  const findStrategy = (code: string) => { const record = strategies.get(code); if (!record) throw new Error(`策略不存在 / Strategy not found: ${code}`); return record; };

  function seed() {
    variables.clear(); strategies.clear(); traces = []; variableLogs.clear(); strategyLogs.clear();
    seedDefinitions().forEach((definition, index) => {
      const at = `2026-01-0${index + 1}T00:00:00Z`;
      variables.set(definition.code, { definition: copy(definition), createdAt: at, updatedAt: at, updatedBy: 'fixture' });
      append(variableLogs, definition.code, 'create', `创建变量 ${definition.name}`);
    });
    seedStrategies().forEach((strategy, index) => {
      const at = `2026-01-0${index + 2}T00:00:00Z`;
      strategies.set(strategy.code, { strategy: copy(strategy), transitions: [strategy.status], createdAt: at, updatedAt: at, updatedBy: 'fixture' });
      append(strategyLogs, strategy.code, 'create', `创建策略 ${strategy.name}`);
    });
    const sample = sampleTrace();
    traces = [sample];
  }
  function sampleTrace(): TraceDetail {
    const input: SimulationInput = { eventCode: 'order', eventRecord: { user: 'u-1001', amount: 1280, channel: 'app', region: 'shanghai', createdAt: '2026-01-01T08:00:00Z' }, snapshotVariables: { order_count_30d: 8, 'order_amount_half.value': 25, 'order_amount_half.category': 'up', risk_score: 72 }, decidedAt: '2026-01-01T08:00:00Z', includeDraft: true, pluginMode: 'asConfigured' };
    return run(input, 'fixture-order-1');
  }
  function run(input: SimulationInput, eventId?: string): TraceDetail {
    if (!host.events[input.eventCode]) throw new Error(`事件不存在 / Unknown event: ${input.eventCode}`);
    if (traces.some(trace => trace.eventId === eventId)) throw new Error(`eventId 已存在: ${eventId}`);
    const set = { version: 1 as const, strategies: [...strategies.values()].map(record => record.strategy) };
    const definitions = [...variables.values()].map(record => record.definition);
    const issues = engine.validateDecisionSet(set, host, definitions);
    if (issues.length) throw new Error(`策略集校验失败: ${issues.map(item => `${item.code} ${JSON.stringify(item.path)}`).join('; ')}`);
    const effective = { ...input, eventId: eventId ?? `sim-${crypto.randomUUID()}`, decidedAt: input.decidedAt ?? new Date().toISOString() };
    const result: DecisionResult = engine.simulate(effective, host, set.strategies, definitions);
    const detail = { eventCode: input.eventCode, eventId: result.eventId, eventRecord: copy(input.eventRecord), result, strategies: copy(set.strategies), variables: copy(definitions) };
    traces = [detail, ...traces]; return copy(detail);
  }
  if (options.seed !== false) seed();
  else { variables.clear(); strategies.clear(); traces = []; }

  return {
    catalog: { get: async signal => { throwAborted(signal); return { protocolVersion: host.protocolVersion, host: copy(host) }; } },
    variables: {
      list: async (query, signal) => { throwAborted(signal); const q = query.q?.toLowerCase(); return page([...variables.values()].map(record => definitionRow(record.definition, record, [...strategies.values()].map(item => item.strategy))).filter(row => (!q || `${row.code} ${row.name}`.toLowerCase().includes(q)) && (!query.kind || row.kind === query.kind)), query); },
      definitions: async signal => { throwAborted(signal); return copy([...variables.values()].map(record => record.definition)); },
      get: async (code, signal) => { throwAborted(signal); return copy(findVariable(code)); },
      create: async def => {
        if (variables.has(def.code)) throw new Error(`变量编码已存在: ${def.code}`);
        const next = [...variables.values()].map(record => record.definition).concat(def);
        const issues = engine.validateVariable(def, host, next); if (issues.length) throw new Error(JSON.stringify(issues));
        const at = now(); variables.set(def.code, { definition: copy(def), createdAt: at, updatedAt: at, updatedBy: 'demo@local' }); append(variableLogs, def.code, 'create', `创建变量 ${def.name}`); return copy(findVariable(def.code));
      },
      update: async (code, def) => {
        const previous = findVariable(code);
        if (def.code !== code && variables.has(def.code)) throw new Error(`变量编码已存在: ${def.code}`);
        const others = [...variables.values()].filter(record => record !== previous).map(record => record.definition);
        const issues = engine.validateVariable(def, host, [...others, def]); if (issues.length) throw new Error(JSON.stringify(issues));
        const at = now(); variables.delete(code); variableLogs.set(code, variableLogs.get(code) ?? []);
        variables.set(def.code, { ...previous, definition: copy(def), updatedAt: at, updatedBy: 'demo@local' }); append(variableLogs, def.code, 'update', `更新变量 ${def.name}`); return copy(findVariable(def.code));
      },
      remove: async code => { findVariable(code); const used = [...strategies.values()].some(record => JSON.stringify(record.strategy).includes(code)); if (used) throw new Error(`变量仍被策略引用: ${code}`); variables.delete(code); append(variableLogs, code, 'remove', `删除变量 ${code}`); },
      runScriptTests: async def => engine.runVariableTests(def, host, [...variables.values()].map(record => record.definition)),
      log: async (code, query, signal) => { throwAborted(signal); return page(variableLogs.get(code) ?? [], query); },
    },
    strategies: {
      list: async (query, signal) => { throwAborted(signal); const q = query.q?.toLowerCase(); return page([...strategies.values()].map((record): StrategyRow => ({ code: record.strategy.code, name: record.strategy.name, event: record.strategy.event, mode: record.strategy.mode, status: record.strategy.status, priority: record.strategy.priority, transitions: record.transitions, updatedBy: record.updatedBy, updatedAt: record.updatedAt })).filter(row => (!q || `${row.code} ${row.name}`.toLowerCase().includes(q)) && (!query.event || row.event === query.event) && (!query.status || row.status === query.status)), query); },
      get: async (code, signal) => { throwAborted(signal); return copy(findStrategy(code)); },
      create: async strategy => {
        if (strategies.has(strategy.code)) throw new Error(`策略编码已存在: ${strategy.code}`);
        const next = [...strategies.values()].map(record => record.strategy).concat(strategy);
        const issues = engine.validateDecisionSet({ version: 1, strategies: next }, host, [...variables.values()].map(record => record.definition));
        if (issues.length) throw new Error(JSON.stringify(issues));
        const at = now(); strategies.set(strategy.code, { strategy: copy(strategy), transitions: [strategy.status], createdAt: at, updatedAt: at, updatedBy: 'demo@local' }); append(strategyLogs, strategy.code, 'create', `创建策略 ${strategy.name}`); return copy(findStrategy(strategy.code));
      },
      update: async (code, strategy) => {
        const previous = findStrategy(code); if (strategy.code !== code && strategies.has(strategy.code)) throw new Error(`策略编码已存在: ${strategy.code}`);
        const next = [...strategies.values()].filter(record => record !== previous).map(record => record.strategy).concat(strategy);
        const issues = engine.validateDecisionSet({ version: 1, strategies: next }, host, [...variables.values()].map(record => record.definition)); if (issues.length) throw new Error(JSON.stringify(issues));
        const at = now(); strategies.delete(code); strategies.set(strategy.code, { ...previous, strategy: copy(strategy), updatedAt: at, updatedBy: 'demo@local' }); append(strategyLogs, strategy.code, 'update', `更新策略 ${strategy.name}`); return copy(findStrategy(strategy.code));
      },
      setStatus: async (code, status: StrategyStatus) => { const record = findStrategy(code); const strategy = { ...record.strategy, status }; const issues = engine.validateDecisionSet({ version: 1, strategies: [...strategies.values()].map(item => item.strategy.code === code ? strategy : item.strategy) }, host, [...variables.values()].map(record => record.definition)); if (issues.length) throw new Error(JSON.stringify(issues)); strategies.set(code, { ...record, strategy, transitions: [...new Set([...record.transitions, status])], updatedAt: now(), updatedBy: 'demo@local' }); append(strategyLogs, code, 'status', `状态变更为 ${status}`); return copy(findStrategy(code)); },
      setPriority: async (code, priority) => { const record = findStrategy(code); const strategy = { ...record.strategy, priority }; const issues = engine.validateDecisionSet({ version: 1, strategies: [...strategies.values()].map(item => item.strategy.code === code ? strategy : item.strategy) }, host, [...variables.values()].map(record => record.definition)); if (issues.length) throw new Error(JSON.stringify(issues)); strategies.set(code, { ...record, strategy, updatedAt: now(), updatedBy: 'demo@local' }); append(strategyLogs, code, 'priority', `优先级变更为 ${priority}`); return copy(findStrategy(code)); },
      remove: async code => { findStrategy(code); strategies.delete(code); append(strategyLogs, code, 'remove', `删除策略 ${code}`); },
      log: async (code, query, signal) => { throwAborted(signal); return page(strategyLogs.get(code) ?? [], query); },
    },
    simulation: { run: async input => copy(run(input)) },
    trace: {
      events: async (query, signal) => { throwAborted(signal); const from = Date.parse(query.from); const to = Date.parse(query.to); return page(traces.map((trace): EventRow => ({ eventId: trace.eventId, eventCode: trace.eventCode, decidedAt: trace.result.decidedAt, hit: trace.result.hit, decision: trace.result.decision, incomplete: trace.result.incomplete, hitCount: trace.result.strategies.filter(item => item.conclusion === 'hit' || item.conclusion === 'trialHit').length })).filter(row => Date.parse(row.decidedAt) >= from && Date.parse(row.decidedAt) <= to && (!query.eventCode || row.eventCode === query.eventCode) && (query.hit === undefined || row.hit === query.hit) && (!query.decision || row.decision === query.decision) && (query.incomplete === undefined || row.incomplete === query.incomplete) && (!query.eventId || row.eventId.includes(query.eventId))), query); },
      detail: async (eventId, signal) => { throwAborted(signal); const trace = traces.find(item => item.eventId === eventId); if (!trace) throw new Error(`事件不存在 / Event not found: ${eventId}`); return copy(trace); },
    },
    reset: seed,
    snapshot: () => ({ host: copy(host), definitions: copy([...variables.values()].map(record => record.definition)), strategies: copy([...strategies.values()].map(record => record.strategy)), traces: copy(traces) }),
  };
}

