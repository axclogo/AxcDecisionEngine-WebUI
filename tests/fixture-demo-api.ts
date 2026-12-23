import type { DecisionClient, HostCatalog, Issue, Paged, TraceDetail, VariableDefinition } from '../src/core';
import type { DemoApi, DemoCatalogPage, DemoEventDefinition, DemoFieldDefinition, DemoIngestRequest, StrategyHit } from '../app/demo-api';
import { mockEngine } from './mock-engine';

type SnapshotClient = DecisionClient & { snapshot(): { host: HostCatalog; definitions: VariableDefinition[]; strategies: import('../src/core').Strategy[]; traces: TraceDetail[] } };
const copy = <T>(value: T): T => structuredClone(value);
const page = <T>(items: T[], query: { page: number; pageSize: number }): Paged<T> => {
  const safePage = Math.max(1, Math.trunc(query.page));
  const pageSize = Math.max(1, Math.trunc(query.pageSize));
  return { items: copy(items.slice((safePage - 1) * pageSize, safePage * pageSize)), total: items.length, page: safePage, pageSize };
};
const throwAborted = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('Aborted', 'AbortError'); };
const catalog = <T extends object>(source: Record<string, T>): DemoCatalogPage<T & { code: string }> => ({ items: copy(Object.entries(source).map(([code, value]) => ({ ...value, code }))), total: Object.keys(source).length });
const invalid = (issues: Issue[]) => new Error(`目录无效 / Invalid catalog: ${issues.map(issue => `${issue.code} ${JSON.stringify(issue.path)}`).join('; ')}`);

function assertCode(code: string) {
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(code)) throw new Error('编码必须以字母开头，且只包含字母、数字、下划线或连字符 / Invalid code');
}
function assertUnique(source: Record<string, unknown>, code: string, current?: string) {
  if (code !== current && source[code]) throw new Error(`编码已存在 / Code already exists: ${code}`);
}

/** 内存 Demo 传输层；host 与 fixture DecisionClient 刻意共享引用。 In-memory Demo transport; host is intentionally shared with the fixture DecisionClient. */
export function createFixtureDemoApi(host: HostCatalog, client: DecisionClient): DemoApi {
  const fixture = client as SnapshotClient;
  const snapshot = () => fixture.snapshot();
  const references = () => {
    const state = snapshot();
    const fieldRefs = new Set<string>();
    const eventRefs = new Set<string>();
    for (const definition of state.definitions) {
      const dependencies = mockEngine.variableDependencies(definition, host, state.definitions);
      dependencies.fields.forEach(field => fieldRefs.add(field));
      dependencies.events.forEach(event => eventRefs.add(event));
    }
    for (const strategy of state.strategies) {
      const dependencies = mockEngine.strategyDependencies(strategy, host, state.definitions);
      dependencies.fields.forEach(field => fieldRefs.add(field));
      if (strategy.event) eventRefs.add(strategy.event);
    }
    return { fieldRefs, eventRefs };
  };
  const validate = (candidate: HostCatalog) => {
    const state = snapshot();
    const issues = [
      ...mockEngine.validateHost(candidate),
      ...state.definitions.flatMap(definition => mockEngine.validateVariable(definition, candidate, state.definitions)),
      ...mockEngine.validateDecisionSet({ version: 1, strategies: state.strategies }, candidate, state.definitions),
    ];
    if (issues.length) throw invalid(issues);
  };
  const commitHost = (candidate: HostCatalog) => {
    // 原地修改原对象，client 与 provider 已持有该引用。 Mutate the original object because client and provider already hold this reference.
    for (const key of Object.keys(host) as Array<keyof HostCatalog>) if (!(key in candidate)) Reflect.deleteProperty(host, key);
    Object.assign(host, candidate);
  };
  const fieldDraft = (definition: DemoFieldDefinition): DemoFieldDefinition => {
    assertCode(definition.code);
    if (!definition.label.trim()) throw new Error('字段名称必填 / Field label is required');
    if (definition.dataType === 'enum') {
      const options = [...new Set((definition.options ?? []).map(option => option.trim()).filter(Boolean))];
      if (!options.length) throw new Error('枚举字段至少需要一个选项 / Enum options are required');
      return { ...copy(definition), options };
    }
    const rest = copy(definition);
    delete rest.options;
    return rest;
  };
  const eventDraft = (definition: DemoEventDefinition): DemoEventDefinition => {
    assertCode(definition.code);
    if (!definition.label.trim()) throw new Error('事件名称必填 / Event label is required');
    const fields = [...new Set(definition.fields)];
    const missing = fields.filter(field => !host.fields[field]);
    if (missing.length) throw new Error(`字段不存在 / Unknown fields: ${missing.join(', ')}`);
    return { ...copy(definition), fields };
  };

  return {
    fields: {
      list: async signal => { throwAborted(signal); return catalog(host.fields); },
      get: async (code, signal) => { throwAborted(signal); const field = host.fields[code]; if (!field) throw new Error(`字段不存在 / Field not found: ${code}`); return copy({ ...field, code }); },
      create: async (definition, signal) => {
        throwAborted(signal);
        const next = fieldDraft(definition);
        assertUnique(host.fields, next.code);
        const candidate = copy(host); candidate.fields[next.code] = { label: next.label, dataType: next.dataType, ...(next.options ? { options: next.options } : {}) };
        validate(candidate); commitHost(candidate); return copy(next);
      },
      update: async (code, definition, signal) => {
        throwAborted(signal);
        const current = host.fields[code]; if (!current) throw new Error(`字段不存在 / Field not found: ${code}`);
        const next = fieldDraft(definition);
        if (next.code !== code) throw new Error(`字段编码不可修改 / Field code is immutable: ${code}`);
        const candidate = copy(host); candidate.fields[code] = { label: next.label, dataType: next.dataType, ...(next.options ? { options: next.options } : {}) };
        validate(candidate); commitHost(candidate); return copy(next);
      },
      remove: async (code, signal) => {
        throwAborted(signal);
        if (!host.fields[code]) throw new Error(`字段不存在 / Field not found: ${code}`);
        if (references().fieldRefs.has(code) || Object.values(host.events).some(event => event.fields.includes(code))) throw new Error(`字段仍被引用 / Field is referenced: ${code}`);
        const candidate = copy(host); delete candidate.fields[code]; validate(candidate); commitHost(candidate);
      },
    },
    events: {
      list: async signal => { throwAborted(signal); return catalog(host.events); },
      get: async (code, signal) => { throwAborted(signal); const event = host.events[code]; if (!event) throw new Error(`事件不存在 / Event not found: ${code}`); return copy({ ...event, code }); },
      create: async (definition, signal) => {
        throwAborted(signal);
        const next = eventDraft(definition); assertUnique(host.events, next.code);
        const candidate = copy(host); candidate.events[next.code] = { label: next.label, fields: next.fields };
        validate(candidate); commitHost(candidate); return copy(next);
      },
      update: async (code, definition, signal) => {
        throwAborted(signal);
        if (!host.events[code]) throw new Error(`事件不存在 / Event not found: ${code}`);
        const next = eventDraft(definition);
        if (next.code !== code) throw new Error(`事件编码不可修改 / Event code is immutable: ${code}`);
        const candidate = copy(host); candidate.events[code] = { label: next.label, fields: next.fields };
        validate(candidate); commitHost(candidate); return copy(next);
      },
      remove: async (code, signal) => {
        throwAborted(signal);
        if (!host.events[code]) throw new Error(`事件不存在 / Event not found: ${code}`);
        if (references().eventRefs.has(code)) throw new Error(`事件仍被引用 / Event is referenced: ${code}`);
        const candidate = copy(host); delete candidate.events[code]; validate(candidate); commitHost(candidate);
      },
    },
    ingest: async (input: DemoIngestRequest, signal) => {
      throwAborted(signal);
      if ('snapshotVariables' in input) throw new Error('实时接入不支持变量快照 / Realtime ingest does not accept snapshotVariables');
      if (!host.events[input.eventCode]) throw new Error(`事件不存在 / Event not found: ${input.eventCode}`);
      return copy(await client.simulation.run({ eventCode: input.eventCode, eventRecord: copy(input.eventRecord), includeDraft: input.includeDraft ?? false, ...(input.decidedAt ? { decidedAt: input.decidedAt } : {}), pluginMode: 'asConfigured' }, signal));
    },
    hits: async (code, query, signal) => {
      throwAborted(signal);
      const rows: StrategyHit[] = [];
      for (const trace of snapshot().traces) {
        for (const strategy of trace.result.strategies) {
          if (strategy.code !== code || strategy.conclusion !== 'hit' && strategy.conclusion !== 'trialHit') continue;
          rows.push({ eventId: trace.eventId, eventCode: trace.eventCode, decidedAt: trace.result.decidedAt, decision: trace.result.decision, conclusion: strategy.conclusion, branch: strategy.branch, outputs: copy(strategy.outputs) });
        }
      }
      rows.sort((left, right) => Date.parse(right.decidedAt) - Date.parse(left.decidedAt));
      return Promise.resolve(page(rows, query));
    },
  };
}
