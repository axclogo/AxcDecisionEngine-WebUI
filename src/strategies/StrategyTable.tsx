import { useState } from 'react';
import { InputNumber, Tag } from '@douyinfe/semi-ui';
import { IconDelete, IconEdit, IconEyeOpened, IconSort } from '@douyinfe/semi-icons';
import { DataCrudTable, type DataCrudTableProps, type TableAction, type TableColumn } from '@axclogo/uikit/table';
import { Dialog } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import type { StrategyRow, StrategyStatus } from '../core/protocol';
import { STRATEGY_STATUS_LABELS } from '../core/strategy';
import { formatHostDateTime } from '../core/time';
import { useDecision, useDecisionClient } from '../provider';
import { CellLink, ErrorMessage, FieldRow } from '../components/common';

/** Row action labels: the verb that moves a strategy into each status. */
const TRANSITION_LABELS: Record<StrategyStatus, string> = { draft: '转为草稿', trial: '试运行', online: '上线', offline: '下线' };
const STATUS_COLORS: Record<StrategyStatus, 'grey' | 'blue' | 'green' | 'orange'> = { draft: 'grey', trial: 'blue', online: 'green', offline: 'orange' };
const STATUSES = Object.keys(STRATEGY_STATUS_LABELS) as StrategyStatus[];

export type StrategyCrudProps = Pick<DataCrudTableProps<StrategyRow>, 'toolbarStart' | 'onRefresh' | 'keyword' | 'searchPlaceholder' | 'onKeywordChange' | 'filters' | 'filterValues' | 'onFilterValuesChange' | 'pagination'>;

/**
 * The strategy list with its row actions (status changes, priority, delete). Actions on one row run one at a time;
 * `changed` runs after each successful action so the page can refresh.
 * 策略列表与行操作；同一行的操作依次执行，成功后调用 `changed` 让页面刷新。
 */
export function StrategyTable({ rows, loading, empty, open, view, changed, crud }: { rows: StrategyRow[]; loading: boolean; empty: string; open(row: StrategyRow): void; view?(row: StrategyRow): void; changed(): Promise<void>; crud: StrategyCrudProps }) {
  const { session } = useDecision();
  const { host, constants: { limits } } = session;
  const client = useDecisionClient('StrategiesPage');
  const show = view ?? open;
  const [error, setError] = useState<unknown>();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  // A synchronous lock set serializes actions per row even before the pending state re-renders.
  const [locks] = useState(() => new Set<string>());
  const perform = async (code: string, action: () => Promise<unknown>) => {
    if (locks.has(code)) return;
    locks.add(code);
    setPending(new Set(locks));
    try { setError(undefined); await action(); await changed(); } catch (cause) { setError(cause); }
    finally { locks.delete(code); setPending(new Set(locks)); }
  };
  const [priorityRow, setPriorityRow] = useState<StrategyRow | null>(null);
  const [priority, setPriority] = useState<number>();
  const editPriority = (row: StrategyRow | null) => { setPriorityRow(row); setPriority(row?.priority); };
  const busy = (row: StrategyRow) => pending.has(row.code);
  const columns: TableColumn<StrategyRow>[] = [
    { key: 'name', title: '名称', dataIndex: 'name', minWidth: 140, ellipsis: true, render: cell => <CellLink onClick={() => show(cell.row)}>{cell.row.name}</CellLink> },
    { key: 'code', title: '编码', dataIndex: 'code', width: 140, ellipsis: true },
    { key: 'event', title: '事件', dataIndex: 'event', width: 88, render: cell => host.events[cell.row.event]?.label ?? cell.row.event },
    { key: 'mode', title: '模式', dataIndex: 'mode', width: 72, render: cell => cell.row.mode === 'branches' ? <Tag size="small" color="blue">分支</Tag> : '普通' },
    { key: 'status', title: '状态', dataIndex: 'status', width: 90, render: cell => <Tag size="small" color={STATUS_COLORS[cell.row.status]}>{STRATEGY_STATUS_LABELS[cell.row.status]}</Tag> },
    { key: 'priority', title: '优先级', dataIndex: 'priority', width: 76, align: 'right' },
    { key: 'updatedBy', title: '更新人', dataIndex: 'updatedBy', width: 96, ellipsis: true },
    { key: 'updatedAt', title: '更新时间', dataIndex: 'updatedAt', width: 186, render: cell => formatHostDateTime(cell.row.updatedAt, host.timezone) },
  ];
  const actions: TableAction<StrategyRow>[] = [
    ...(view ? [{ key: 'view', label: '查看', icon: <IconEyeOpened aria-hidden />, iconOnly: true as const, onClick: (row: StrategyRow) => view(row) }] : []),
    { key: 'edit', label: '编辑', icon: <IconEdit aria-hidden />, iconOnly: true, onClick: row => open(row) },
    { key: 'priority', label: '调整优先级', icon: <IconSort aria-hidden />, iconOnly: true, disabled: busy, onClick: row => editPriority(row) },
    ...STATUSES.map((status): TableAction<StrategyRow> => ({
      key: `status-${status}`, label: TRANSITION_LABELS[status], visible: row => row.transitions.includes(status), disabled: busy,
      onClick: row => perform(row.code, () => client.strategies.setStatus(row.code, status)),
    })),
    { key: 'delete', label: '删除', type: 'danger', icon: <IconDelete aria-hidden />, iconOnly: true, disabled: busy, visible: row => row.status !== 'trial' && row.status !== 'online', confirmTitle: '删除策略', confirm: row => `确定删除策略「${row.name}」（${row.code}）？`, onClick: row => perform(row.code, () => client.strategies.remove(row.code)) },
  ];
  const [priorityMin, priorityMax] = limits.strategyPriority;
  return <>
    <DataCrudTable<StrategyRow> {...crud} columns={columns} rows={rows} loading={loading} rowKey="code" actions={actions} onRowClick={row => show(row)} empty={empty}
      notice={error ? <div className="axc-decision-notice"><ErrorMessage error={error} /></div> : undefined} />
    <Dialog open={Boolean(priorityRow)} title={`调整优先级：${priorityRow?.name ?? ''}`} okText="保存" onClose={() => editPriority(null)}
      onOk={() => priorityRow && priority !== undefined ? perform(priorityRow.code, () => client.strategies.setPriority(priorityRow.code, priority)) : false}>
      <FieldRow label="优先级" required hint={`同一事件的策略按优先级从小到大执行，数字越小越先执行（${priorityMin}–${priorityMax}）。`}>
        <InputNumber value={priority} min={priorityMin} max={priorityMax} innerButtons style={{ width: '100%' }} onChange={value => setPriority(Number(value))} />
      </FieldRow>
    </Dialog>
  </>;
}
