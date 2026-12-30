import { useEffect, useMemo, useRef, useState } from 'react';
import { useIsMutating, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Descriptions } from '@douyinfe/semi-ui';
import { IconDelete, IconEdit, IconEyeOpened, IconPlus } from '@douyinfe/semi-icons';
import { DataCrudTable, type TableAction, type TableColumn } from '@axclogo/uikit/table';
import { Dialog } from '@axclogo/uikit/feedback';
import { Drawer } from '@axclogo/uikit/drawer';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import type { AssistTransport } from '@axclogo/uikit/condition';
import type { VariableDefinition, VariableKind, VariableRow } from '../core/protocol';
import { createVariableDrafts, dataTypeLabel, KIND_LABELS, VARIABLE_KINDS, withKind } from '../core/variable';
import { formatHostDateTime } from '../core/time';
import { useDecision, useDecisionClient } from '../provider';
import { mutationKeys, queryKeys } from '../query-keys';
import { useDecisionNav } from '../nav';
import { CellLink, Notice, ReadonlyJson } from '../components/common';
import { VariableEditor } from './VariableEditor';
import '@axclogo/uikit/table/styles.css';

/** Props of `VariablesPage`: the variable to edit (followed whenever the host changes it), AI assistance and how editors open. */
export type VariablesPageProps = { code?: string; assistTransport?: AssistTransport; presentation?: 'inline' | 'overlay' };

export function VariablesPage({ code, assistTransport, presentation = 'overlay' }: VariablesPageProps) {
  const overlay = presentation === 'overlay';
  const decision = useDecision();
  const { session } = decision;
  const { host } = session;
  const client = useDecisionClient('VariablesPage');
  const transport = assistTransport ?? decision.assistTransport;
  const nav = useDecisionNav();
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.definitions });
  const [selectedCode, setSelectedCode] = useState<string | undefined>(code);
  const [creating, setCreating] = useState(false);
  // Saves finish after the user may have opened another variable; only the editor still open is closed.
  const editing = useRef<{ selectedCode?: string; creating: boolean }>({ creating: false });
  useEffect(() => { editing.current = { selectedCode, creating }; }, [selectedCode, creating]);
  const [viewCode, setViewCode] = useState<string>();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<VariableKind | undefined>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [deleteError, setDeleteError] = useState('');
  // The editor portals its save bar into the Dialog footer so it never overlaps the scrolling body.
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { setSelectedCode(code); if (code) setCreating(false); }, [code]);

  const list = useQuery({ queryKey: queryKeys.variableList({ page, pageSize, q, kind }), queryFn: ({ signal }) => client.variables.list({ page, pageSize, q, kind }, signal) });
  // The editor copies the record once, so it never starts from a cached copy: its own key is dropped on close.
  const record = useQuery({ queryKey: queryKeys.variableEdit(selectedCode ?? ''), queryFn: ({ signal }) => client.variables.get(selectedCode!, signal), enabled: Boolean(selectedCode), gcTime: 0 });
  const viewRecord = useQuery({ queryKey: queryKeys.variable(viewCode ?? ''), queryFn: ({ signal }) => client.variables.get(viewCode!, signal), enabled: Boolean(viewCode) });
  const newDefinition = useMemo<VariableDefinition>(() => withKind({ version: 1, code: '', name: '', description: '' }, 'aggregate', createVariableDrafts(host, def => session.defaultMaxLag(def)).aggregate), [host, session]);

  const open = (next?: string) => { setCreating(false); setSelectedCode(next); nav?.variable(next); };
  const startCreate = () => { setSelectedCode(undefined); setCreating(true); };
  // A save in flight keeps the editor open, so its outcome is never lost. / 保存进行中时编辑器不关闭。
  const saving = useIsMutating({ mutationKey: mutationKeys.saveVariable }) > 0;
  const closeEditor = () => { if (saving) return; const wasRecord = Boolean(selectedCode); setCreating(false); setSelectedCode(undefined); if (wasRecord) nav?.variable(); };
  const save = async (definition: VariableDefinition) => {
    const target = creating ? undefined : selectedCode;
    // An update carries the version it was edited from, so a concurrent change is rejected instead of overwritten.
    if (target) await client.variables.update(target, definition, record.data?.updatedAt);
    else await client.variables.create(definition);
    await Promise.all([invalidate(), queryClient.invalidateQueries({ queryKey: queryKeys.variables })]);
    const current = editing.current;
    if (target ? current.selectedCode === target : current.creating) { const wasRecord = Boolean(target); setCreating(false); setSelectedCode(undefined); if (wasRecord) nav?.variable(); }
  };
  const remove = async (row: VariableRow) => {
    setDeleteError('');
    await client.variables.remove(row.code);
    await Promise.all([invalidate(), queryClient.invalidateQueries({ queryKey: queryKeys.variables })]);
  };
  const columns: TableColumn<VariableRow>[] = [
    { key: 'name', title: '名称', dataIndex: 'name', minWidth: 160, ellipsis: true, render: cell => <CellLink onClick={() => overlay ? setViewCode(cell.row.code) : open(cell.row.code)}>{cell.row.name}</CellLink> },
    { key: 'code', title: '编码', dataIndex: 'code', width: 180, ellipsis: true },
    { key: 'kind', title: '种类', dataIndex: 'kind', width: 100, render: cell => KIND_LABELS[cell.row.kind].label },
    { key: 'outputTypes', title: '输出类型', dataIndex: 'outputTypes', width: 120, render: cell => cell.row.outputTypes.map(dataTypeLabel).join(' / ') },
    { key: 'referencedBy', title: '引用数', dataIndex: 'referencedBy', width: 80, align: 'right' },
    { key: 'updatedBy', title: '更新人', dataIndex: 'updatedBy', width: 120, ellipsis: true },
    { key: 'updatedAt', title: '更新时间', dataIndex: 'updatedAt', width: 180, render: cell => formatHostDateTime(cell.row.updatedAt, host.timezone) },
  ];
  const actions: TableAction<VariableRow>[] = [
    ...(overlay ? [{ key: 'view', label: '查看', icon: <IconEyeOpened aria-hidden />, iconOnly: true as const, onClick: (row: VariableRow) => setViewCode(row.code) }] : []),
    { key: 'edit', label: '编辑', icon: <IconEdit aria-hidden />, iconOnly: true, onClick: row => open(row.code) },
    { key: 'delete', label: '删除', type: 'danger', icon: <IconDelete aria-hidden />, iconOnly: true, confirmTitle: '删除变量', confirm: row => `确定删除变量「${row.name}」（${row.code}）？`, onClick: remove },
  ];
  const listContent = <section aria-label="变量列表">
    {list.isError && <Notice type="danger"><span>{list.data ? '变量列表刷新失败，已保留上次结果：' : '变量列表加载失败：'}{list.error.message} <Button size="small" onClick={() => void list.refetch()}>重试</Button></span></Notice>}
    <DataCrudTable<VariableRow>
      columns={columns}
      rows={list.data?.items ?? []}
      rowKey="code"
      loading={list.isLoading}
      empty={list.isError && !list.data ? '变量列表加载失败，请重试' : '暂无变量'}
      actions={actions}
      onActionError={error => setDeleteError(error instanceof Error ? error.message : String(error))}
      toolbarStart={<Button size="small" theme="solid" type="primary" icon={<IconPlus aria-hidden />} onClick={startCreate}>新建变量</Button>}
      onRefresh={async () => { await list.refetch(); }}
      keyword={q}
      searchPlaceholder="搜索名称或编码"
      onKeywordChange={value => { setQ(value); setPage(1); }}
      filters={[{ key: 'kind', type: 'select', label: '种类', placeholder: '全部种类', options: VARIABLE_KINDS.map(value => ({ value, label: KIND_LABELS[value].label })) }]}
      filterValues={kind ? { kind } : {}}
      onFilterValuesChange={values => { setKind(values.kind as VariableKind | undefined); setPage(1); }}
      notice={deleteError ? <div className="axc-decision-notice"><Notice type="danger">{deleteError}</Notice></div> : undefined}
      pagination={{ total: list.data?.total ?? 0, currentPage: page, pageSize, showSizeChanger: true, pageSizeOpts: [10, 20, 50, 100], onPageChange: setPage, onPageSizeChange: (size: number) => { setPageSize(size); setPage(1); } }}
    />
  </section>;
  if (!overlay && (selectedCode || creating)) return <>
    <Button size="small" onClick={closeEditor}>返回变量列表</Button>
    {creating ? <VariableEditor key="new" initialValue={newDefinition} mode="create" onSave={save} onCancel={closeEditor} assistTransport={transport} />
      : record.isLoading ? <p role="status">正在加载变量…</p>
      : record.isError ? <Notice type="danger"><span>变量加载失败：{record.error.message} <Button size="small" onClick={() => void record.refetch()}>重试</Button></span></Notice>
      : record.data ? <VariableEditor key={selectedCode} initialValue={record.data.definition} mode="edit" onSave={save} onCancel={closeEditor} assistTransport={transport} /> : null}
  </>;

  const viewed = viewRecord.data?.definition;
  const dependencies = viewed ? session.variableDependencies(viewed, { replaces: viewed.code }) : null;
  const dependencyText = (key: 'events' | 'fields' | 'variables') => dependencies?.ok ? dependencies.value[key].join('、') || '无' : '暂无法计算，请刷新后重试';
  return <>{listContent}
    {overlay && <Dialog open={Boolean(selectedCode) || creating} title={creating ? '新建变量' : '编辑变量'} width="large" footer={<div ref={setFooterSlot} className="axc-dialog-footer-slot" />} onClose={closeEditor}>
      {creating ? <VariableEditor key="new" initialValue={newDefinition} mode="create" onSave={save} onCancel={closeEditor} assistTransport={transport} footerSlot={footerSlot} /> : record.isLoading ? <p role="status">正在加载变量…</p> : record.isError ? <Notice type="danger"><span>变量加载失败：{record.error.message} <Button size="small" onClick={() => void record.refetch()}>重试</Button></span></Notice> : record.data ? <VariableEditor key={selectedCode} initialValue={record.data.definition} mode="edit" onSave={save} onCancel={closeEditor} assistTransport={transport} footerSlot={footerSlot} /> : null}
    </Dialog>}
    {overlay && <Drawer open={Boolean(viewCode)} title="查看变量" subtitle={viewCode} size="large" onClose={() => setViewCode(undefined)}>
      {viewRecord.isLoading && <p role="status">正在加载变量…</p>}
      {viewRecord.isError && <Notice type="danger"><span>变量加载失败：{viewRecord.error.message} <Button size="small" onClick={() => void viewRecord.refetch()}>重试</Button></span></Notice>}
      {viewed && <><Descriptions column={2} data={[
        { key: '编码', value: viewed.code }, { key: '名称', value: viewed.name }, { key: '种类', value: KIND_LABELS[viewed.kind].label },
        { key: '事件', value: dependencyText('events') }, { key: '字段', value: dependencyText('fields') },
        { key: '变量', value: dependencyText('variables') }, { key: '更新人', value: viewRecord.data?.updatedBy }, { key: '更新时间', value: viewRecord.data ? formatHostDateTime(viewRecord.data.updatedAt, host.timezone) : '' },
      ]} /><ReadonlyJson value={viewed} label="变量定义 JSON" /></>}
    </Drawer>}
  </>;
}
