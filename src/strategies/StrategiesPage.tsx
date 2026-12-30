import { useEffect, useRef, useState } from 'react';
import { useIsMutating, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@douyinfe/semi-ui';
import { IconPlus } from '@douyinfe/semi-icons';
import { Dialog } from '@axclogo/uikit/feedback';
import { Drawer } from '@axclogo/uikit/drawer';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import type { Strategy, StrategyStatus } from '../core/protocol';
import { createStrategy, STRATEGY_STATUS_LABELS } from '../core/strategy';
import { useDecision, useDecisionClient } from '../provider';
import { useDecisionNav } from '../nav';
import { mutationKeys, queryKeys } from '../query-keys';
import { ErrorMessage, Notice } from '../components/common';
import { StrategyEditor, type StrategyEditorProps } from './StrategyEditor';
import { StrategyDetails } from './StrategyDetails';
import { StrategyTable } from './StrategyTable';

/** Props of `StrategiesPage`: the strategy to edit and the event filter (both followed whenever the host changes them) and how editors open. */
export type StrategiesPageProps = { code?: string; event?: string; presentation?: 'inline' | 'overlay' };
type Editing = { kind: 'create' } | { kind: 'edit'; code: string } | null;

export function StrategiesPage({ code, event, presentation = 'overlay' }: StrategiesPageProps) {
  const { session } = useDecision();
  const { host } = session;
  const client = useDecisionClient('StrategiesPage');
  const nav = useDecisionNav();
  const queryClient = useQueryClient();
  const overlay = presentation === 'overlay';
  const [editing, setEditing] = useState<Editing>(code ? { kind: 'edit', code } : null);
  // A save may finish after the user opened another strategy; only the editor still open is closed.
  const editingRef = useRef(editing);
  useEffect(() => { editingRef.current = editing; }, [editing]);
  const [viewing, setViewing] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [filters, setFilters] = useState<{ event?: string; status?: StrategyStatus }>({ event });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  // Editors portal their save bars into the Dialog footer.
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { setEditing(code ? { kind: 'edit', code } : null); }, [code]);
  const lastEvent = useRef(event);
  useEffect(() => {
    if (event === lastEvent.current) return;
    lastEvent.current = event;
    setFilters(previous => ({ ...previous, event })); setPage(1);
  }, [event]);
  const list = useQuery({ queryKey: queryKeys.strategyList({ page, pageSize, q, ...filters }), queryFn: ({ signal }) => client.strategies.list({ page, pageSize, q: q || undefined, event: filters.event, status: filters.status }, signal) });
  // Variable rows count the strategies that reference them, so they refresh too.
  const refresh = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: queryKeys.strategies }), queryClient.invalidateQueries({ queryKey: queryKeys.variables })]); };
  const open = (next: string) => { setEditing({ kind: 'edit', code: next }); nav?.strategy(next); };
  // A save in flight keeps the editor open, so its outcome is never lost. / 保存进行中时编辑器不关闭。
  const saving = useIsMutating({ mutationKey: mutationKeys.saveStrategy }) > 0;
  const close = () => { if (saving) return; const wasRecord = editing?.kind === 'edit'; setEditing(null); if (wasRecord) nav?.strategy(); };
  const saved = async (strategy: Strategy, created: boolean) => {
    await refresh();
    const current = editingRef.current;
    if (created ? current?.kind !== 'create' : current?.kind !== 'edit' || current.code !== strategy.code) return;
    setEditing(null);
    if (created) { if (overlay) setViewing(strategy.code); else open(strategy.code); }
    else nav?.strategy();
  };
  const editor = (footer?: HTMLElement | null) => editing?.kind === 'create'
    ? <StrategyEditor key="new" initialValue={createStrategy(host)} mode="create" embedded={overlay} footerSlot={footer} onCancel={overlay ? close : undefined} onSave={async strategy => { await client.strategies.create(strategy); await saved(strategy, true); }} />
    : editing && <StrategyLoader key={editing.code} code={editing.code} mode="edit" embedded={overlay} footerSlot={footer} onCancel={overlay ? close : undefined} onSave={async (strategy, version) => { await client.strategies.update(editing.code, strategy, version); await saved(strategy, false); }} />;

  if (!overlay && editing) return <><Button size="small" onClick={close}>返回策略列表</Button>{editor()}</>;
  return <section className="axc-page" aria-label="策略列表">
    {list.isError && <Notice type="danger"><span>{list.data ? '策略列表刷新失败，已保留上次结果：' : '策略列表加载失败：'}{list.error.message} <Button size="small" onClick={() => void list.refetch()}>重试策略列表</Button></span></Notice>}
    <StrategyTable rows={list.data?.items ?? []} loading={list.isLoading} empty={list.isError && !list.data ? '策略列表加载失败，请重试' : '暂无策略'} open={row => open(row.code)} view={overlay ? row => setViewing(row.code) : undefined} changed={refresh} crud={{
      toolbarStart: <Button size="small" theme="solid" type="primary" icon={<IconPlus aria-hidden />} onClick={() => setEditing({ kind: 'create' })}>新建策略</Button>,
      onRefresh: async () => { await list.refetch(); },
      keyword: q,
      searchPlaceholder: '搜索名称或编码',
      onKeywordChange: value => { setQ(value); setPage(1); },
      filters: [
        { key: 'event', type: 'select', label: '事件', placeholder: '全部事件', options: Object.entries(host.events).map(([id, item]) => ({ value: id, label: item.label })) },
        { key: 'status', type: 'select', label: '状态', placeholder: '全部状态', options: (Object.keys(STRATEGY_STATUS_LABELS) as StrategyStatus[]).map(value => ({ value, label: STRATEGY_STATUS_LABELS[value] })) },
      ],
      filterValues: { ...(filters.event ? { event: filters.event } : {}), ...(filters.status ? { status: filters.status } : {}) },
      onFilterValuesChange: values => { setFilters({ event: values.event as string | undefined, status: values.status as StrategyStatus | undefined }); setPage(1); },
      pagination: { total: list.data?.total ?? 0, currentPage: page, pageSize, showSizeChanger: true, pageSizeOpts: [10, 20, 50, 100], onPageChange: setPage, onPageSizeChange: (size: number) => { setPageSize(size); setPage(1); } },
    }} />
    {overlay && <>
      <Dialog open={Boolean(editing)} title={editing?.kind === 'create' ? '新建策略' : '编辑策略'} width="large" footer={<div ref={setFooterSlot} className="axc-dialog-footer-slot" />} onClose={close}>
        {editor(footerSlot)}
      </Dialog>
      <Drawer open={Boolean(viewing)} title="策略详情" subtitle={viewing ?? undefined} size="large" onClose={() => setViewing(null)}>
        {viewing && <StrategyDetails key={viewing} code={viewing} />}
      </Drawer>
    </>}
  </section>;
}

type LoaderProps = Omit<StrategyEditorProps, 'initialValue' | 'onSave'> & { code: string; onSave(value: Strategy, version: string): Promise<void> };
/** Loads a fresh copy of the stored strategy (never a cached one) and edits it; the save carries the copy's version. */
function StrategyLoader({ code, onSave, ...props }: LoaderProps) {
  const client = useDecisionClient('StrategiesPage');
  const query = useQuery({ queryKey: queryKeys.strategyEdit(code), queryFn: ({ signal }) => client.strategies.get(code, signal), gcTime: 0 });
  if (query.isError) return <><ErrorMessage error={query.error} /><Button size="small" onClick={() => void query.refetch()}>重试策略加载</Button></>;
  if (!query.data) return <p role="status">正在加载策略…</p>;
  const version = query.data.updatedAt;
  return <StrategyEditor initialValue={query.data.strategy} onSave={strategy => onSave(strategy, version)} {...props} />;
}
