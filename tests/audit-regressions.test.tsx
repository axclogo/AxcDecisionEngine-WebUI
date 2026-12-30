import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { cleanup, click, findText, byRole } from './dom';
import { changeInput, deferred, inputByLabel, renderHost, settle } from './harness';
import { SimulationPage } from '../src/simulation';
import { TraceEventsPage } from '../src/trace';
import { StrategiesPage } from '../src/strategies';
import type { StrategyRow, TraceDetail } from '../src/core';
import { hostClient, unique } from './host';

afterEach(cleanup);

/** A decision the host stored, renamed so a test can tell copies apart. */
async function storedDecision(eventId: string): Promise<TraceDetail> {
  const detail = await hostClient().simulation.run({ eventCode: 'order', eventRecord: { user: unique('u'), amount: 1680, channel: 'app', region: 'sh' }, includeDraft: false, pluginMode: 'asConfigured' });
  return { ...detail, eventId, result: { ...detail.result, eventId } };
}

describe('stale results', () => {
  it('runs a simulation once per click and never shows the result of input that has changed', async () => {
    const client = hostClient();
    const [newer, older] = [await storedDecision('newer-event'), await storedDecision('older-event')];
    const first = deferred<TraceDetail>();
    const second = deferred<TraceDetail>();
    const run = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    client.simulation.run = run;
    renderHost(<SimulationPage eventCode="order" />, { client });
    await findText('运行模拟');
    const button = byRole('button', '运行模拟');
    click(button); click(button);
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    changeInput(inputByLabel('金额'), '1680');
    await settle();
    // The edit abandoned the first run; its request was cancelled. / 修改输入放弃了第一次运行并取消其请求。
    expect((run.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
    click(byRole('button', '运行模拟'));
    await settle();
    expect(run).toHaveBeenCalledTimes(2);
    await act(async () => { second.resolve(newer); await second.promise; });
    expect((await findText('newer-event')).textContent).toContain('newer-event');
    await act(async () => { first.resolve(older); await first.promise; });
    expect(document.body.textContent).toContain('newer-event');
    expect(document.body.textContent).not.toContain('older-event');
  });

  it('shows the trace the host navigated to last, regardless of completion order', async () => {
    const client = hostClient();
    const [newer, older] = [await storedDecision('second-event'), await storedDecision('first-event')];
    const first = deferred<TraceDetail>();
    const second = deferred<TraceDetail>();
    const detail = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    client.trace.detail = detail;
    function Navigation() {
      const [id, setId] = useState('first-event');
      return <><button onClick={() => setId('second-event')}>external navigation</button><TraceEventsPage presentation="inline" eventId={id} /></>;
    }
    renderHost(<Navigation />, { client });
    await findText(/正在加载回溯/);
    click(byRole('button', 'external navigation'));
    await findText(/正在加载回溯/);
    expect(detail.mock.calls.map(call => call[0])).toEqual(['first-event', 'second-event']);
    await act(async () => { second.resolve(newer); await second.promise; });
    await findText('second-event');
    await act(async () => { first.resolve(older); await first.promise; });
    expect(document.body.textContent).toContain('second-event');
    expect(document.body.textContent).not.toContain('first-event');
  });
});

describe('row actions', () => {
  it('runs one status, priority or delete action per strategy row at a time', async () => {
    const client = hostClient();
    const request = deferred<Awaited<ReturnType<typeof client.strategies.setStatus>>>();
    const setStatus = vi.fn(() => request.promise);
    client.strategies.setStatus = setStatus;
    const list = client.strategies.list;
    client.strategies.list = async (query, signal) => {
      const result = await list(query, signal);
      return { ...result, items: result.items.map((row): StrategyRow => row.code === 'high_value_order' ? { ...row, status: 'draft', transitions: ['trial', 'online'] } : row) };
    };
    renderHost(<StrategiesPage presentation="inline" />, { client });
    await findText('高价值订单');
    const row = [...document.querySelectorAll<HTMLElement>('tr')].find(item => item.textContent?.includes('high_value_order'))!;
    const action = (name: string) => [...row.querySelectorAll<HTMLButtonElement>('button')].find(button => (button.textContent?.trim() || button.getAttribute('aria-label')) === name)!;
    click(action('试运行')); click(action('试运行'));
    expect(setStatus).toHaveBeenCalledTimes(1);
    expect(setStatus).toHaveBeenCalledWith('high_value_order', 'trial');
    expect(action('试运行').disabled).toBe(true);
    expect(action('上线').disabled).toBe(true);
    expect(action('删除').disabled).toBe(true);
    await act(async () => { request.resolve({} as never); await request.promise; });
  });
});
