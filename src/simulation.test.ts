import { describe, expect, it, vi } from 'vitest';
import type { AggregateSpec, DecisionEngine, HostCatalog, TrendSpec, VariableDefinition } from './core/protocol';
import { createSourceSnapshots, snapshotVariableCodes } from './simulation';

// Semi UI 会提前初始化图标画布；jsdom 不提供画布实现，测试仅需满足初始化。
// Semi UI eagerly initializes its icon canvas; jsdom has no canvas, so satisfy initialization only.
vi.hoisted(() => { HTMLCanvasElement.prototype.getContext = (() => ({ fillRect() {} })) as unknown as typeof HTMLCanvasElement.prototype.getContext; });

const host: HostCatalog = {
  protocolVersion: 1, timezone: 'UTC',
  fields: { userId: { label: '用户', dataType: 'string' }, amount: { label: '金额', dataType: 'number' } },
  events: { pay: { label: '支付', fields: ['userId', 'amount'] }, other: { label: '其他', fields: ['amount'] } },
  aggregations: {}, providers: { profile: { label: '画像', config: [], outputType: { type: 'string' } } },
  expression: { functions: [], methods: [] }, channels: [], decisionLevels: [], labelRule: { pattern: '', maxLength: 10, maxCount: 2 },
};
const aggregate = { events: ['pay'], precondition: null, groupBy: ['userId'], function: 'sum', target: 'amount', window: { type: 'near', count: 1, unit: 'day' }, maxLag: null } as AggregateSpec;
const trend = { scope: aggregate, algorithm: 'slope', range: { count: 7, unit: 'day' }, interval: { count: 1, unit: 'day' }, thresholds: { up: 10, down: 10 }, minTotal: 1, maxLag: null } as TrendSpec;
const definition = (code: string, kind: VariableDefinition['kind'], spec: VariableDefinition['spec']) => ({ version: 1, code, name: code, description: '', kind, spec }) as VariableDefinition;
const definitions: VariableDefinition[] = [
  definition('agg', 'aggregate', aggregate), definition('trend', 'trend', trend),
  definition('expr', 'expression', { event: 'pay', expression: 'agg', outputType: 'number', onError: { mode: 'fail' }, tests: [] }),
  definition('script', 'script', { inputs: [], code: '', outputType: 'number', onError: { mode: 'fail' }, timeoutMs: 10, tests: [] }),
  definition('profile', 'lookup', { provider: 'profile', config: {}, key: 'userId', onMissing: { mode: 'fail' } }),
  definition('unrelated', 'aggregate', { ...aggregate, events: ['other'] }),
];
const engine = {
  definitionHash: vi.fn((def: VariableDefinition) => `hash:${def.code}`),
  variableDependencies: vi.fn((def: VariableDefinition) => ({ events: def.kind === 'lookup' ? ['pay'] : (def.spec as AggregateSpec).events ?? (def.spec as TrendSpec).scope?.events ?? [], fields: ['userId'], variables: def.code === 'agg' ? ['trend', 'expr', 'script', 'unrelated'] : [] })),
} as unknown as DecisionEngine;

describe('source snapshots', () => {
  it('recursively includes only aggregate/trend/lookup dependencies', () => {
    // 可达依赖可引用其他事件；仅排除与当前事件无关的根变量。
    // Reachable dependencies may use other events; only roots unrelated to the current event are excluded.
    expect(snapshotVariableCodes(definitions, engine, host, 'pay').sort()).toEqual(['agg', 'profile', 'trend', 'unrelated']);
  });

  it('initializes hashes, watermarks and source shapes', () => {
    const result = createSourceSnapshots(definitions, engine, host, ['agg', 'trend', 'profile'], '2026-12-22T10:00:00Z');
    expect(result.agg).toEqual({ definitionHash: 'hash:agg', watermark: '2026-12-22T10:00:00Z', status: 'ok', value: 0, includesCurrent: false });
    expect(result.trend).toEqual({ definitionHash: 'hash:trend', watermark: '2026-12-22T10:00:00Z', status: 'ok', series: Array.from({ length: 7 }, () => 0), includesCurrent: false });
    expect(result.profile).toEqual({ status: 'ok', value: '' });
  });

  it('uses period values for mom/yoy trend snapshots', () => {
    const mom = definition('mom', 'trend', { ...trend, algorithm: 'mom', period: { count: 1, unit: 'day' } } as TrendSpec);
    const result = createSourceSnapshots([mom], engine, host, ['mom'], '2026-12-22T10:00:00Z');
    expect(result.mom).toMatchObject({ current: 0, previous: 0 });
  });
});
