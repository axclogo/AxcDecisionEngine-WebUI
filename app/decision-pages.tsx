import { useEffect, useId, useState, type ComponentProps } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Card, Checkbox, Descriptions, Empty, Select, Tag } from '@douyinfe/semi-ui';
import { IconSend } from '@douyinfe/semi-icons';
import { BaseTable, DataCrudTable, type TableColumn } from '@axclogo/uikit/table';
import { Drawer } from '@axclogo/uikit/drawer';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import { branchText, CONCLUSION_LABELS, decisionLevelLabel, decisionText, formatHostDateTime, type DecisionClient, type HostCatalog, type JsonObject, type StrategyRecord, type StrategyRow } from '@axclogo/decision-workbench';
import { useDecision } from '@axclogo/decision-workbench/provider';
import { EventRecordForm } from '@axclogo/decision-workbench/simulation';
import { TraceViewer } from '@axclogo/decision-workbench/trace';
import type { DemoApi, StrategyHit } from './demo-api';
import { DemoError, DemoField, errorText, pagination, useDemoRun } from './demo-ui';

type TagColor = NonNullable<ComponentProps<typeof Tag>['color']>;
const CONCLUSION_COLORS: Record<StrategyRecord['conclusion'], TagColor> = { hit: 'green', trialHit: 'blue', miss: 'grey', error: 'red', skipped: 'orange' };
const conclusionTag = (conclusion: StrategyRecord['conclusion']) => <Tag size="small" color={CONCLUSION_COLORS[conclusion]}>{CONCLUSION_LABELS[conclusion]}</Tag>;

/** Demo data for one event: values that make the seeded strategies hit (an order of 1680 by u-demo). */
function demoRecord(host: HostCatalog, eventCode: string): JsonObject {
  return Object.fromEntries((host.events[eventCode]?.fields ?? []).map(code => {
    const field = host.fields[code];
    switch (field?.dataType) {
      case 'number': return [code, code === 'amount' ? 1680 : 128];
      case 'boolean': return [code, true];
      case 'enum': return [code, field.options?.[0] ?? ''];
      case 'date': return [code, new Date().toISOString().slice(0, 10)];
      case 'datetime': return [code, new Date().toISOString()];
      case 'array': return [code, ['sample']];
      default: return [code, code === 'user' ? 'u-demo' : `${code}-sample`];
    }
  }));
}

/** Every strategy row, read page by page. */
async function allStrategies(client: Pick<DecisionClient, 'strategies'>, signal: AbortSignal): Promise<StrategyRow[]> {
  const rows: StrategyRow[] = [];
  for (let page = 1; ; page += 1) {
    const result = await client.strategies.list({ page, pageSize: 100 }, signal);
    rows.push(...result.items);
    if (result.items.length < 100 || rows.length >= result.total) return rows;
  }
}

/** The events one strategy hit, each opening its full trace. */
export function StrategyHitsPage({ api, client }: { api: DemoApi; client: Pick<DecisionClient, 'strategies' | 'trace'> }) {
  const labelId = useId();
  const { host } = useDecision().session;
  const [code, setCode] = useState<string>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [eventId, setEventId] = useState<string>();
  const strategies = useQuery({ queryKey: ['demo', 'strategies'], queryFn: ({ signal }) => allStrategies(client, signal) });
  const hits = useQuery({ queryKey: ['demo', 'hits', code, page, pageSize], queryFn: ({ signal }) => api.hits(code!, { page, pageSize }, signal), enabled: Boolean(code) });
  const detail = useQuery({ queryKey: ['demo', 'trace', eventId], queryFn: ({ signal }) => client.trace.detail(eventId!, signal), enabled: Boolean(eventId) });
  const columns: TableColumn<StrategyHit>[] = [
    { key: 'eventId', title: '事件 ID', dataIndex: 'eventId', minWidth: 220, ellipsis: true, render: cell => <Button size="small" theme="borderless" type="primary" onClick={() => setEventId(cell.row.eventId)}>{cell.row.eventId}</Button> },
    { key: 'eventCode', title: '事件', dataIndex: 'eventCode', width: 120, render: cell => host.events[cell.row.eventCode]?.label ?? cell.row.eventCode },
    { key: 'decidedAt', title: '决策时间', dataIndex: 'decidedAt', width: 180, render: cell => formatHostDateTime(cell.row.decidedAt, host.timezone) },
    { key: 'conclusion', title: '结论', dataIndex: 'conclusion', width: 100, render: cell => conclusionTag(cell.row.conclusion) },
    { key: 'decision', title: '决策', dataIndex: 'decision', width: 120, render: cell => cell.row.decision ? decisionLevelLabel(cell.row.decision, host) : '无' },
    { key: 'branch', title: '分支', dataIndex: 'branch', width: 90, render: cell => branchText(cell.row.branch) },
    { key: 'labels', title: '标签', dataIndex: 'outputs', width: 200, ellipsis: true, render: cell => cell.row.outputs?.labels.join('、') || '无' },
  ];
  const filter = <div className="demo-labelled"><span id={labelId} className="axc-visually-hidden">选择策略</span><Select size="small" filter style={{ width: '100%' }} aria-labelledby={labelId} placeholder="请选择策略" value={code} loading={strategies.isLoading} showClear optionList={(strategies.data ?? []).map(strategy => ({ value: strategy.code, label: `${strategy.name}（${strategy.code}）` }))} onChange={value => { setCode(value as string | undefined); setPage(1); }} /></div>;
  return <section className="axc-page" aria-label="策略命中日志">
    {strategies.isError && <DemoError message={`策略列表加载失败：${errorText(strategies.error)}`} onRetry={() => void strategies.refetch()} />}
    {hits.isError && <DemoError message={`命中日志加载失败：${errorText(hits.error)}`} onRetry={() => void hits.refetch()} />}
    <DataCrudTable<StrategyHit>
      columns={columns}
      rows={code ? hits.data?.items ?? [] : []}
      rowKey="eventId"
      loading={hits.isFetching}
      filters={[{ key: 'strategy', type: 'custom', label: '策略', render: () => filter }]}
      onResetFilters={() => { setCode(undefined); setPage(1); }}
      onRefresh={code ? () => void hits.refetch() : undefined}
      empty={!code ? <Empty description="请选择策略后查询命中日志" /> : hits.isError ? '命中日志加载失败，请重试' : <Empty description="该策略暂无命中日志" />}
      pagination={code ? pagination(hits.data?.total ?? 0, page, pageSize, (next, size) => { setPage(next); setPageSize(size); }) : undefined}
    />
    <Drawer open={Boolean(eventId)} title={`查看回溯：${eventId ?? ''}`} onClose={() => setEventId(undefined)} footer={detail.isError ? <Button size="small" onClick={() => void detail.refetch()}>重试</Button> : <Button size="small" onClick={() => setEventId(undefined)}>{detail.isFetching ? '取消等待' : '关闭'}</Button>}>
      {detail.isFetching && <p role="status">正在加载回溯…</p>}
      {detail.isError && <DemoError message={`回溯加载失败：${errorText(detail.error)}`} onRetry={() => void detail.refetch()} />}
      {detail.data && !detail.isFetching && <TraceViewer detail={detail.data} />}
    </Drawer>
  </section>;
}

/** Sends one event through the reference host's real-time path: variables are updated, strategies run and the event is stored. */
export function RealtimePage({ api, onOpenTrace }: { api: DemoApi; onOpenTrace?: (eventId: string) => void }) {
  const { host } = useDecision().session;
  const events = Object.entries(host.events);
  const [eventCode, setEventCode] = useState(events[0]?.[0]);
  const [record, setRecord] = useState<JsonObject>({});
  const [includeDraft, setIncludeDraft] = useState(false);
  useEffect(() => { if (eventCode && !host.events[eventCode]) setEventCode(events[0]?.[0]); }, [host, eventCode, events]);
  // Each click stores one decision; changing the event abandons the pending one. / 每次点击存储一条决策；换事件即放弃。
  const result = useDemoRun((request: { eventCode: string; record: JsonObject; includeDraft: boolean }, signal: AbortSignal) =>
    api.ingest({ eventCode: request.eventCode, eventRecord: request.record, includeDraft: request.includeDraft }, signal));
  const submitting = result.isPending;
  const trace = result.data;
  const changeEvent = (next: string) => { setEventCode(next); setRecord({}); result.abandon(); };
  const strategyColumns: TableColumn<StrategyRecord>[] = [
    { key: 'code', title: '策略', dataIndex: 'code' },
    { key: 'conclusion', title: '结论', dataIndex: 'conclusion', render: cell => conclusionTag(cell.row.conclusion) },
    { key: 'decision', title: '决策', dataIndex: 'outputs', render: cell => cell.row.outputs?.decision ? decisionLevelLabel(cell.row.outputs.decision, host) : '无' },
    { key: 'labels', title: '标签', dataIndex: 'outputs', render: cell => cell.row.outputs?.labels.join('、') || '无' },
    { key: 'branch', title: '分支', dataIndex: 'branch', render: cell => branchText(cell.row.branch) },
  ];
  return <section className="axc-page" aria-label="实时接入">
    {!events.length && <Empty description="暂无事件，请先在事件管理中创建" />}
    {eventCode && <Card title="发送事件" headerExtraContent={<Checkbox aria-label="包含草稿策略" checked={includeDraft} onChange={event => setIncludeDraft(Boolean(event.target.checked))}>包含草稿策略</Checkbox>}>
      <div className="axc-form-grid"><DemoField label="事件" required><Select aria-label="实时接入事件" style={{ width: '100%' }} value={eventCode} optionList={events.map(([code, event]) => ({ value: code, label: `${event.label}（${code}）` }))} onChange={value => changeEvent(String(value))} /></DemoField></div>
      <EventRecordForm host={host} eventCode={eventCode} value={record} onChange={setRecord} />
      {result.isError && <DemoError message={errorText(result.error)} />}
      <div className="demo-form-actions">
        <Button size="small" theme="solid" type="primary" icon={<IconSend aria-hidden />} loading={submitting} disabled={submitting} onClick={() => result.mutate({ eventCode, record, includeDraft })}>提交事件</Button>
        <Button size="small" disabled={submitting} onClick={() => setRecord(demoRecord(host, eventCode))}>填充样例</Button>
        {submitting && <Button size="small" onClick={result.abandon}>取消等待</Button>}
      </div>
    </Card>}
    {trace && <Card title="实时接入结果" headerExtraContent={onOpenTrace ? <Button size="small" theme="borderless" type="primary" onClick={() => onOpenTrace(trace.eventId)}>打开完整回溯</Button> : undefined}>
      <Descriptions row size="small" data={[
        { key: '事件 ID', value: trace.eventId }, { key: '事件', value: trace.eventCode },
        { key: '决策时间', value: formatHostDateTime(trace.result.decidedAt, host.timezone) },
        { key: '命中', value: <Tag size="small" color={trace.result.hit ? 'green' : 'grey'}>{trace.result.hit ? '命中' : '未命中'}</Tag> },
        { key: '决策', value: decisionText(trace.result, host) },
        { key: '标签', value: trace.result.labels.length ? trace.result.labels.map(label => <Tag key={label} size="small" color="indigo">{label}</Tag>) : '无' },
      ]} />
      <BaseTable rows={trace.result.strategies} rowKey="code" columns={strategyColumns} empty="没有策略执行轨迹" />
    </Card>}
  </section>;
}
