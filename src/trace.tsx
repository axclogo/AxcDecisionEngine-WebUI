import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Empty, Input, Select, Tag } from '@douyinfe/semi-ui';
import { IconArrowLeft } from '@douyinfe/semi-icons';
import { DataCrudTable } from '@axclogo/uikit/table';
import { Drawer } from '@axclogo/uikit/drawer';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import type { EventRow, HostCatalog, TraceDetail } from './core/protocol';
import { useDecision } from './provider';
import { useDecisionNav } from './nav';
import { TraceViewer } from './components/trace-viewer';
import { formatHostDateTime, toRfc3339 } from './components/event-field';
import { DateTimeInput, Notice } from './components/common';

const MAX_RANGE_MS = 3 * 24 * 60 * 60 * 1000;
function finalDecision(row: Pick<EventRow, 'hit' | 'decision'>, host: HostCatalog): string {
  if (!row.hit) return '未命中';
  if (row.decision === null) return '命中（无决策等级）';
  return host.decisionLevels.find(level => level.id === row.decision)?.label ?? row.decision;
}
function localInput(date: Date, timeZone: string): string { return formatHostDateTime(date.toISOString(), timeZone).replace(' ', 'T'); }
export function validateRange(from: string, to: string): string | null {
  if (!from || !to) return '开始时间和结束时间必填。';
  const start = Date.parse(toRfc3339(from, 'UTC'));
  const end = Date.parse(toRfc3339(to, 'UTC'));
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '请输入有效的开始时间和结束时间。';
  if (end <= start) return '结束时间必须晚于开始时间。';
  if (end - start > MAX_RANGE_MS) return '筛选时间范围最长为 3 天。';
  return null;
}

export function TraceEventsPage({ initialEventId, presentation = 'inline' }: { initialEventId?: string; presentation?: 'inline' | 'overlay' }) {
  const { client, host } = useDecision();
  const nav = useDecisionNav();
  const overlay = presentation === 'overlay';
  const [view, setView] = useState<'events' | 'simulation' | 'trace'>(initialEventId && !overlay ? 'trace' : 'events');
  const [from, setFrom] = useState(() => localInput(new Date(Date.now() - 60 * 60 * 1000), host.timezone));
  const [to, setTo] = useState(() => localInput(new Date(), host.timezone));
  const [eventCode, setEventCode] = useState<string | undefined>();
  const [hit, setHit] = useState<string | undefined>();
  const [decision, setDecision] = useState('');
  const [incomplete, setIncomplete] = useState<string | undefined>();
  const [eventId, setEventId] = useState(initialEventId ?? '');
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [rows, setRows] = useState<EventRow[]>([]);
  const [total, setTotal] = useState(0);
  const [detail, setDetail] = useState<TraceDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailRequested, setDetailRequested] = useState(Boolean(initialEventId));
  const [detailOpen, setDetailOpen] = useState(Boolean(initialEventId));
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [listAttempt, setListAttempt] = useState(0);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const detailSequence = useRef(0);
  const detailController = useRef<AbortController | null>(null);
  const lastInitialEventId = useRef(initialEventId);
  const [touched, setTouched] = useState(false);
  const query = useMemo(() => range ? {
    eventCode, hit: hit === undefined ? undefined : hit === 'true', decision: decision || undefined,
    incomplete: incomplete === undefined ? undefined : incomplete === 'true', eventId: eventId || undefined,
    from: toRfc3339(range.from, host.timezone), to: toRfc3339(range.to, host.timezone).replace(/(T\d{2}:\d{2}:\d{2})(?:\.\d+)?([+-]\d{2}:\d{2}|Z)$/, '$1.999$2'), page, pageSize,
  } : null, [range, eventCode, hit, decision, incomplete, eventId, page, pageSize, host.timezone]);

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    setLoading(true); setError(null);
    client.trace.events(query, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setRows(result.items); setTotal(result.total); setHasLoaded(true); setListFailed(false);
    }).catch(reason => {
      if (!controller.signal.aborted) { setListFailed(true); setError(reason instanceof Error ? reason.message : String(reason)); }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [client, query, listAttempt]);

  useEffect(() => {
    if (initialEventId === lastInitialEventId.current) return;
    lastInitialEventId.current = initialEventId;
    if (!initialEventId) return;
    detailController.current?.abort();
    if (overlay) setDetailOpen(true); else setView('trace');
    setEventId(initialEventId); setDetailRequested(true); setDetailAttempt(value => value + 1);
  }, [initialEventId, overlay]);

  useEffect(() => {
    if ((overlay ? !detailOpen : view !== 'trace') || !detailRequested || !eventId.trim()) return;
    const id = eventId.trim();
    const sequence = ++detailSequence.current;
    const controller = new AbortController();
    detailController.current = controller;
    setDetail(null); setDetailError(null); setDetailLoading(true);
    client.trace.detail(id, controller.signal).then(next => {
      if (!controller.signal.aborted && sequence === detailSequence.current) setDetail(next);
    }).catch(reason => {
      if (!controller.signal.aborted && sequence === detailSequence.current) setDetailError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => {
      if (!controller.signal.aborted && sequence === detailSequence.current) setDetailLoading(false);
    });
    return () => {
      controller.abort();
      if (detailController.current === controller) detailController.current = null;
    };
  }, [client, view, eventId, detailRequested, detailAttempt, overlay, detailOpen]);

  const openDetail = (id: string) => {
    const next = id.trim();
    if (!next) return;
    detailController.current?.abort();
    if (overlay) setDetailOpen(true); else setView('trace');
    setEventId(next); setDetailRequested(true); setDetailAttempt(value => value + 1);
  };
  const closeDetail = () => {
    detailSequence.current += 1;
    detailController.current?.abort();
    setDetailRequested(false); setDetail(null); setDetailError(null); setDetailLoading(false);
    if (overlay) setDetailOpen(false); else setView('events');
  };
  const editDetailId = (id: string) => {
    detailSequence.current += 1;
    detailController.current?.abort();
    setDetailRequested(false); setEventId(id); setDetail(null); setDetailError(null); setDetailLoading(false);
  };

  const search = () => {
    setTouched(true);
    const invalid = validateRange(from, to);
    if (invalid) { setError(invalid); setRange(null); return; }
    setPage(1); setRange({ from, to });
  };

  const resetFilters = () => {
    setTouched(false); setFrom(localInput(new Date(Date.now() - 60 * 60 * 1000), host.timezone)); setTo(localInput(new Date(), host.timezone));
    setEventCode(undefined); setDecision(''); setHit(undefined); setIncomplete(undefined); setEventId('');
  };
  const detailBody = <>
    {detailError && <Notice type="danger"><span>{detailError} <Button size="small" onClick={() => openDetail(eventId)}>重试</Button></span></Notice>}
    {detailLoading && <p role="status" className="axc-muted">正在加载回溯…</p>}
    {detail && <TraceViewer detail={detail} host={host} />}
    {!detail && !detailLoading && !detailError && <Empty description="请输入事件 ID 或从事件列表选择一条记录" />}
  </>;
  const backToEvents = () => { detailSequence.current += 1; detailController.current?.abort(); setDetailRequested(false); setView('events'); };
  const select = (label: string, value: string | undefined, placeholder: string, optionList: Array<{ value: string; label: string }>, onChange: (value: string | undefined) => void) =>
    <Select size="small" style={{ width: '100%' }} aria-label={label} value={value || undefined} placeholder={placeholder} showClear optionList={optionList} onChange={next => onChange(next as string | undefined)} />;

  return <div className="axc-page">
    {!nav && <div role="group" aria-label="页面切换"><RadioTabs value={view} overlay={overlay} onChange={next => { if (next === 'events') backToEvents(); else setView(next); }} /></div>}
    {view === 'simulation' ? <SimulationFallback onBack={() => setView('events')} /> : view === 'trace' ? <section className="axc-page">
      <div className="axc-decision-toolbar">
        <Button size="small" icon={<IconArrowLeft aria-hidden />} onClick={backToEvents}>返回事件列表</Button>
        <Input size="small" style={{ width: 320 }} aria-label="回溯事件 ID" placeholder="事件 ID" value={eventId} onChange={editDetailId} showClear />
        <Button size="small" theme="solid" type="primary" onClick={() => openDetail(eventId)} loading={detailLoading} disabled={!eventId.trim() || detailLoading}>加载回溯</Button>
      </div>
      {detailBody}
    </section> : <>
      {error && <Notice type="danger"><span>{range && hasLoaded ? '事件列表刷新失败，已保留上次结果：' : range ? '事件列表加载失败：' : ''}{error} {range && <Button size="small" onClick={() => { setError(null); setListAttempt(value => value + 1); }}>重试</Button>}</span></Notice>}
      <DataCrudTable<EventRow>
        title={`事件列表（${total}）`}
        summary={`开始和结束时间必填，默认最近 1 小时，单次查询跨度最长 3 天。时间按宿主时区 ${host.timezone} 解释。`}
        loading={loading}
        rows={range ? rows : []}
        rowKey="eventId"
        onRowClick={row => void openDetail(row.eventId)}
        empty={!range ? <Empty description="请设置时间范围后查询" /> : listFailed && !hasLoaded ? '事件列表加载失败，请重试' : '暂无事件记录'}
        filters={[
          { key: 'from', type: 'custom', label: '开始时间', render: () => <DateTimeInput label="开始时间" value={from} onChange={setFrom} validateStatus={touched && !from ? 'error' : undefined} /> },
          { key: 'to', type: 'custom', label: '结束时间', render: () => <DateTimeInput label="结束时间" value={to} onChange={setTo} validateStatus={touched && !to ? 'error' : undefined} /> },
          { key: 'event', type: 'custom', label: '事件', render: () => select('回溯事件筛选', eventCode, '全部事件', Object.entries(host.events).map(([code, event]) => ({ value: code, label: `${event.label}（${code}）` })), setEventCode) },
          { key: 'decision', type: 'custom', label: '决策', render: () => select('决策筛选', decision, '全部决策等级', host.decisionLevels.map(level => ({ value: level.id, label: level.label })), next => setDecision(next ?? '')) },
          { key: 'hit', type: 'custom', label: '命中', render: () => select('命中筛选', hit, '全部', [{ value: 'true', label: '命中' }, { value: 'false', label: '未命中' }], setHit) },
          { key: 'incomplete', type: 'custom', label: '不完整', render: () => select('不完整筛选', incomplete, '全部', [{ value: 'true', label: '不完整' }, { value: 'false', label: '完整' }], setIncomplete) },
          { key: 'eventId', type: 'custom', label: '事件 ID', render: () => <Input size="small" aria-label="事件 ID 筛选" placeholder="请输入" value={eventId} onChange={setEventId} showClear /> },
        ]}
        onSearch={search}
        searchText="查询"
        onResetFilters={resetFilters}
        onRefresh={range ? () => { setError(null); setListAttempt(value => value + 1); } : undefined}
        pagination={range ? { total, currentPage: page, pageSize, showSizeChanger: true, pageSizeOpts: [10, 20, 50, 100], onPageChange: setPage, onPageSizeChange: (size: number) => { setPageSize(size); setPage(1); } } : undefined}
        columns={[
          { key: 'eventId', title: '事件 ID', dataIndex: 'eventId', width: 240, ellipsis: true, render: cell => <Button size="small" theme="borderless" type="primary" onClick={event => { event.stopPropagation(); openDetail(cell.row.eventId); }}>{cell.row.eventId}</Button> },
          { key: 'eventCode', title: '事件', dataIndex: 'eventCode', width: 140, render: cell => host.events[cell.row.eventCode]?.label ?? cell.row.eventCode },
          { key: 'decidedAt', title: '决策时间', dataIndex: 'decidedAt', width: 180, render: cell => formatHostDateTime(cell.row.decidedAt, host.timezone) },
          { key: 'decision', title: '最终决策', dataIndex: 'decision', width: 160, render: cell => <Tag size="small" color={cell.row.hit ? 'green' : 'grey'}>{finalDecision(cell.row, host)}</Tag> },
          { key: 'incomplete', title: '不完整', dataIndex: 'incomplete', width: 80, render: cell => cell.row.incomplete ? '是' : '否' },
          { key: 'hitCount', title: '命中数', dataIndex: 'hitCount', width: 80, align: 'right' },
        ]}
      />
    </>}
    {overlay && <Drawer open={detailOpen} title="回溯详情" subtitle={eventId || undefined} size="large" onClose={closeDetail}>{detailBody}</Drawer>}
  </div>;
}

function RadioTabs({ value, overlay, onChange }: { value: 'events' | 'simulation' | 'trace'; overlay: boolean; onChange: (value: 'events' | 'simulation' | 'trace') => void }) {
  const options = [{ value: 'events' as const, label: '事件回溯' }, ...(overlay ? [] : [{ value: 'trace' as const, label: '回溯详情' }]), { value: 'simulation' as const, label: '事件模拟' }];
  return <span className="axc-inline">{options.map(option => <Button key={option.value} size="small" theme={value === option.value ? 'solid' : 'light'} type={value === option.value ? 'primary' : 'tertiary'} aria-pressed={value === option.value} onClick={() => onChange(option.value)}>{option.label}</Button>)}</span>;
}

// 仅在无 NavProvider 的独立页面中按需加载，避免两个页面入口的静态循环依赖。
// Loaded lazily for standalone pages without NavProvider to avoid a static cycle between page entry points.
import { SimulationPage } from './simulation';
function SimulationFallback({ onBack }: { onBack: () => void }) {
  return <><div><Button size="small" icon={<IconArrowLeft aria-hidden />} onClick={onBack}>返回事件列表</Button></div><SimulationPage /></>;
}

export { TraceViewer } from './components/trace-viewer';
export default TraceEventsPage;
