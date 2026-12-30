import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, Component, useState, type ReactNode } from 'react';
import { byRole, cleanup, click, findText } from './dom';
import { renderHost, settle, waitFor } from './harness';
import { NavProvider, useRefreshCatalog } from '../src/provider';
import { SimulationPage } from '../src/simulation';
import { StrategiesPage, StrategyEditor } from '../src/strategies';
import { createStrategy } from '../src/core/strategy';
import { TraceEventsPage } from '../src/trace';
import { VariablesPage } from '../src/variables/VariablesPage';
import { requireClient, type DecisionClientParts } from '../src/core/client';
import { seedDefinitions, seedHost } from './engine';
import { hostClient, unique } from './host';

// What a business host hits when it embeds one page with its own client and router.
// 业务宿主用自有 client 与路由嵌入单个页面时的行为。
class Boundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() { return this.state.error ? <p role="alert">{this.state.error.message}</p> : this.props.children; }
}
const traceOnly = (): DecisionClientParts => {
  const full = hostClient();
  return { catalog: full.catalog, variables: { definitions: full.variables.definitions }, trace: full.trace };
};
const storedEvent = async () => (await hostClient().simulation.run({ eventCode: 'order', eventRecord: { user: unique('u'), amount: 1680, channel: 'app', region: 'sh' }, includeDraft: false, pluginMode: 'asConfigured' })).eventId;
afterEach(cleanup);

describe('host integration', () => {
  it('embeds the trace page with only the catalog, definitions and trace methods', async () => {
    const eventId = await storedEvent();
    renderHost(<TraceEventsPage eventId={eventId} />, { client: traceOnly() });
    expect(await findText('决策概要', 3000)).toBeTruthy();
    expect(document.body.textContent).toContain(eventId);
  });
  it('names every method a page needs but the host client lacks', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderHost(<Boundary><VariablesPage /></Boundary>, { client: traceOnly() });
    const alert = await findText(/VariablesPage 需要宿主 client 实现/);
    expect(alert.textContent).toContain('variables.list、variables.get、variables.create、variables.update、variables.remove、variables.runScriptTests、variables.log');
    error.mockRestore();
  });
  it('requires the strategy definitions the simulation orders against', () => {
    const full = hostClient();
    expect(() => requireClient({ catalog: full.catalog, variables: full.variables, simulation: full.simulation }, 'SimulationPage')).toThrow('strategies.definitions');
    expect(requireClient({ catalog: full.catalog, variables: full.variables, simulation: full.simulation, strategies: { definitions: full.strategies.definitions } }, 'SimulationPage')).toBeTruthy();
  });
  it('opens rows in place even when the host router does not echo the code back', async () => {
    const variable = vi.fn();
    renderHost(<NavProvider value={{ variable, strategy() {} }}><VariablesPage /></NavProvider>);
    await findText('30天下单次数', 3000);
    const edit = [...document.querySelectorAll<HTMLElement>('tr')].find(row => row.textContent?.includes('order_count_30d'))!
      .querySelector<HTMLButtonElement>('button[aria-label="编辑"]')!;
    click(edit);
    expect(variable).toHaveBeenCalledWith('order_count_30d');
    expect(await findText('编辑变量')).toBeTruthy();
  });
  it('follows the host whenever it preselects another simulation event', async () => {
    // The page only reacts to changes of the prop itself, so a user's own event choice is not reset on re-render.
    // 仅在宿主改变该属性时跟随；用户自己选择的事件不会在重渲染时被重置。
    let setEvent!: (code: string) => void;
    function Host() {
      const [eventCode, set] = useState('order');
      setEvent = set;
      return <SimulationPage eventCode={eventCode} />;
    }
    renderHost(<Host />);
    await findText('运行模拟', 3000);
    const select = () => document.querySelector<HTMLElement>('.semi-select')!;
    expect(select().textContent).toContain('下单');
    act(() => setEvent('login'));
    expect(select().textContent).toContain('登录');
    act(() => setEvent('order'));
    expect(select().textContent).toContain('下单');
  });
  it('keeps the event-ID filter independent of the trace opened from the host', async () => {
    const eventId = await storedEvent();
    const client = hostClient();
    const events = vi.spyOn(client.trace, 'events');
    renderHost(<TraceEventsPage eventId={eventId} />, { client });
    await findText('决策概要', 3000);
    expect(events).toHaveBeenCalled();
    expect(events.mock.calls.every(([query]) => query.eventId === undefined)).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[aria-label="事件 ID 筛选"]')!.value).toBe('');
  });
  it('follows a new event filter from the host', async () => {
    const client = hostClient();
    const list = vi.spyOn(client.strategies, 'list');
    let setEvent!: (code: string) => void;
    function Host() {
      const [event, set] = useState('order');
      setEvent = set;
      return <StrategiesPage event={event} />;
    }
    renderHost(<Host />, { client });
    await findText('高价值订单', 3000);
    expect(list.mock.calls.at(-1)?.[0].event).toBe('order');
    act(() => setEvent('login'));
    await settle();
    expect(list.mock.calls.at(-1)?.[0]).toMatchObject({ event: 'login', page: 1 });
  });
  it('opens the strategy editor from a fresh read, not from the record the drawer cached', async () => {
    const client = hostClient();
    const code = unique('fresh');
    const created = await client.strategies.create({ ...createStrategy(seedHost()), code, name: '新读策略', event: 'login', condition: { combinator: 'and', not: false, rules: [{ field: 'channel', operator: '=', value: 'app' }] }, outputs: { labels: ['fresh'], decision: null, interrupt: false } });
    renderHost(<StrategiesPage event="login" />, { client });
    click(await findText('新读策略', 3000));
    await findText('策略 JSON');
    await act(async () => { await client.strategies.update(code, { ...created.strategy, name: '改过的策略' }); });
    const row = [...document.querySelectorAll<HTMLElement>('tr')].find(item => item.textContent?.includes(code))!;
    click(row.querySelector<HTMLButtonElement>('button[aria-label="编辑"]')!);
    expect(await findText('编辑策略：改过的策略', 3000)).toBeTruthy();
  });
  it('edits a variable whose code is "new" instead of creating one', async () => {
    const client = hostClient();
    await client.variables.create({ ...seedDefinitions()[0], code: 'new', name: '新客变量' });
    const update = vi.spyOn(client.variables, 'update');
    const create = vi.spyOn(client.variables, 'create');
    renderHost(<VariablesPage code="new" />, { client });
    await findText('编辑变量', 3000);
    await waitFor(() => [...document.querySelectorAll<HTMLInputElement>('.semi-modal input')].some(input => input.value === '新客变量'), 'the stored record');
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
  it('offers a way back to the list from an inline variable editor', async () => {
    const variable = vi.fn();
    renderHost(<NavProvider value={{ variable, strategy() {} }}><VariablesPage presentation="inline" code="order_count_30d" /></NavProvider>);
    click(await findText('返回变量列表', 3000));
    expect(await findText('30天下单次数', 3000)).toBeTruthy();
    expect(variable).toHaveBeenCalledWith();
  });
  it('flags a new strategy whose code is already taken before the host rejects it', async () => {
    const draft = { ...createStrategy(seedHost()), code: 'high_value_order', name: '重复' };
    renderHost(<StrategyEditor initialValue={draft} mode="create" onSave={async () => {}} />);
    expect(await findText(/策略编码重复：high_value_order/, 3000)).toBeTruthy();
    expect([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '保存')?.disabled).toBe(true);
  });
  it('keeps pages mounted on the last good data when a refresh fails', async () => {
    const client = hostClient();
    let refresh!: () => Promise<void>;
    function Page() { refresh = useRefreshCatalog(); return <p>页面草稿</p>; }
    renderHost(<Page />, { client });
    await findText('页面草稿', 3000);
    client.catalog.get = async () => { throw new Error('目录暂时不可用'); };
    client.variables.definitions = async () => { throw new Error('定义暂时不可用'); };
    await act(async () => { await refresh().catch(() => {}); });
    await settle(30);
    expect(document.body.textContent).toContain('宿主目录刷新失败，已保留上次结果：目录暂时不可用');
    expect(document.body.textContent).toContain('页面草稿');
  });
  it('starts the simulation record with values the engine accepts', async () => {
    const client = hostClient();
    const run = vi.spyOn(client.simulation, 'run');
    renderHost(<SimulationPage eventCode="order" />, { client });
    await findText('运行模拟', 3000);
    click(byRole('button', '运行模拟'));
    await waitFor(() => run.mock.calls.length > 0, 'the run');
    expect(run.mock.calls[0][0].eventRecord.createdAt).toBe('1970-01-01T00:00:00Z');
    await findText('模拟完成', 3000);
  });
});
