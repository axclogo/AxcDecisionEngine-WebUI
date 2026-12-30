import { useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Button, Empty, Input, Select, Tag } from '@douyinfe/semi-ui';
import { IconArrowLeft } from '@douyinfe/semi-icons';
import { DataCrudTable } from '@axclogo/uikit/table';
import { Drawer } from '@axclogo/uikit/drawer';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import type { DecisionSource, Duration, EventRow, HostCatalog } from './core/protocol';
import { durationSeconds } from './core/engine-rules';
import { formatDuration } from './core/variable';
import { useDecision, useDecisionClient } from './provider';
import { queryKeys } from './query-keys';
import { decisionText } from './core/strategy';
import { TraceViewer } from './components/trace-viewer';
import { formatHostDateTime, toRfc3339, validateRange } from './core/time';
import { CellLink, DateTimeInput, Notice } from './components/common';

function localInput(date: Date, timeZone: string): string { return formatHostDateTime(date.toISOString(), timeZone).replace(' ', 'T'); }
/** The default query range: the longest allowed span ending now, less a minute of slack. */
function defaultRange(timeZone: string, maxMs: number) {
  return { from: localInput(new Date(Date.now() - maxMs + 60 * 1000), timeZone), to: localInput(new Date(), timeZone) };
}
const SOURCE_LABELS: Record<DecisionSource, string> = { live: '实时', simulation: '模拟' };
type Filters = { eventCode?: string; hit?: string; decision?: string; incomplete?: string; eventId?: string; source?: DecisionSource };
const flag = (value: string | undefined) => value === undefined ? undefined : value === 'true';
/** The events query for an applied range: `to` covers its whole second, as the user reads it. */
function eventsQuery(range: { from: string; to: string }, filters: Filters, page: number, pageSize: number, host: HostCatalog) {
  return {
    eventCode: filters.eventCode, hit: flag(filters.hit), decision: filters.decision || undefined, incomplete: flag(filters.incomplete), eventId: filters.eventId || undefined, source: filters.source,
    from: toRfc3339(range.from, host.timezone), to: toRfc3339(range.to, host.timezone).replace(/(T\d{2}:\d{2}:\d{2})(?:\.\d+)?([+-]\d{2}:\d{2}|Z)$/, '$1.999$2'), page, pageSize,
  };
}

/**
 * `eventId` opens that event's trace on mount and whenever the host changes it. Default presentation is `overlay`.
 * `maxRange` is the longest span the host's events route accepts (the reference host: 3 days).
 */
export type TraceEventsPageProps = { eventId?: string; presentation?: 'inline' | 'overlay'; maxRange?: Duration };
const DEFAULT_MAX_RANGE: Duration = { count: 3, unit: 'day' };
export function TraceEventsPage({ eventId: requestedEventId, presentation = 'overlay', maxRange = DEFAULT_MAX_RANGE }: TraceEventsPageProps) {
  const { session } = useDecision();
  const { host } = session;
  const client = useDecisionClient('TraceEventsPage');
  const overlay = presentation === 'overlay';
  // Inputs being edited, and the range the list was last queried with (the list loads the default range on open).
  const maxMs = durationSeconds(maxRange) * 1000;
  const [draftRange, setDraftRange] = useState(() => defaultRange(host.timezone, maxMs));
  const [range, setRange] = useState<{ from: string; to: string } | null>(draftRange);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  // The trace on display (`open`), and the id typed in the inline trace view.
  const [open, setOpen] = useState<string | null>(requestedEventId ?? null);
  const [typedId, setTypedId] = useState(requestedEventId ?? '');
  const lastRequested = useRef(requestedEventId);
  useEffect(() => {
    if (requestedEventId === lastRequested.current) return;
    lastRequested.current = requestedEventId;
    if (requestedEventId) { setOpen(requestedEventId); setTypedId(requestedEventId); }
  }, [requestedEventId]);

  const query = useMemo(() => range ? eventsQuery(range, filters, page, pageSize, host) : null, [range, filters, page, pageSize, host]);
  const events = useQuery({ queryKey: queryKeys.traceEvents(query ?? {}), queryFn: ({ signal }) => client.trace.events(query!, signal), enabled: query !== null, placeholderData: keepPreviousData });
  const detail = useQuery({ queryKey: queryKeys.traceDetail(open ?? ''), queryFn: ({ signal }) => client.trace.detail(open!, signal), enabled: open !== null });

  const filter = (patch: Filters) => { setFilters(previous => ({ ...previous, ...patch })); setPage(1); };
  const search = () => {
    const invalid = validateRange(draftRange.from, draftRange.to, host.timezone, maxMs);
    setRangeError(invalid);
    if (invalid) { setRange(null); return; }
    setPage(1); setRange(draftRange);
  };
  const resetFilters = () => { const next = defaultRange(host.timezone, maxMs); setDraftRange(next); setRange(next); setRangeError(null); setFilters({}); setPage(1); };
  const show = (id: string) => { const next = id.trim(); if (next) { setOpen(next); setTypedId(next); } };
  const close = () => setOpen(null);
  const rows: EventRow[] = range ? events.data?.items ?? [] : [];
  const total = range ? events.data?.total ?? 0 : 0;
  const listError = rangeError ?? (range && events.isError ? `${events.data ? '事件列表刷新失败，已保留上次结果：' : '事件列表加载失败：'}${events.error.message}` : null);
  const detailBody = <>
    {detail.isError && <Notice type="danger"><span>{detail.error.message} <Button size="small" onClick={() => void detail.refetch()}>重试</Button></span></Notice>}
    {detail.isFetching && <p role="status" className="axc-muted">正在加载回溯…</p>}
    {detail.data && !detail.isFetching && <TraceViewer detail={detail.data} />}
    {!detail.data && !detail.isFetching && !detail.isError && <Empty description="请输入事件 ID 或从事件列表选择一条记录" />}
  </>;
  const select = (label: string, value: string | undefined, placeholder: string, optionList: Array<{ value: string; label: string }>, onChange: (value: string | undefined) => void) =>
    <Select size="small" style={{ width: '100%' }} aria-label={label} value={value || undefined} placeholder={placeholder} showClear optionList={optionList} onChange={next => onChange(next as string | undefined)} />;

  if (!overlay && open !== null) return <div className="axc-page"><section className="axc-page">
    <div className="axc-decision-toolbar">
      <Button size="small" icon={<IconArrowLeft aria-hidden />} onClick={close}>返回事件列表</Button>
      <Input size="small" style={{ width: 320 }} aria-label="回溯事件 ID" placeholder="事件 ID" value={typedId} onChange={setTypedId} showClear />
      <Button size="small" theme="solid" type="primary" onClick={() => typedId.trim() === open ? void detail.refetch() : show(typedId)} loading={detail.isFetching} disabled={!typedId.trim() || detail.isFetching}>加载回溯</Button>
    </div>
    {detailBody}
  </section></div>;
  return <div className="axc-page">
    {listError && <Notice type="danger"><span>{listError} {range && events.isError && <Button size="small" onClick={() => void events.refetch()}>重试</Button>}</span></Notice>}
    <DataCrudTable<EventRow>
      title={`事件列表（${total}）`}
      summary={`默认显示最近 ${formatDuration(maxRange)}（单次查询最长 ${formatDuration(maxRange)}）；点击一行查看策略结论与条件判断路径。时间按宿主时区 ${host.timezone} 解释。`}
      loading={events.isFetching}
      rows={rows}
      rowKey="eventId"
      onRowClick={row => show(row.eventId)}
      empty={!range ? <Empty description="请设置时间范围后查询" /> : events.isError && !events.data ? '事件列表加载失败，请重试' : '暂无事件记录'}
      filters={[
        { key: 'from', type: 'custom', label: '开始时间', render: () => <DateTimeInput label="开始时间" value={draftRange.from} onChange={from => setDraftRange(previous => ({ ...previous, from }))} validateStatus={rangeError && !draftRange.from ? 'error' : undefined} /> },
        { key: 'to', type: 'custom', label: '结束时间', render: () => <DateTimeInput label="结束时间" value={draftRange.to} onChange={to => setDraftRange(previous => ({ ...previous, to }))} validateStatus={rangeError && !draftRange.to ? 'error' : undefined} /> },
        { key: 'event', type: 'custom', label: '事件', render: () => select('回溯事件筛选', filters.eventCode, '全部事件', Object.entries(host.events).map(([code, event]) => ({ value: code, label: `${event.label}（${code}）` })), eventCode => filter({ eventCode })) },
        { key: 'decision', type: 'custom', label: '决策', render: () => select('决策筛选', filters.decision, '全部决策等级', host.decisionLevels.map(level => ({ value: level.id, label: level.label })), decision => filter({ decision })) },
        { key: 'hit', type: 'custom', label: '命中', render: () => select('命中筛选', filters.hit, '全部', [{ value: 'true', label: '命中' }, { value: 'false', label: '未命中' }], hit => filter({ hit })) },
        { key: 'incomplete', type: 'custom', label: '不完整', render: () => select('不完整筛选', filters.incomplete, '全部', [{ value: 'true', label: '不完整' }, { value: 'false', label: '完整' }], incomplete => filter({ incomplete })) },
        { key: 'source', type: 'custom', label: '来源', render: () => select('来源筛选', filters.source, '全部', (Object.keys(SOURCE_LABELS) as DecisionSource[]).map(value => ({ value, label: SOURCE_LABELS[value] })), source => filter({ source: source as DecisionSource | undefined })) },
        { key: 'eventId', type: 'custom', label: '事件 ID', render: () => <Input size="small" aria-label="事件 ID 筛选" placeholder="请输入" value={filters.eventId ?? ''} onChange={eventId => filter({ eventId })} showClear /> },
      ]}
      onSearch={search}
      searchText="查询"
      onResetFilters={resetFilters}
      onRefresh={range ? () => void events.refetch() : undefined}
      pagination={range ? { total, currentPage: page, pageSize, showSizeChanger: true, pageSizeOpts: [10, 20, 50, 100], onPageChange: setPage, onPageSizeChange: (size: number) => { setPageSize(size); setPage(1); } } : undefined}
      columns={[
        { key: 'eventId', title: '事件 ID', dataIndex: 'eventId', minWidth: 240, ellipsis: true, render: cell => <CellLink onClick={() => show(cell.row.eventId)}>{cell.row.eventId}</CellLink> },
        { key: 'source', title: '来源', dataIndex: 'source', width: 80, render: cell => <Tag size="small" color={cell.row.source === 'live' ? 'blue' : 'grey'}>{SOURCE_LABELS[cell.row.source]}</Tag> },
        { key: 'eventCode', title: '事件', dataIndex: 'eventCode', width: 140, render: cell => host.events[cell.row.eventCode]?.label ?? cell.row.eventCode },
        { key: 'decidedAt', title: '决策时间', dataIndex: 'decidedAt', width: 180, render: cell => formatHostDateTime(cell.row.decidedAt, host.timezone) },
        { key: 'decision', title: '最终决策', dataIndex: 'decision', width: 160, render: cell => <Tag size="small" color={cell.row.hit ? 'green' : 'grey'}>{decisionText(cell.row, host)}</Tag> },
        { key: 'incomplete', title: '不完整', dataIndex: 'incomplete', width: 80, render: cell => cell.row.incomplete ? '是' : '否' },
        { key: 'hitCount', title: '命中数', dataIndex: 'hitCount', width: 80, align: 'right' },
      ]}
    />
    {overlay && <Drawer open={open !== null} title="回溯详情" subtitle={open ?? undefined} size="large" onClose={close}>{detailBody}</Drawer>}
  </div>;
}

export { TraceViewer } from './components/trace-viewer';
