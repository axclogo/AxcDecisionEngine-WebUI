import './canvas';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { buttonName, byRole, click, findText, render } from './dom';
import './setup';
import { DecisionProvider, NavProvider } from '../src/provider';
import type { DecisionNav } from '../src/nav';
import type { DemoApi } from '../app/demo-api';
import { EventsPage, FieldsPage, RealtimePage, StrategyHitsPage } from '../app/demo-pages';
import { createFixtureClient } from './fixture-client';
import { createFixtureDemoApi } from './fixture-demo-api';
import { demoHost } from './host-seed';
import { mockEngine } from './mock-engine';

const noopNav: DecisionNav = { variable() {}, strategy() {}, simulation() {}, trace() {} };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function input(label: string) {
  return document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
}

function changeInput(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
}

async function findDialog(name: string) {
  const start = Date.now();
  while (Date.now() - start < 1000) {
    const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(element => element.textContent?.includes(name));
    if (dialog) return dialog;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  throw new Error(`No dialog containing ${name}`);
}

async function findDrawerAlert(name: string) {
  const start = Date.now();
  while (Date.now() - start < 1000) {
    const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(element => element.textContent?.includes(name));
    const alert = dialog?.querySelector('[role="alert"]')?.textContent;
    if (alert) return alert;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  throw new Error(`No alert in dialog containing ${name}`);
}

describe('Demo-only pages', () => {
  it('locally paginates the full field catalog', async () => {
    const host = demoHost();
    const client = createFixtureClient({ host });
    const api = createFixtureDemoApi(host, client);
    for (let index = 0; index < 20; index += 1) await api.fields.create({ code: `extra_${index}`, label: `额外字段 ${index}`, dataType: 'string' });
    const view = render(<DecisionProvider client={client} engine={mockEngine}><FieldsPage api={api} onCatalogChanged={() => {}} /></DecisionProvider>);
    expect(await findText('extra_0')).toBeTruthy();
    expect(document.body.textContent?.includes('extra_19')).toBe(false);
    click(document.querySelector<HTMLElement>('[role="button"][aria-label="Next"]')!);
    expect(await findText('extra_19')).toBeTruthy();
    expect(document.body.textContent?.includes('extra_0')).toBe(false);
    view.unmount();
  });

  it('creates and views fields and events through Dialog and Drawer', async () => {
    const host = demoHost();
    const client = createFixtureClient({ host });
    const api = createFixtureDemoApi(host, client);
    const fields = render(<DecisionProvider client={client} engine={mockEngine}><FieldsPage api={api} onCatalogChanged={() => {}} /></DecisionProvider>);
    await findText('amount');
    click(byRole('button', '新建字段'));
    expect(await findDialog('新建字段')).toBeTruthy();
    changeInput(input('字段编码'), 'dialog_field');
    changeInput(input('字段名称'), '弹窗字段');
    click(byRole('button', '保存字段'));
    await findText('dialog_field');
    const fieldRow = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find(row => row.textContent?.includes('dialog_field'))!;
    click([...fieldRow.querySelectorAll<HTMLElement>('button')].find(button => buttonName(button) === '查看')!);
    expect((await findDialog('查看字段')).textContent).toContain('dialog_field');
    expect((await findDialog('查看字段')).textContent).toContain('弹窗字段');
    fields.unmount();

    const events = render(<DecisionProvider client={client} engine={mockEngine}><EventsPage api={api} onCatalogChanged={() => {}} /></DecisionProvider>);
    await findText('order');
    click(byRole('button', '新建事件'));
    expect(await findDialog('新建事件')).toBeTruthy();
    changeInput(input('事件编码'), 'dialog_event');
    changeInput(input('事件名称'), '弹窗事件');
    click(document.querySelector<HTMLInputElement>('input[aria-label="弹窗字段（dialog_field）"]')!);
    click(byRole('button', '保存事件'));
    await findText('dialog_event');
    const eventRow = [...document.querySelectorAll<HTMLElement>('[role="row"]')].find(row => row.textContent?.includes('dialog_event'))!;
    click([...eventRow.querySelectorAll<HTMLElement>('button')].find(button => buttonName(button) === '查看')!);
    expect((await findDialog('查看事件')).textContent).toContain('弹窗字段（dialog_field）');
    events.unmount();
  });

  it('loads strategy-hit traces in a Drawer without navigation, with cancellation and retry', async () => {
    const host = demoHost();
    const client = createFixtureClient({ host });
    const api = createFixtureDemoApi(host, client);
    const request = deferred<Awaited<ReturnType<typeof client.trace.detail>>>();
    const signals: AbortSignal[] = [];
    const detail = vi.fn((_id: string, signal?: AbortSignal) => { signals.push(signal!); return request.promise; });
    const delayed = { ...client, trace: { ...client.trace, detail } };
    const delayedApi = { ...api, hits: async () => ({ items: [{ eventId: 'hit-event', eventCode: 'order', decidedAt: '2026-01-01T00:00:00Z', decision: 'REVIEW', conclusion: 'hit' as const, branch: null, outputs: { labels: ['HIGH_VALUE'], decision: 'REVIEW', interrupt: true } }], total: 1, page: 1, pageSize: 20 }) };
    const navigation = { ...noopNav, trace: vi.fn() };
    const view = render(<DecisionProvider client={delayed} engine={mockEngine}><NavProvider value={navigation}><StrategyHitsPage api={delayedApi} initialCode="high_value_order" /></NavProvider></DecisionProvider>);
    await findText('hit-event');
    click(byRole('button', 'hit-event'));
    await findText('正在加载回溯…');
    expect(navigation.trace).not.toHaveBeenCalled();
    click(byRole('button', '取消等待'));
    expect(signals[0].aborted).toBe(true);

    detail.mockRejectedValueOnce(new Error('回溯失败'));
    click(byRole('button', 'hit-event'));
    expect(await findDrawerAlert('查看回溯：hit-event')).toContain('回溯加载失败：回溯失败');
    await findText('重试');
    detail.mockImplementation(async () => delayed.snapshot().traces[0]);
    click(byRole('button', '重试'));
    await findText('决策概要');
    expect((await findDialog('查看回溯：hit-event')).textContent).toContain('HIGH_VALUE');
    expect(navigation.trace).not.toHaveBeenCalled();
    view.unmount();
  });

  it('loads every strategy page with the SDK maximum page size', async () => {
    const host = demoHost();
    const fixture = createFixtureClient({ host });
    const rows = Array.from({ length: 101 }, (_, index) => ({ code: `strategy_${index}`, name: `策略 ${index}`, event: 'order', mode: 'normal' as const, status: 'online' as const, priority: index + 1, transitions: ['online' as const], updatedBy: 'fixture', updatedAt: '2026-01-01T00:00:00Z' }));
    const list = vi.fn(async (query: { page: number; pageSize: number }) => ({ items: rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize), total: rows.length, page: query.page, pageSize: query.pageSize }));
    const client = { ...fixture, strategies: { ...fixture.strategies, list } };
    const api = createFixtureDemoApi(host, client);
    const view = render(<DecisionProvider client={client} engine={mockEngine}><StrategyHitsPage api={api} /></DecisionProvider>);
    await findText('请选择策略后查询命中日志');
    expect(list.mock.calls.map(call => call[0])).toEqual([{ page: 1, pageSize: 100 }, { page: 2, pageSize: 100 }]);
    view.unmount();
  });

  it('fills timezone-aware samples, ingests once, and opens the returned trace', async () => {
    const host = demoHost();
    const client = createFixtureClient({ host });
    const api = createFixtureDemoApi(host, client);
    const trace = vi.fn();
    const navigation: DecisionNav = { ...noopNav, trace };
    const view = render(<DecisionProvider client={client} engine={mockEngine}><NavProvider value={navigation}><RealtimePage api={api} /></NavProvider></DecisionProvider>);
    await findText('发送事件');
    click(document.querySelector<HTMLInputElement>('input[aria-label="金额"]')!);
    click([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '填充样例')!);
    expect(document.querySelector<HTMLInputElement>('input[aria-label="金额"]')!.value).toBe('1680');
    const ingest = vi.spyOn(api, 'ingest');
    const submit = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '提交事件')!;
    click(submit); click(submit);
    expect(await findText('实时接入结果')).toBeTruthy();
    expect(ingest.mock.calls[0][0].eventRecord.createdAt).toMatch(/(?:Z|[+-]\d{2}:\d{2})$/);
    expect(document.body.textContent).toContain('HIGH_VALUE');
    click([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '打开完整回溯')!);
    expect(trace).toHaveBeenCalledWith(expect.stringMatching(/^sim-/));
    view.unmount();
  });

  it('cancels an in-flight ingest and aborts pending work on unmount', async () => {
    const host = demoHost();
    const client = createFixtureClient({ host });
    const api = createFixtureDemoApi(host, client);
    const signals: AbortSignal[] = [];
    const ingest = vi.fn((_input: unknown, signal?: AbortSignal) => {
      signals.push(signal!);
      return new Promise<never>((_resolve, reject) => signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    });
    const delayed: DemoApi = { ...api, ingest };
    const view = render(<DecisionProvider client={client} engine={mockEngine}><RealtimePage api={delayed} /></DecisionProvider>);
    await findText('发送事件');
    const submit = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '提交事件')!;
    click(submit); click(submit);
    expect(ingest).toHaveBeenCalledTimes(1);
    click([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '取消等待')!);
    expect(signals[0].aborted).toBe(true);
    click(submit);
    expect(ingest).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(signals[1].aborted).toBe(true);
  });
});
