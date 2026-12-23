import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistTransport } from '@axclogo/uikit/condition';
import type { DecisionEngine, HostCatalog, TestResult, VariableDefinition } from '../core/protocol';
import { buildVariableAssistRequest, parseVariableAssistResponse } from '../core/assist';
let VariableEditor: typeof import('./VariableEditor').VariableEditor;
let VariableAssist: typeof import('../components/variable-assist').VariableAssist;
let AggregateForm: typeof import('../components/variable-forms').AggregateForm;

vi.mock('lottie-web', () => ({ default: { loadAnimation: vi.fn() }, loadAnimation: vi.fn() }));
const context = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('../provider', () => ({
  useDecision: () => context.value,
  useIssueMessages: () => ({ required: '必填项', pattern: '格式不符', fallbackReason: '必须说明降级原因' }),
}));
vi.mock('@axclogo/uikit/json-editor', () => ({
  JsonEditor: ({ content, readOnly }: { content: { value: unknown }; readOnly?: boolean }) => <textarea aria-label="JSON" readOnly={readOnly} value={JSON.stringify(content.value)} onChange={() => {}} />,
}));

const host: HostCatalog = {
  protocolVersion: 1, timezone: 'Asia/Shanghai',
  fields: { amount: { label: '金额', dataType: 'number' }, user: { label: '用户', dataType: 'string' } },
  events: { order: { label: '订单', fields: ['amount', 'user'] } },
  aggregations: { count: { label: '次数', targetTypes: null, unbounded: true, output: 'number' }, sum: { label: '求和', targetTypes: ['number'], unbounded: true, output: 'number' } },
  providers: { risk: { label: '风险分', config: [], outputType: { type: 'number' } } },
  expression: { functions: ['size'], methods: [] },
  channels: [{ id: 'fast', label: '秒级通道', lag: { count: 2, unit: 'second' } }],
  decisionLevels: [{ id: 'PASS', label: '通过' }], labelRule: { pattern: '^[a-z_]+$', maxLength: 32, maxCount: 5 },
};
const expression: VariableDefinition = {
  version: 1, code: 'double_amount', name: '双倍金额', description: '', kind: 'expression',
  spec: { event: 'order', expression: 'amount * 2.0', outputType: 'number', onError: { mode: 'fail' }, tests: [{ inputs: { amount: 2 }, expected: 4 }] },
};
const runVariableTests = vi.fn<(def: VariableDefinition) => TestResult[]>(() => [{ index: 0, pass: true, value: 4 }]);
const runScriptTests = vi.fn(async () => [{ index: 0, pass: true, value: 4 }]);
const log = vi.fn(async () => ({ items: [], total: 0, page: 1, pageSize: 50 }));
const engine = {
  PROTOCOL_VERSION: 1,
  PROTOCOL_CONSTANTS: { timeUnits: ['second', 'minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'], windowTypes: ['near', 'current', 'previous', 'unbounded'], trendAlgorithms: ['mom', 'yoy', 'half', 'slope', 'streak'], trendCategories: ['up', 'down', 'flat', 'insufficient'], seriesPoints: { min: 4, max: 366 }, outputTypes: ['string', 'number', 'boolean', 'date', 'datetime', 'array'], limits: { timeoutMs: [1, 1000] }, celReserved: [] },
  validateVariable: (def: VariableDefinition) => !def.name ? [{ code: 'required', path: ['name'], params: {} }] : [],
  variableDependencies: () => ({ events: ['order'], fields: ['amount'], variables: [] }),
  defaultMaxLag: () => ({ count: 1, unit: 'day' }),
  trendFromSeries: () => ({ value: 10, category: 'up', detail: { total: 10 } }),
  trendFromPeriods: () => ({ value: 10, category: 'up', detail: { total: 10 } }),
  runVariableTests,
  variableJsonSchema: () => ({ type: 'object' }),
} as unknown as DecisionEngine;

const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];
function render(ui: ReactNode) {
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container); act(() => root.render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>));
  mounted.push({ root, container }); return container;
}
function button(container: HTMLElement, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLElement>('button,[role="tab"]')].find(item => item.textContent?.includes(label));
  if (!found) throw new Error(`Missing button: ${label}`); return found as HTMLButtonElement;
}
function input(container: HTMLElement, value: string): HTMLInputElement {
  const found = [...container.querySelectorAll('input')].find(item => item.value === value);
  if (!found) throw new Error(`Missing input: ${value}`); return found as HTMLInputElement;
}
function change(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')!.set!;
  act(() => { setter.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
}
function hasText(container: HTMLElement, text: string) { return container.textContent?.includes(text) === true; }

beforeAll(async () => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLCanvasElement.prototype.getContext = vi.fn(() => new Proxy<Record<PropertyKey, unknown>>({}, { get: (target, key) => Reflect.get(target, key) ?? vi.fn(), set: (target, key, value) => Reflect.set(target, key, value) })) as unknown as HTMLCanvasElement['getContext'];
  ({ VariableEditor } = await import('./VariableEditor'));
  ({ VariableAssist } = await import('../components/variable-assist'));
  ({ AggregateForm } = await import('../components/variable-forms'));
});
beforeEach(() => {
  vi.clearAllMocks();
  context.value = { engine, host, definitions: [expression], client: { variables: { runScriptTests, log } } };
});
afterEach(() => { for (const item of mounted.splice(0)) act(() => item.root.unmount()); document.body.innerHTML = ''; });

describe('variable assist protocol', () => {
  it('builds the complete request and validates structure, priority and edit locks', () => {
    const request = buildVariableAssistRequest({ model: 'm', requirement: '计算金额', current: expression, host, definitions: [expression], engine });
    expect(request.model).toBe('m');
    expect(request.prompt).toContain('计算金额');
    expect(request.prompt).toContain('double_amount');
    expect(request.response_schema.required).toEqual(['explanation', 'kind', 'value']);
    expect(parseVariableAssistResponse({ explanation: '说明', kind: 'expression', value: expression, extra: true }, host, [], engine).issues.map(issue => issue.code)).toEqual(['unknownKey', 'fallbackReason']);
    const locked = parseVariableAssistResponse({ explanation: '说明', kind: 'aggregate', value: { ...expression, kind: 'aggregate' } }, host, [], engine, expression);
    expect(locked.issues.some(issue => issue.code === 'unknownKey')).toBe(true);
  });
});

describe('VariableEditor', () => {
  it('shows the target selector for numeric aggregations that require an object', () => {
    const spec = { events: ['order'], precondition: null, groupBy: ['user'], function: 'sum' as const, target: 'amount', window: { type: 'near' as const, count: 1, unit: 'day' as const }, maxLag: null };
    const container = render(<AggregateForm spec={spec} host={host} issues={[]} onChange={() => {}} prefillMaxLag={() => null} />);
    expect(hasText(container, '对象')).toBe(true);
    expect(hasText(container, '金额')).toBe(true);
  });
  it('gates expression saves on the current spec and keeps the pass when only the name changes', async () => {
    const onSave = vi.fn(async () => {});
    const container = render(<VariableEditor value={expression} mode="create" onSave={onSave} onChange={() => {}} />);
    const save = button(container, '保存');
    expect(save.disabled).toBe(true);
    await act(async () => { button(container, '运行测试').click(); });
    expect(save.disabled).toBe(false);
    change(input(container, '双倍金额'), '新名称');
    expect(save.disabled).toBe(false);
    change(input(container, 'amount * 2.0'), 'amount * 3.0');
    expect(save.disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('starts edit mode untested and locks code and kind', () => {
    const container = render(<VariableEditor value={expression} mode="edit" onSave={async () => {}} onChange={() => {}} />);
    expect(button(container, '保存').disabled).toBe(true);
    expect(input(container, 'double_amount').disabled).toBe(true);
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
  });

  it('keeps independent create drafts across all five kind tabs', () => {
    const aggregate: VariableDefinition = { version: 1, code: 'order_count', name: '订单次数', description: '', kind: 'aggregate', spec: { events: ['order'], precondition: null, groupBy: ['user'], function: 'count', window: { type: 'near', count: 30, unit: 'day' }, maxLag: { count: 3, unit: 'day' } } };
    const container = render(<VariableEditor value={aggregate} mode="create" onSave={async () => {}} onChange={() => {}} />);
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(5);
    act(() => button(container, '趋势（优先级 1）').click());
    expect(hasText(container, '趋势配置')).toBe(true);
    act(() => button(container, '运行试算').click());
    expect(hasText(container, 'category: up')).toBe(true);
    act(() => button(container, '累计（优先级 1）').click());
    expect(hasText(container, '累计配置')).toBe(true);
    expect(hasText(container, '订单次数')).toBe(true);
  });

  it('locks the entire spec for an originally unbounded aggregate', () => {
    const aggregate: VariableDefinition = { version: 1, code: 'order_count', name: '订单次数', description: '', kind: 'aggregate', spec: { events: ['order'], precondition: null, groupBy: ['user'], function: 'count', window: { type: 'unbounded' }, maxLag: null } };
    const container = render(<VariableEditor value={aggregate} mode="edit" onSave={async () => {}} onChange={() => {}} />);
    expect(hasText(container, '不限窗口建好后只能改名称和描述')).toBe(true);
    expect([...container.querySelectorAll('input')].filter(element => !(element as HTMLInputElement).disabled)).toHaveLength(2);
  });

  it('runs script tests through the host before enabling save', async () => {
    const script: VariableDefinition = { version: 1, code: 'double_script', name: '脚本翻倍', description: '', kind: 'script', spec: { inputs: [{ name: 'value', ref: 'amount' }], code: 'function run(input) { return input.value * 2; }', outputType: 'number', onError: { mode: 'fail' }, timeoutMs: 50, tests: [{ inputs: { value: 2 }, expected: 4 }] } };
    const container = render(<VariableEditor value={script} mode="create" onSave={async () => {}} onChange={() => {}} />);
    expect(button(container, '保存').disabled).toBe(true);
    await act(async () => { button(container, '运行测试').click(); });
    expect(runScriptTests).toHaveBeenCalledOnce();
    expect(button(container, '保存').disabled).toBe(false);
  });
});

describe('VariableAssist cancellation', () => {
  it('aborts replaced requests and ignores their late results', async () => {
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    const signals: AbortSignal[] = [];
    const transport: AssistTransport = { models: [{ id: 'm', label: '模型' }], generate: vi.fn((_request, signal) => {
      signals.push(signal);
      return new Promise(resolve => { if (signals.length === 1) resolveFirst = resolve; else resolveSecond = resolve; });
    }) };
    const container = render(<VariableAssist transport={transport} current={expression} host={host} definitions={[]} engine={engine} onApply={() => {}} />);
    change(container.querySelector('[aria-label="一句话需求"]') as HTMLTextAreaElement, '生成变量');
    act(() => button(container, '生成').click());
    act(() => button(container, '生成').click());
    expect(signals[0].aborted).toBe(true);
    await act(async () => { resolveFirst({ explanation: '迟到', kind: 'expression', fallbackReason: '原因', value: expression }); });
    expect(hasText(container, '迟到')).toBe(false);
    expect(hasText(container, '已被新请求替换')).toBe(true);
    await act(async () => { resolveSecond({ explanation: '最新结果', kind: 'expression', fallbackReason: '原因', value: expression }); });
    expect(hasText(container, '最新结果')).toBe(true);
    expect(button(container, '应用')).toBeTruthy();
  });

  it('abandons in-flight work when the edited definition changes', async () => {
    let resolve!: (value: unknown) => void;
    let signal!: AbortSignal;
    const transport: AssistTransport = { models: [{ id: 'm', label: '模型' }], generate: (_request, nextSignal) => { signal = nextSignal; return new Promise(done => { resolve = done; }); } };
    function Harness() {
      const [current, setCurrent] = useState(expression);
      return <><VariableAssist transport={transport} current={current} host={host} definitions={[]} engine={engine} onApply={() => {}} /><button onClick={() => setCurrent({ ...current, name: '已编辑' })}>编辑名称</button></>;
    }
    const container = render(<Harness />);
    change(container.querySelector('[aria-label="一句话需求"]') as HTMLTextAreaElement, '生成变量');
    act(() => button(container, '生成').click());
    act(() => button(container, '编辑名称').click());
    expect(signal.aborted).toBe(true);
    await act(async () => { resolve({ explanation: '迟到', kind: 'expression', fallbackReason: '原因', value: expression }); });
    expect(hasText(container, '编辑内容已变化，已放弃等待中的 AI 结果')).toBe(true);
    expect(hasText(container, '迟到')).toBe(false);
  });

  it('cancels in-flight work and drops its late response', async () => {
    let resolve!: (value: unknown) => void;
    let signal!: AbortSignal;
    const transport: AssistTransport = { models: [{ id: 'm', label: '模型' }], generate: (_request, nextSignal) => { signal = nextSignal; return new Promise(done => { resolve = done; }); } };
    const container = render(<VariableAssist transport={transport} current={expression} host={host} definitions={[]} engine={engine} onApply={() => {}} />);
    change(container.querySelector('[aria-label="一句话需求"]') as HTMLTextAreaElement, '生成变量');
    act(() => button(container, '生成').click());
    act(() => button(container, '取消等待').click());
    expect(signal.aborted).toBe(true);
    await act(async () => { resolve({ explanation: '迟到', kind: 'expression', fallbackReason: '原因', value: expression }); });
    expect(hasText(container, '已取消')).toBe(true);
    expect(hasText(container, '迟到')).toBe(false);
  });
});
