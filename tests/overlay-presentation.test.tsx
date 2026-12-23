import './canvas';
import { describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { buttonName, byRole, click, dateInput, findText, fireEvent, render } from './dom';
import './setup';
import { DecisionProvider } from '../src/provider';
import { StrategiesPage } from '../src/strategies';
import { TraceEventsPage } from '../src/trace';
import { VariablesPage } from '../src/variables/VariablesPage';
import type { TraceDetail } from '../src/core/protocol';
import { createFixtureClient } from './fixture-client';
import { mockEngine } from './mock-engine';
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

function changeInput(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
}

function drawer(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.axc-drawer');
  if (!element) throw new Error('Missing drawer');
  return element;
}

function dialog(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.semi-modal');
  if (!element) throw new Error('Missing dialog');
  return element;
}

async function waitForDrawerText(text: string) {
  const start = Date.now();
  while (Date.now() - start < 1000) {
    if (drawer().textContent?.includes(text)) return;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  throw new Error(`Drawer did not contain ${text}`);
}

describe('overlay presentation', () => {
  it('keeps the variable list visible while details and editors use drawers and dialogs', async () => {
    const fixture = createFixtureClient();
    render(<DecisionProvider client={fixture} engine={mockEngine}><VariablesPage presentation="overlay" /></DecisionProvider>);
    await findText('30天下单次数');
    const view = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => buttonName(button) === '查看')!;
    click(view);
    await waitForDrawerText('user');
    expect(drawer().textContent).toContain('查看变量');
    expect(drawer().textContent).toContain('order_count_30d');
    expect(document.body.textContent).toContain('30天下单次数');
    click(byRole('button', '新建变量'));
    await findText('累计配置');
    expect(dialog().textContent).toContain('保存');
    expect(dialog().textContent).toContain('取消');
  });

  it('keeps the strategy list visible while details and editors use drawers and dialogs', async () => {
    const fixture = createFixtureClient();
    render(<DecisionProvider client={fixture} engine={mockEngine}><StrategiesPage presentation="overlay" /></DecisionProvider>);
    await findText('高价值订单');

    const view = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => buttonName(button) === '查看')!;
    click(view);
    await findText('策略 JSON');
    expect(drawer().textContent).toContain('策略详情');
    expect(drawer().textContent).toContain('字段：amount、user');
    expect(drawer().textContent).toContain('变量：');
    expect(document.body.textContent).toContain('高价值订单');

    click(byRole('button', '新建策略'));
    await findText('新建策略');
    expect(dialog().textContent).toContain('保存');
    expect(dialog().textContent).toContain('取消');
    expect(document.body.textContent).toContain('高价值订单');
  });

  it('opens strategy row clicks in the detail drawer and edit actions in a dialog', async () => {
    const fixture = createFixtureClient();
    render(<DecisionProvider client={fixture} engine={mockEngine}><StrategiesPage presentation="overlay" /></DecisionProvider>);
    const name = await findText('高价值订单');
    click(name);
    await findText('策略 JSON');
    expect(drawer().textContent).toContain('运行中');
    expect(drawer().textContent).toContain('10');

    click(byRole('button', '编辑'));
    await findText('编辑策略：高价值订单');
    expect(dialog().textContent).toContain('保存');
    expect(dialog().textContent).toContain('取消');
    expect(document.body.textContent).toContain('高价值订单');
    click(byRole('button', '取消'));
    expect(document.body.textContent).not.toContain('编辑策略：高价值订单');
  });

  it('opens initial and selected trace details without replacing the overlay event list', async () => {
    const fixture = createFixtureClient();
    render(<DecisionProvider client={fixture} engine={mockEngine}><TraceEventsPage presentation="overlay" initialEventId="fixture-order-1" /></DecisionProvider>);
    await findText('决策概要');
    expect(drawer().textContent).toContain('fixture-order-1');
    expect(document.body.textContent).toContain('开始时间');
    expect(document.body.textContent).toContain('请设置时间范围后查询');
    expect(document.body.textContent).not.toContain('返回事件列表');
  });

  it('opens a queried trace in the overlay drawer when its event row is clicked', async () => {
    const fixture = createFixtureClient();
    render(<DecisionProvider client={fixture} engine={mockEngine}><TraceEventsPage presentation="overlay" /></DecisionProvider>);
    await findText('事件列表（0）');
    changeInput(dateInput('开始时间'), '2026-01-01 00:00:00');
    changeInput(dateInput('结束时间'), '2026-01-02 00:00:00');
    click(byRole('button', '查询'));
    const eventId = await findText('fixture-order-1');
    click(eventId);
    await findText('决策概要');
    expect(drawer().textContent).toContain('fixture-order-1');
    expect(document.body.textContent).toContain('事件列表（1）');
  });

  it('keeps overlay retry available after a trace loading error', async () => {
    const fixture = createFixtureClient();
    const originalDetail = fixture.trace.detail;
    const detail = vi.fn().mockRejectedValueOnce(new Error('回溯暂时失败')).mockImplementation((id: string, signal?: AbortSignal) => originalDetail(id, signal));
    fixture.trace.detail = detail;
    render(<DecisionProvider client={fixture} engine={mockEngine}><TraceEventsPage presentation="overlay" initialEventId="fixture-order-1" /></DecisionProvider>);
    await findText('重试');
    expect(document.body.textContent).toContain('回溯暂时失败');
    click(byRole('button', '重试'));
    await findText('决策概要');
    expect(detail).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain('开始时间');
  });

  it('ignores a late overlay trace response after external navigation changes the requested event', async () => {
    const fixture = createFixtureClient();
    const first = deferred<TraceDetail>();
    const second = deferred<TraceDetail>();
    const detail = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    fixture.trace.detail = detail;
    function StatefulNavigation() {
      const [id, setId] = useState('first-event');
      return <><button onClick={() => setId('second-event')}>external navigation</button><TraceEventsPage presentation="overlay" initialEventId={id} /></>;
    }
    render(<DecisionProvider client={fixture} engine={mockEngine}><StatefulNavigation /></DecisionProvider>);
    await findText('正在加载回溯…');
    click(byRole('button', 'external navigation'));
    await findText('正在加载回溯…');
    expect(detail.mock.calls.map(call => call[0])).toEqual(['first-event', 'second-event']);
    const base = fixture.snapshot().traces[0];
    const newer = { ...structuredClone(base), eventId: 'second-event' };
    newer.result.eventId = 'second-event';
    const older = { ...structuredClone(base), eventId: 'first-event' };
    older.result.eventId = 'first-event';
    await act(async () => { second.resolve(newer); await second.promise; });
    await findText('second-event');
    await act(async () => { first.resolve(older); await first.promise; });
    expect(drawer().textContent).toContain('second-event');
    expect(drawer().textContent).not.toContain('first-event');
  });

  it('aborts an overlay trace request when the drawer closes and ignores its late response', async () => {
    const fixture = createFixtureClient();
    const request = deferred<TraceDetail>();
    let signal!: AbortSignal;
    const detail = vi.fn((_id: string, nextSignal: AbortSignal) => { signal = nextSignal; return request.promise; });
    fixture.trace.detail = detail;
    render(<DecisionProvider client={fixture} engine={mockEngine}><TraceEventsPage presentation="overlay" initialEventId="first-event" /></DecisionProvider>);
    await findText('正在加载回溯…');
    fireEvent(window, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(signal.aborted).toBe(true);
    const late = { ...structuredClone(fixture.snapshot().traces[0]), eventId: 'late-event' };
    late.result.eventId = 'late-event';
    await act(async () => { request.resolve(late); await request.promise; });
    expect(document.body.textContent).not.toContain('late-event');
    expect(document.body.textContent).toContain('开始时间');
  });

  it('retains the default inline strategy editor navigation', async () => {
    const fixture = createFixtureClient();
    render(<DecisionProvider client={fixture} engine={mockEngine}><StrategiesPage /></DecisionProvider>);
    const name = await findText('高价值订单');
    click(name);
    await findText('编辑策略：高价值订单');
    expect(document.body.textContent).toContain('返回策略列表');
    expect(document.body.textContent).not.toContain('查看');
    expect(document.body.textContent).not.toContain('取消');
    expect(document.querySelector('.semi-modal')).toBeNull();
    expect(document.querySelector('.axc-drawer')).toBeNull();
  });

  it('retains the default inline trace detail navigation', async () => {
    const fixture = createFixtureClient();
    render(<DecisionProvider client={fixture} engine={mockEngine}><TraceEventsPage initialEventId="fixture-order-1" /></DecisionProvider>);
    await findText('决策概要');
    expect(document.body.textContent).toContain('返回事件列表');
    expect(document.body.textContent).not.toContain('开始时间');
    expect(document.querySelector('.axc-drawer')).toBeNull();
  });
});
