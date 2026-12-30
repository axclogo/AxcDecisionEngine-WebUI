import { EditorView } from '@codemirror/view';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { AssistTransport } from '@axclogo/uikit/condition';
import type { VariableDefinition } from '../../src/core';
import { VariableEditor } from '../../src/variables/VariableEditor';
import { seedDefinitions } from '../engine';
import { buttonByText, changeInput, deferred, inputByLabel, renderHost, settle, waitFor } from '../harness';

const expression: VariableDefinition = {
  version: 1, code: 'double_amount', name: '双倍金额', description: '', kind: 'expression',
  spec: { event: 'order', expression: 'amount * 2.0', outputType: 'number', onError: { mode: 'fail' }, tests: [{ inputs: { amount: 2 }, expected: 4 }] },
};
const aggregate = (window: Extract<VariableDefinition, { kind: 'aggregate' }>['spec']['window']): VariableDefinition => ({ version: 1, code: 'order_amount', name: '订单金额', description: '', kind: 'aggregate', spec: { events: ['order'], precondition: null, groupBy: ['user'], function: 'sum', target: 'amount', window, maxLag: null } });
const text = (value: string) => document.body.textContent?.includes(value) === true;
const inputWithValue = (value: string) => [...document.querySelectorAll('input')].find(item => item.value === value)!;
function Editor({ value, mode, onSave = async () => {} }: { value: VariableDefinition; mode: 'create' | 'edit'; onSave?: (value: VariableDefinition) => Promise<void> }) {
  return <VariableEditor initialValue={value} mode={mode} onSave={onSave} />;
}

describe('VariableEditor', () => {
  it('shows the statistic target for aggregations that need one', async () => {
    renderHost(<Editor value={aggregate({ type: 'near', count: 1, unit: 'day' })} mode="create" />);
    await waitFor(() => text('累计配置'), 'editor');
    expect(text('对象')).toBe(true);
    expect(text('金额')).toBe(true);
  });
  it('enables saving once the engine passes the tests of the current spec, and only for that spec', async () => {
    const onSave = vi.fn(async () => {});
    renderHost(<Editor value={expression} mode="create" onSave={onSave} />);
    await waitFor(() => text('表达式配置'), 'editor');
    const save = () => buttonByText('保存');
    expect(save().disabled).toBe(true);
    act(() => buttonByText('运行测试').click());
    await waitFor(() => text('#1 通过'), 'test results');
    expect(save().disabled).toBe(false);
    changeInput(inputWithValue('双倍金额'), '新名称');
    expect(save().disabled).toBe(false);
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('[aria-label="表达式"] .cm-editor')!)!;
    act(() => { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'amount * 3.0' } }); });
    expect(save().disabled).toBe(true);
    expect(text('#1 通过')).toBe(false);
    expect(onSave).not.toHaveBeenCalled();
  });
  it('saves once for repeated clicks and keeps the draft and the host’s message after a failure', async () => {
    const request = deferred<void>();
    const onSave = vi.fn(() => request.promise);
    renderHost(<Editor value={seedDefinitions()[0]} mode="edit" onSave={onSave} />);
    await waitFor(() => !buttonByText('保存').disabled, 'save enabled');
    act(() => { buttonByText('保存').click(); buttonByText('保存').click(); });
    await settle();
    expect(onSave).toHaveBeenCalledTimes(1);
    changeInput(inputWithValue('30天下单次数'), '失败后仍保留');
    await act(async () => { request.reject(new Error('保存失败')); await request.promise.catch(() => {}); });
    await waitFor(() => text('保存失败'), 'error');
    expect(inputWithValue('失败后仍保留')).toBeTruthy();
  });
  it('starts edit mode untested, with code and kind locked', async () => {
    renderHost(<Editor value={expression} mode="edit" />);
    await waitFor(() => text('表达式配置'), 'editor');
    expect(buttonByText('保存').disabled).toBe(true);
    expect(inputWithValue('double_amount').disabled).toBe(true);
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
  });
  it('keeps one draft per kind and runs trend trials on the engine', async () => {
    renderHost(<Editor value={aggregate({ type: 'near', count: 30, unit: 'day' })} mode="create" />);
    await waitFor(() => text('累计配置'), 'editor');
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(5);
    act(() => (document.querySelector<HTMLElement>('[role="tab"][id$="trend"]') ?? [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(tab => tab.textContent === '趋势')!).click());
    await waitFor(() => text('趋势配置'), 'trend form');
    act(() => buttonByText('运行试算').click());
    expect(text('category: up')).toBe(true);
    act(() => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(tab => tab.textContent === '累计')!.click());
    expect(text('累计配置')).toBe(true);
    expect(inputWithValue('订单金额')).toBeTruthy();
  });
  it('locks the whole spec of a stored unbounded aggregate', async () => {
    renderHost(<Editor value={aggregate({ type: 'unbounded' })} mode="edit" />);
    await waitFor(() => text('不限窗口建好后只能改名称和描述'), 'notice');
    const spec = document.querySelector('section[aria-label="变量配置"]')!;
    expect([...spec.querySelectorAll('input')].filter(element => !element.disabled)).toEqual([]);
    expect(inputWithValue('订单金额').disabled).toBe(false);
  });
  it('runs script tests on the host', async () => {
    const script: VariableDefinition = { version: 1, code: 'double_script', name: '脚本翻倍', description: '', kind: 'script', spec: { inputs: [{ name: 'value', ref: 'amount' }], code: 'function run(input) { return input.value * 2; }', outputType: 'number', onError: { mode: 'fail' }, timeoutMs: 50, tests: [{ inputs: { value: 2 }, expected: 4 }] } };
    renderHost(<Editor value={script} mode="create" />);
    await waitFor(() => text('脚本配置'), 'editor');
    expect(buttonByText('保存').disabled).toBe(true);
    act(() => buttonByText('运行测试').click());
    // The host runs the script in its QuickJS runtime. / 宿主在 QuickJS 运行时中执行脚本。
    await waitFor(() => text('#1 通过'), 'script test results', 5000);
    expect(buttonByText('保存').disabled).toBe(false);
  });
});

describe('VariableAssist', () => {
  const answer = (explanation: string) => ({ explanation, kind: 'expression', fallbackReason: '需要计算', value: expression });
  const pendingTransport = () => {
    const calls: Array<{ signal: AbortSignal; resolve: (value: unknown) => void }> = [];
    const transport: AssistTransport = { models: [{ id: 'm', label: '模型' }], generate: (_request, signal) => new Promise(resolve => { calls.push({ signal, resolve }); }) };
    return { transport, calls };
  };
  const ask = () => { changeInput(inputByLabel('一句话需求'), '生成变量'); act(() => buttonByText('生成').click()); };

  it('sends one request at a time and offers a valid answer', async () => {
    const { transport, calls } = pendingTransport();
    renderHost(<Editor value={expression} mode="create" />, { assistTransport: transport });
    await waitFor(() => text('AI 辅助'), 'assist');
    ask();
    await waitFor(() => calls.length === 1, 'request');
    expect(buttonByText('生成').disabled).toBe(true);
    await act(async () => { calls[0].resolve(answer('最新结果')); });
    await waitFor(() => text('最新结果'), 'answer');
    expect(buttonByText('应用').disabled).toBe(false);
  });
  it('abandons the request when the definition changes, and never shows its answer', async () => {
    const { transport, calls } = pendingTransport();
    renderHost(<Editor value={expression} mode="create" />, { assistTransport: transport });
    await waitFor(() => text('AI 辅助'), 'assist');
    ask();
    await waitFor(() => calls.length === 1, 'request');
    changeInput(inputWithValue('双倍金额'), '已编辑');
    await settle();
    expect(calls[0].signal.aborted).toBe(true);
    await act(async () => { calls[0].resolve(answer('迟到')); });
    expect(text('编辑内容已变化，已放弃 AI 结果')).toBe(true);
    expect(text('迟到')).toBe(false);
  });
  it('cancels the request and drops its late answer', async () => {
    const { transport, calls } = pendingTransport();
    renderHost(<Editor value={expression} mode="create" />, { assistTransport: transport });
    await waitFor(() => text('AI 辅助'), 'assist');
    ask();
    await waitFor(() => calls.length === 1, 'request');
    act(() => buttonByText('取消等待').click());
    await settle();
    expect(calls[0].signal.aborted).toBe(true);
    await act(async () => { calls[0].resolve(answer('迟到')); });
    expect(text('已取消')).toBe(true);
    expect(text('迟到')).toBe(false);
  });
});
