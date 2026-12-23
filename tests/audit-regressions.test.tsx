import './canvas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { cleanup, click, findText, render, byRole } from './dom';
import './setup';
import { DecisionProvider } from '../src/provider';
import { VariableEditor } from '../src/variables/VariableEditor';
import { SimulationPage } from '../src/simulation';
import { TraceEventsPage } from '../src/trace';
import { StrategiesPage } from '../src/strategies';
import type { StrategyRow, TraceDetail } from '../src/core/protocol';
import { createFixtureClient, seedDefinitions } from './fixture-client';
import { mockEngine } from './mock-engine';

afterEach(cleanup);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
function changeInput(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
}

describe('audit regressions', () => {
  it('saves a variable once for repeated activation and retains input after failure', async () => {
    const fixture = createFixtureClient();
    const request = deferred<void>();
    const onSave = vi.fn(() => request.promise);
    function Editor() {
      const [value, setValue] = useState(seedDefinitions()[0]);
      return <VariableEditor value={value} onChange={setValue} mode="edit" onSave={onSave} />;
    }
    render(<DecisionProvider client={fixture} engine={mockEngine}><Editor /></DecisionProvider>);
    await findText('保存');
    const save = byRole('button', '保存');
    click(save); click(save);
    expect(onSave).toHaveBeenCalledTimes(1);
    changeInput(input('名称'), '失败后仍保留');
    await act(async () => { request.reject(new Error('保存失败')); await request.promise.catch(() => {}); });
    expect((await findText('保存失败')).textContent).toContain('保存失败');
    expect(input('名称').value).toBe('失败后仍保留');
  });

  it('does not let an old simulation overwrite the result for changed input', async () => {
    const fixture = createFixtureClient();
    const first = deferred<TraceDetail>();
    const second = deferred<TraceDetail>();
    const run = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    fixture.simulation.run = run;
    render(<DecisionProvider client={fixture} engine={mockEngine}><SimulationPage eventCode="order" /></DecisionProvider>);
    await findText('运行模拟');
    const button = byRole('button', '运行模拟');
    click(button); click(button);
    expect(run).toHaveBeenCalledTimes(1);
    changeInput(input('金额'), '1680');
    click(button);
    expect(run).toHaveBeenCalledTimes(2);
    const base = fixture.snapshot().traces[0];
    const newer = { ...structuredClone(base), eventId: 'newer-event' };
    newer.result.eventId = 'newer-event';
    const older = { ...structuredClone(base), eventId: 'older-event' };
    older.result.eventId = 'older-event';
    await act(async () => { second.resolve(newer); await second.promise; });
    expect((await findText('newer-event')).textContent).toContain('newer-event');
    await act(async () => { first.resolve(older); await first.promise; });
    expect(document.body.textContent).toContain('newer-event');
    expect(document.body.textContent).not.toContain('older-event');
  });

  it('uses the latest trace request after external navigation, regardless of completion order', async () => {
    const fixture = createFixtureClient();
    const first = deferred<TraceDetail>();
    const second = deferred<TraceDetail>();
    const detail = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    fixture.trace.detail = detail;
    function Navigation() {
      const [id, setId] = useState('first-event');
      return <><button onClick={() => setId('second-event')}>external navigation</button><TraceEventsPage initialEventId={id} /></>;
    }
    render(<DecisionProvider client={fixture} engine={mockEngine}><Navigation /></DecisionProvider>);
    await findText(/正在加载回溯/);
    expect(detail).toHaveBeenCalledTimes(1);
    click(byRole('button', 'external navigation'));
    await findText(/正在加载回溯/);
    expect(detail).toHaveBeenCalledTimes(2);
    expect(detail.mock.calls.map(call => call[0])).toEqual(['first-event', 'second-event']);
    const base = fixture.snapshot().traces[0];
    const newer = { ...structuredClone(base), eventId: 'second-event' };
    newer.result.eventId = 'second-event';
    const older = { ...structuredClone(base), eventId: 'first-event' };
    older.result.eventId = 'first-event';
    await act(async () => { second.resolve(newer); await second.promise; });
    await findText('second-event');
    await act(async () => { first.resolve(older); await first.promise; });
    expect(document.body.textContent).toContain('second-event');
    expect(document.body.textContent).not.toContain('first-event');
  });

  it('serializes status, priority and delete actions for one strategy row', async () => {
    const fixture = createFixtureClient();
    const request = deferred<Awaited<ReturnType<typeof fixture.strategies.setStatus>>>();
    const setStatus = vi.fn(() => request.promise);
    fixture.strategies.setStatus = setStatus;
    const originalList = fixture.strategies.list;
    fixture.strategies.list = async (query, signal) => {
      const result = await originalList(query, signal);
      return { ...result, items: result.items.map((row): StrategyRow => row.code === 'high_value_order' ? { ...row, status: 'draft', transitions: ['trial', 'online'] } : row) };
    };
    render(<DecisionProvider client={fixture} engine={mockEngine}><StrategiesPage /></DecisionProvider>);
    await findText('高价值订单');
    const trial = byRole('button', '试运行');
    click(trial); click(trial);
    expect(setStatus).toHaveBeenCalledTimes(1);
    expect(setStatus).toHaveBeenCalledWith('high_value_order', 'trial');
    expect((trial as HTMLButtonElement).disabled).toBe(true);
    expect((byRole('button', '运行中') as HTMLButtonElement).disabled).toBe(true);
    expect((byRole('button', '删除') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { request.resolve({} as never); await request.promise; });
  });
});

