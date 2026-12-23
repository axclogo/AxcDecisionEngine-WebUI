import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Checkbox, Descriptions, Input, InputNumber, Radio, RadioGroup, Select, Tag, Typography } from '@douyinfe/semi-ui';
import { IconDelete, IconEdit, IconEyeOpened, IconPlus } from '@douyinfe/semi-icons';
import { DataCrudTable, type DataCrudTableProps, type TableAction, type TableColumn } from '@axclogo/uikit/table';
import { Dialog } from '@axclogo/uikit/feedback';
import { Drawer } from '@axclogo/uikit/drawer';
import { ConditionEditor, type ConditionCatalog, type ConditionField, type ConditionValue } from '@axclogo/uikit/condition';
import { PluginDecisionEditor, builtinDecisionPlugins, newPluginPlan, type PluginPlan } from '@axclogo/uikit/decision-plugins';
import * as evaluator from '@axclogo/eval/web';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/json-editor/styles.css';
import '@axclogo/uikit/decision-plugins/styles.css';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import { useDecision, usePluginServices, queryKeys } from './provider';
import { useDecisionNav } from './nav';
import type { HostCatalog, Issue, Strategy, StrategyRecord, StrategyRow, StrategyStatus } from './core/protocol';
import { changeMode, createStrategy, EMPTY_OUTPUTS, FREQUENCY_UNITS, sortStrategies } from './core/strategy';
import { DurationInput, ErrorMessage, FieldRow, IssueList, Notice, ReadonlyJson } from './components/common';
import { OutputsFields } from './components/strategy-outputs';
import { formatHostDateTime } from './components/event-field';

const STATUS_LABELS: Record<StrategyStatus, string> = { draft: '草稿', trial: '试运行', online: '运行中', offline: '已下线' };
const STATUS_COLORS: Record<StrategyStatus, 'grey' | 'blue' | 'green' | 'orange'> = { draft: 'grey', trial: 'blue', online: 'green', offline: 'orange' };

export function StrategiesPage({ code, event, presentation = 'inline' }: { code?: string; event?: string; presentation?: 'inline' | 'overlay' }) {
  const { client, host } = useDecision();
  const nav = useDecisionNav();
  const overlay = presentation === 'overlay';
  const [selected, setSelected] = useState<string | null>(code && code !== 'new' ? code : null);
  const [creating, setCreating] = useState(code === 'new');
  const [viewing, setViewing] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [filters, setFilters] = useState({ event: event ?? '', status: '' as StrategyStatus | '' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  useEffect(() => { setSelected(code && code !== 'new' ? code : null); setCreating(code === 'new'); }, [code]);
  const list = useQuery({ queryKey: ['axc-decision', 'strategies', page, pageSize, q, filters], queryFn: ({ signal }) => client.strategies.list({ page, pageSize, q: q || undefined, event: filters.event || undefined, status: filters.status || undefined }, signal) });
  const queryClient = useQueryClient();
  const invalidate = async () => { await list.refetch(); await queryClient.invalidateQueries({ queryKey: queryKeys.definitions }); };
  if (!overlay && (selected || creating)) return <>
    <Button onClick={() => { setSelected(null); setCreating(false); nav?.strategy(); }}>返回策略列表</Button>
    {creating ? <NewStrategy host={host} onSaved={async record => { setCreating(false); setSelected(record.strategy.code); await invalidate(); }} onCancel={() => setCreating(false)} /> : <StrategyLoader code={selected!} onSaved={invalidate} />}
  </>;
  const statusOptions = (Object.keys(STATUS_LABELS) as StrategyStatus[]).map(value => ({ value, label: STATUS_LABELS[value] }));
  return <section className="axc-page" aria-label="策略列表">
    {list.isError && <Notice type="danger"><span>{list.data ? '策略列表刷新失败，已保留上次结果：' : '策略列表加载失败：'}{list.error.message} <Button size="small" onClick={() => void list.refetch()}>重试策略列表</Button></span></Notice>}
    <StrategyTable rows={list.data?.items ?? []} loading={list.isLoading} empty={list.isError && !list.data ? '策略列表加载失败，请重试' : '暂无策略'} open={record => { setSelected(record.code); nav?.strategy(record.code); }} view={overlay ? record => setViewing(record.code) : undefined} update={async (_code, action) => { await action(); await invalidate(); }} crud={{
      toolbarStart: <Button size="small" theme="solid" type="primary" icon={<IconPlus aria-hidden />} onClick={() => setCreating(true)}>新建策略</Button>,
      onRefresh: async () => { await list.refetch(); },
      keyword: q,
      searchPlaceholder: '搜索名称或编码',
      onKeywordChange: value => { setQ(value); setPage(1); },
      filters: [
        { key: 'event', type: 'select', label: '事件', placeholder: '全部事件', options: Object.entries(host.events).map(([id, item]) => ({ value: id, label: item.label })) },
        { key: 'status', type: 'select', label: '状态', placeholder: '全部状态', options: statusOptions },
      ],
      filterValues: { ...(filters.event ? { event: filters.event } : {}), ...(filters.status ? { status: filters.status } : {}) },
      onFilterValuesChange: values => { setFilters({ event: (values.event as string | undefined) ?? '', status: (values.status as StrategyStatus | undefined) ?? '' }); setPage(1); },
      pagination: { total: list.data?.total ?? 0, currentPage: page, pageSize, showSizeChanger: true, pageSizeOpts: [10, 20, 50, 100], onPageChange: setPage, onPageSizeChange: (size: number) => { setPageSize(size); setPage(1); } },
    }} />
    {overlay && <>
      <Dialog open={creating} title="新建策略" width="large" footer={null} onClose={() => { setCreating(false); nav?.strategy(); }}>
        {creating && <NewStrategy host={host} onSaved={async record => { setCreating(false); setViewing(record.strategy.code); await invalidate(); }} onCancel={() => { setCreating(false); nav?.strategy(); }} />}
      </Dialog>
      <Dialog open={Boolean(selected)} title="编辑策略" width="large" footer={null} onClose={() => { setSelected(null); nav?.strategy(); }}>
        {selected && <StrategyLoader key={selected} code={selected} onSaved={async () => { setSelected(null); await invalidate(); }} onCancel={() => { setSelected(null); nav?.strategy(); }} />}
      </Dialog>
      <Drawer open={Boolean(viewing)} title="策略详情" subtitle={viewing ?? undefined} size="large" onClose={() => setViewing(null)}>
        {viewing && <StrategyDetails key={viewing} code={viewing} />}
      </Drawer>
    </>}
  </section>;
}

function StrategyDetails({ code }: { code: string }) {
  const { client, engine, host, definitions } = useDecision();
  const query = useQuery({ queryKey: ['axc-decision', 'strategy', code], queryFn: ({ signal }) => client.strategies.get(code, signal) });
  if (query.isError) return <><ErrorMessage error={query.error} /><Button onClick={() => void query.refetch()}>重试策略加载</Button></>;
  if (!query.data) return <p role="status">正在加载策略…</p>;
  const strategy = query.data.strategy;
  const dependencies = engine.strategyDependencies(strategy, host, definitions);
  return <section className="axc-editor">
    <Descriptions column={2} data={[
      { key: 'name', value: strategy.name },
      { key: 'code', value: strategy.code },
      { key: 'status', value: <Tag>{STATUS_LABELS[strategy.status]}</Tag> },
      { key: 'event', value: `${host.events[strategy.event]?.label ?? strategy.event}（${strategy.event}）` },
      { key: 'priority', value: strategy.priority },
      { key: 'updatedAt', value: formatHostDateTime(query.data.updatedAt, host.timezone) },
    ]} />
    <Typography.Title heading={5}>依赖</Typography.Title>
    <p>字段：{dependencies.fields.join('、') || '无'}</p>
    <p>变量：{dependencies.variables.join('、') || '无'}</p>
    <Typography.Title heading={5}>策略 JSON</Typography.Title>
    <ReadonlyJson value={strategy} label="策略 JSON" />
  </section>;
}

function StrategyLoader({ code, onSaved, onCancel }: { code: string; onSaved: () => Promise<void>; onCancel?: () => void }) {
  const { client } = useDecision();
  const query = useQuery({ queryKey: ['axc-decision', 'strategy', code], queryFn: ({ signal }) => client.strategies.get(code, signal) });
  if (query.isError) return <><ErrorMessage error={query.error} /><Button onClick={() => void query.refetch()}>重试策略加载</Button></>;
  if (!query.data) return <p role="status">正在加载策略…</p>;
  return <EditableStrategy code={code} initial={query.data.strategy} onSaved={onSaved} onCancel={onCancel} />;
}

function EditableStrategy({ code, initial, onSaved, onCancel }: { code: string; initial: Strategy; onSaved: () => Promise<void>; onCancel?: () => void }) {
  const { client } = useDecision();
  const [value, setValue] = useState(initial);
  return <StrategyEditor value={value} onChange={setValue} mode="edit" onSave={async strategy => { await client.strategies.update(code, strategy); await onSaved(); }} onCancel={onCancel} />;
}

function NewStrategy({ host, onSaved, onCancel }: { host: HostCatalog; onSaved: (record: StrategyRecord) => Promise<void>; onCancel: () => void }) {
  const { client } = useDecision();
  const [value, setValue] = useState(() => createStrategy(host));
  return <StrategyEditor value={value} onChange={setValue} mode="create" onSave={async strategy => onSaved(await client.strategies.create(strategy))} onCancel={onCancel} />;
}

type StrategyCrudProps = Pick<DataCrudTableProps<StrategyRow>, 'toolbarStart' | 'onRefresh' | 'keyword' | 'searchPlaceholder' | 'onKeywordChange' | 'filters' | 'filterValues' | 'onFilterValuesChange' | 'pagination'>;
function StrategyTable({ rows, loading, empty, open, view, update, crud }: { rows: StrategyRow[]; loading: boolean; empty: string; open(row: StrategyRow): void; view?(row: StrategyRow): void; update(code: string, action: () => Promise<unknown>): Promise<void>; crud: StrategyCrudProps }) {
  const { client, host } = useDecision();
  const show = view ?? open;
  const [error, setError] = useState<unknown>();
  const [pending, setPending] = useState<Record<string, boolean>>({});
  // One stable lock set serializes actions per row even before the pending state re-renders.
  const [locks] = useState(() => new Set<string>());
  const perform = async (code: string, action: () => Promise<unknown>) => {
    if (locks.has(code)) return;
    locks.add(code);
    setPending(previous => ({ ...previous, [code]: true }));
    try { setError(undefined); await update(code, action); } catch (cause) { setError(cause); }
    finally {
      locks.delete(code);
      setPending(previous => ({ ...previous, [code]: false }));
    }
  };
  const [priority, setPriority] = useState<Record<string, number>>({});
  const sorted = sortStrategies(rows);
  const busy = (row: StrategyRow) => Boolean(pending[row.code]);
  const columns: TableColumn<StrategyRow>[] = [
    { key: 'name', title: '名称', dataIndex: 'name', width: 140, ellipsis: true, render: cell => <Button size="small" theme="borderless" type="primary" onClick={event => { event.stopPropagation(); show(cell.row); }}>{cell.row.name}</Button> },
    { key: 'code', title: '编码', dataIndex: 'code', width: 140, ellipsis: true },
    { key: 'event', title: '事件', dataIndex: 'event', width: 100, render: cell => host.events[cell.row.event]?.label ?? cell.row.event },
    { key: 'mode', title: '模式', dataIndex: 'mode', width: 80, render: cell => cell.row.mode === 'branches' ? <Tag size="small" color="blue">分支</Tag> : '普通' },
    { key: 'status', title: '状态', dataIndex: 'status', width: 90, render: cell => <Tag size="small" color={STATUS_COLORS[cell.row.status]}>{STATUS_LABELS[cell.row.status]}</Tag> },
    { key: 'priority', title: '优先级', dataIndex: 'priority', width: 110, render: cell => <span onClick={event => event.stopPropagation()}><InputNumber size="small" innerButtons style={{ width: 96 }} aria-label={`${cell.row.name}优先级`} value={priority[cell.row.code] ?? cell.row.priority} min={1} max={9999} disabled={pending[cell.row.code]} onChange={value => setPriority(previous => ({ ...previous, [cell.row.code]: Number(value) }))} onEnterPress={() => { const next = priority[cell.row.code]; if (next !== undefined) void perform(cell.row.code, () => client.strategies.setPriority(cell.row.code, next)); }} /></span> },
    { key: 'updatedBy', title: '更新人', dataIndex: 'updatedBy', width: 90, ellipsis: true },
    { key: 'updatedAt', title: '更新时间', dataIndex: 'updatedAt', width: 180, render: cell => formatHostDateTime(cell.row.updatedAt, host.timezone) },
  ];
  const transitions: TableAction<StrategyRow>[] = (Object.keys(STATUS_LABELS) as StrategyStatus[]).map(status => ({
    key: `status-${status}`, label: STATUS_LABELS[status], visible: row => row.transitions.includes(status), disabled: busy,
    onClick: row => perform(row.code, () => client.strategies.setStatus(row.code, status)),
  }));
  const actions: TableAction<StrategyRow>[] = [
    ...(view ? [{ key: 'view', label: '查看', icon: <IconEyeOpened aria-hidden />, iconOnly: true as const, onClick: (row: StrategyRow) => view(row) }] : []),
    { key: 'edit', label: '编辑', icon: <IconEdit aria-hidden />, iconOnly: true, onClick: row => open(row) },
    ...transitions,
    { key: 'delete', label: '删除', type: 'danger', icon: <IconDelete aria-hidden />, iconOnly: true, disabled: busy, visible: row => row.status !== 'trial' && row.status !== 'online', confirmTitle: '删除策略', confirm: row => `确定删除策略「${row.name}」（${row.code}）？`, onClick: row => perform(row.code, () => client.strategies.remove(row.code)) },
  ];
  return <DataCrudTable<StrategyRow> {...crud} columns={columns} rows={sorted} loading={loading} rowKey="code" actions={actions} onRowClick={row => show(row)} empty={empty}
    notice={error ? <div className="axc-decision-notice"><ErrorMessage error={error} /></div> : undefined} />;
}
export function StrategyEditor({ value, onChange, mode, onSave, onCancel }: { value: Strategy; onChange?: (value: Strategy) => void; mode: 'create' | 'edit'; onSave(value: Strategy): Promise<void>; onCancel?: () => void }) {
  const { client, host, definitions, engine } = useDecision();
  const [saving, setSaving] = useState(false);
  const savingPending = useRef(false);
  const [error, setError] = useState<unknown>();
  const [serverIssues, setServerIssues] = useState<Issue[]>([]);
  const [notice, setNotice] = useState<string>();
  const update = (next: Strategy) => { onChange?.(next); setServerIssues([]); setNotice(undefined); };
  const locked = mode === 'edit';
  const all = useQuery({
    queryKey: ['axc-decision', 'strategies', 'event-all', value.event],
    queryFn: async ({ signal }) => {
      const rows: StrategyRow[] = [];
      for (let page = 1; ; page++) {
        const result = await client.strategies.list({ page, pageSize: 100, event: value.event }, signal);
        rows.push(...result.items);
        if (rows.length >= result.total || !result.items.length) return rows;
      }
    },
  });
  const others = (all.data ?? []).filter(row => row.code !== value.code);
  const fullOthers = useQuery({ queryKey: ['axc-decision', 'strategy-snapshots', value.event, others.map(row => row.code).join(',')], queryFn: ({ signal }) => Promise.all(others.map(row => client.strategies.get(row.code, signal))), enabled: Boolean(all.data) });
  const otherStrategies = (fullOthers.data ?? []).map(record => record.strategy);
  const ordered = sortStrategies([...otherStrategies.filter(strategy => strategy.event === value.event), value]);
  const earlier = ordered.slice(0, ordered.findIndex(strategy => strategy.code === value.code)).map(strategy => strategy.code);
  const earlierKey = earlier.join(',');
  const catalog = useMemo(() => adapterCatalog(engine.buildCatalog(host, definitions, value.event, earlierKey ? earlierKey.split(',') : []) as AxcCatalog), [engine, host, definitions, value.event, earlierKey]);
  const issues = useMemo(() => engine.validateDecisionSet({ version: 1, strategies: [value, ...otherStrategies] }, host, definitions).filter(issue => issue.path[0] === 'strategies' && issue.path[1] === 0).map(issue => ({ ...issue, path: issue.path.slice(2) })), [engine, host, definitions, value, otherStrategies]);
  const combined = [...issues, ...serverIssues];
  const plugins = useMemo(() => builtinDecisionPlugins(), []);
  const pluginServices = usePluginServices();
  const resources = useMemo(() => builtinDecisionPlugins(pluginServices), [pluginServices]);
  const currentPlugins = resources.length ? resources : plugins;
  return <section className="axc-editor">
    {all.isError && <><ErrorMessage error={all.error} /><Button onClick={() => void all.refetch()}>重试策略列表</Button></>}
    {fullOthers.isError && <><ErrorMessage error={fullOthers.error} /><Button onClick={() => void fullOthers.refetch()}>重试其他策略快照</Button></>}
    <header className="axc-page-header"><div><Typography.Title heading={2}>{mode === 'create' ? '新建策略' : `编辑策略：${value.name || value.code}`}</Typography.Title>{locked && (value.status === 'online' || value.status === 'trial') && <Notice type="warning">该策略正在运行，保存后立即按新配置生效。</Notice>}</div></header>
    <div className="axc-editor-layout"><div>
      <FieldRow label="关联事件" required path={['event']} issues={combined}><Select value={value.event} disabled={locked} optionList={Object.entries(host.events).map(([id, item]) => ({ value: id, label: item.label }))} onChange={event => update({ ...value, event: String(event), condition: null, plugin: null, pluginCall: null, outputs: value.mode === 'normal' ? value.outputs : null, branches: value.mode === 'branches' ? [{ condition: emptyCondition(), outputs: value.branches?.[0]?.outputs ?? value.outputs ?? { ...EMPTY_OUTPUTS } }] : null, else: null })} /></FieldRow>
      <FieldRow label="名称" required path={['name']} issues={combined}><Input value={value.name} maxLength={100} onChange={name => update({ ...value, name })} /></FieldRow>
      <div className="axc-inline"><FieldRow label="编码" required path={['code']} issues={combined}><Input value={value.code} disabled={locked} onChange={code => update({ ...value, code })} /></FieldRow><FieldRow label="描述" path={['description']} issues={combined}><Input value={value.description} maxLength={200} onChange={description => update({ ...value, description })} /></FieldRow></div>
      <FieldRow label="模式" required path={['mode']} issues={combined}><RadioGroup value={value.mode} onChange={event => { const result = changeMode(value, event.target.value as Strategy['mode']); if (result.strategy !== value) update(result.strategy); setNotice(result.notice); }}><Radio value="normal" disabled={locked}>普通</Radio><Radio value="branches" disabled={locked || Boolean(value.plugin)}>分支</Radio></RadioGroup>{value.plugin && <span className="axc-hint">插件策略不支持分支模式</span>}</FieldRow>
      <FieldRow label="优先级" required path={['priority']} issues={combined}><InputNumber value={value.priority} min={1} max={9999} disabled={locked} onChange={priority => update({ ...value, priority: Number(priority) })} /></FieldRow>
      <FrequencyFields value={value} onChange={update} issues={combined} host={host} />
      {value.mode === 'normal' ? <NormalStrategyFields value={value} onChange={update} catalog={catalog} plugins={currentPlugins} issues={combined} host={host} /> : <BranchFields value={value} onChange={update} catalog={catalog} issues={combined} host={host} />}
      <Notice>{notice}</Notice><ErrorMessage error={error} />
      <div className="axc-actions"><Button type="primary" loading={saving} disabled={combined.length > 0 || all.isLoading || fullOthers.isLoading || all.isError || fullOthers.isError} onClick={async () => { if (savingPending.current) return; savingPending.current = true; setSaving(true); setError(undefined); try { await onSave(value); } catch (cause) { setError(cause); const issues = (cause as { issues?: Issue[] })?.issues; if (issues) setServerIssues(issues.map(issue => {
        const path = issue.path[0] === 'affected' ? issue.path.slice(2) : issue.path[0] === 'strategies' && issue.path[1] === 0 ? issue.path.slice(2) : issue.path;
        return { ...issue, path };
      })); } finally { savingPending.current = false; setSaving(false); } }}>保存{combined.length > 0 && `（还有 ${combined.length} 个问题）`}</Button>{onCancel && <Button onClick={onCancel}>取消</Button>}</div>
    </div><aside className="axc-sidebar"><IssueList issues={combined} /><Typography.Title heading={5}>执行位置</Typography.Title><p>同事件按优先级、编码排序；前面有 {earlier.length} 个策略。</p><details><summary>协议 JSON</summary><ReadonlyJson value={value} label="策略协议 JSON" /></details></aside></div>
  </section>;
}
type AxcCatalog = { fields: Array<{ name: string; label: string; dataType?: string; values?: Array<{ value: string; label: string }> }> };
function adapterCatalog(catalog: AxcCatalog): ConditionCatalog {
  const fields: ConditionField[] = catalog.fields.map(field => {
    const dataType = field.dataType as ConditionField['dataType'];
    if (dataType === 'string' || dataType === 'enum' || dataType === 'array') return { name: field.name, label: field.label, dataType, options: field.values };
    return { name: field.name, label: field.label, dataType: dataType ?? 'string' };
  });
  return { fields };
}
function FrequencyFields({ value, onChange, issues, host }: { value: Strategy; onChange(value: Strategy): void; issues: Issue[]; host: HostCatalog }) {
  const frequency = value.frequency;
  return <fieldset className="axc-fieldset"><legend>频控</legend><Checkbox checked={Boolean(frequency)} onChange={event => onChange({ ...value, frequency: event.target.checked ? { key: host.events[value.event].fields[0], window: { count: 1, unit: 'day' } } : null })}>启用频控</Checkbox>{frequency && <><div className="axc-inline"><span>同一</span><Select value={frequency.key} optionList={host.events[value.event].fields.map(field => ({ value: field, label: host.fields[field].label }))} onChange={key => onChange({ ...value, frequency: { ...frequency, key: String(key) } })} /><span>在</span><DurationInput value={frequency.window} countMax={frequency.window.unit === 'minute' ? 30 * 24 * 60 : frequency.window.unit === 'hour' ? 30 * 24 : 30} units={FREQUENCY_UNITS} onChange={window => onChange({ ...value, frequency: { ...frequency, window } })} /><span>内只执行一次</span></div><FieldRow label="频控" path={['frequency']} issues={issues}><span /></FieldRow><p className="axc-hint">最长 30 天</p></>}</fieldset>;
}
function NormalStrategyFields({ value, onChange, catalog, plugins, issues, host }: { value: Strategy; onChange(value: Strategy): void; catalog: ConditionCatalog; plugins: ReturnType<typeof builtinDecisionPlugins>; issues: Issue[]; host: HostCatalog }) {
  const method = value.plugin ? 'plugin' : 'condition';
  return <>
    <FieldRow label="判断方式" required><RadioGroup value={method} onChange={event => { const next = event.target.value; if (next === 'plugin') onChange({ ...value, condition: null, plugin: newPluginPlan(plugins[0]) as unknown as Record<string, unknown>, pluginCall: 'lazy' }); else onChange({ ...value, condition: null, plugin: null, pluginCall: null }); }}><Radio value="condition">条件</Radio><Radio value="plugin">插件</Radio></RadioGroup></FieldRow>
    {method === 'condition' ? <FieldRow label="条件" required path={['condition']} issues={issues}><ConditionEditor {...catalog} value={(value.condition ?? emptyCondition()) as ConditionValue} additionalIssues={issues.filter(issue => issue.path[0] === 'condition').map(issue => ({ ...issue, path: issue.path.slice(1) }))} onChange={condition => onChange({ ...value, condition })} /></FieldRow> : <>
      <FieldRow label="插件" required path={['plugin']} issues={issues}><PluginDecisionEditor value={value.plugin as unknown as PluginPlan} onChange={plugin => onChange({ ...value, plugin: plugin as unknown as Record<string, unknown> })} catalog={catalog} plugins={plugins} evaluator={evaluator} samples={[]} allowExecution={false} additionalIssues={issues.filter(issue => issue.path[0] === 'plugin').map(issue => ({ ...issue, path: issue.path.slice(1) }))} /></FieldRow>
      <FieldRow label="插件调用时机" path={['pluginCall']} issues={issues}><Select value={value.pluginCall ?? 'lazy'} optionList={[{ value: 'lazy', label: '执行到时再调（省调用费）' }, { value: 'eager', label: '决策开始就并发调（省时间）' }]} onChange={pluginCall => onChange({ ...value, pluginCall: pluginCall as Strategy['pluginCall'] })} /><p className="axc-hint">两种结果一样，只差费用和耗时；条件（前置或后置）引用了“命中策略”时，选了“开始就调”也按“执行到时再调”处理。</p></FieldRow>
    </>}
    <OutputsFields value={value.outputs ?? { ...EMPTY_OUTPUTS }} onChange={outputs => onChange({ ...value, outputs })} path={['outputs']} issues={issues} host={host} />
  </>;
}
function BranchFields({ value, onChange, catalog, issues, host }: { value: Strategy; onChange(value: Strategy): void; catalog: ConditionCatalog; issues: Issue[]; host: HostCatalog }) {
  const branches = value.branches ?? [];
  const setBranch = (index: number, branch: NonNullable<Strategy['branches']>[number]) => onChange({ ...value, branches: branches.map((existing, i) => i === index ? branch : existing) });
  return <><div className="axc-actions"><Button disabled={branches.length >= 10} onClick={() => onChange({ ...value, branches: [...branches, { condition: emptyCondition(), outputs: { ...EMPTY_OUTPUTS } }] })}>添加 Else if</Button><Checkbox checked={Boolean(value.else)} onChange={event => onChange({ ...value, else: event.target.checked ? { outputs: { ...EMPTY_OUTPUTS } } : null })}>Else</Checkbox></div>{branches.map((branch, index) => <fieldset className="axc-fieldset" key={index}><legend>{index === 0 ? 'If' : `Else if ${index}`}</legend><ConditionEditor {...catalog} value={branch.condition as ConditionValue} additionalIssues={issues.filter(issue => issue.path[0] === 'branches' && issue.path[1] === index && issue.path[2] === 'condition').map(issue => ({ ...issue, path: issue.path.slice(3) }))} onChange={condition => setBranch(index, { ...branch, condition })} /><OutputsFields value={branch.outputs} onChange={outputs => setBranch(index, { ...branch, outputs })} path={['branches', index, 'outputs']} issues={issues} host={host} /><Button size="small" disabled={branches.length <= 1} onClick={() => onChange({ ...value, branches: branches.filter((_, i) => i !== index) })}>删除分支</Button></fieldset>)}{value.else && <fieldset className="axc-fieldset"><legend>Else</legend><OutputsFields value={value.else.outputs} onChange={outputs => onChange({ ...value, else: { outputs } })} path={['else', 'outputs']} issues={issues} host={host} /></fieldset>}</>;
}
function emptyCondition(): ConditionValue { return { combinator: 'and', not: false, rules: [] }; }
