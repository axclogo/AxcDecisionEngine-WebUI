import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Descriptions } from '@douyinfe/semi-ui';
import { IconDelete, IconEdit, IconEyeOpened, IconPlus } from '@douyinfe/semi-icons';
import { DataCrudTable, type TableAction, type TableColumn } from '@axclogo/uikit/table';
import { Dialog } from '@axclogo/uikit/feedback';
import { Drawer } from '@axclogo/uikit/drawer';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import type { AssistTransport } from '@axclogo/uikit/condition';
import type { VariableDefinition, VariableKind, VariableRow } from '../core/protocol';
import { createVariableDrafts, KIND_LABELS } from '../core/variable';
import { useDecision, useInvalidateDefinitions } from '../provider';
import { useDecisionNav } from '../nav';
import { Notice, ReadonlyJson } from '../components/common';
import { VariableEditor, type VariableEditorProps } from './VariableEditor';
import '@axclogo/uikit/table/styles.css';

export type VariablesPageProps = { code?: string; assistTransport?: AssistTransport; presentation?: 'inline' | 'overlay' };

export function VariablesPage({ code, assistTransport, presentation = 'inline' }: VariablesPageProps) {
  const overlay = presentation === 'overlay';
  const decision = useDecision() as ReturnType<typeof useDecision> & { assistTransport?: AssistTransport };
  const { client, engine, host } = decision;
  const transport = assistTransport ?? decision.assistTransport;
  const nav = useDecisionNav();
  const invalidate = useInvalidateDefinitions();
  const queryClient = useQueryClient();
  const [selectedCode, setSelectedCode] = useState<string | undefined>(code);
  const [viewCode, setViewCode] = useState<string>();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<VariableKind | undefined>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [deleteError, setDeleteError] = useState('');
  useEffect(() => { setSelectedCode(code); }, [code]);

  const list = useQuery({ queryKey: ['axc-decision', 'variables', 'list', { page, pageSize, q, kind }], queryFn: ({ signal }) => client.variables.list({ page, pageSize, q, kind }, signal) });
  const record = useQuery({ queryKey: ['axc-decision', 'variables', selectedCode], queryFn: ({ signal }) => client.variables.get(selectedCode!, signal), enabled: Boolean(selectedCode && selectedCode !== 'new') });
  const viewRecord = useQuery({ queryKey: ['axc-decision', 'variables', 'view', viewCode], queryFn: ({ signal }) => client.variables.get(viewCode!, signal), enabled: Boolean(viewCode) });
  const newDefinition = useMemo<VariableDefinition>(() => {
    const drafts = createVariableDrafts(host, engine.defaultMaxLag);
    return { version: 1, code: '', name: '', description: '', kind: 'aggregate', spec: drafts.aggregate as import('../core/protocol').AggregateSpec };
  }, [host, engine]);

  const open = (next?: string) => { if (nav) nav.variable(next); else setSelectedCode(next); };
  const closeEditor = () => { setSelectedCode(undefined); nav?.variable(); };
  const save = async (definition: VariableDefinition, signal?: AbortSignal) => {
    if (selectedCode === 'new') await client.variables.create(definition, signal);
    else if (selectedCode) await client.variables.update(selectedCode, definition, signal);
    await invalidate();
    await list.refetch();
    await queryClient.invalidateQueries({ queryKey: ['axc-decision', 'variables', selectedCode] });
    open(undefined);
  };
  const remove = async (row: VariableRow) => {
    setDeleteError('');
    await client.variables.remove(row.code);
    await invalidate(); await list.refetch(); await queryClient.invalidateQueries({ queryKey: ['axc-decision', 'variables', 'list'] });
  };
  const columns: TableColumn<VariableRow>[] = [
    { key: 'name', title: '名称', dataIndex: 'name', width: 180, ellipsis: true, render: cell => <Button size="small" theme="borderless" type="primary" onClick={() => overlay ? setViewCode(cell.row.code) : open(cell.row.code)}>{cell.row.name}</Button> },
    { key: 'code', title: '编码', dataIndex: 'code', width: 180, ellipsis: true },
    { key: 'kind', title: '种类', dataIndex: 'kind', width: 100, render: cell => KIND_LABELS[cell.row.kind].label },
    { key: 'outputType', title: '输出类型', dataIndex: 'outputType', width: 100 },
    { key: 'referencedBy', title: '引用数', dataIndex: 'referencedBy', width: 80, align: 'right' },
    { key: 'updatedBy', title: '更新人', dataIndex: 'updatedBy', width: 120, ellipsis: true },
    { key: 'updatedAt', title: '更新时间', dataIndex: 'updatedAt', width: 180, render: cell => formatTime(cell.row.updatedAt, host.timezone) },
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
      toolbarStart={<Button size="small" theme="solid" type="primary" icon={<IconPlus aria-hidden />} onClick={() => open('new')}>新建变量</Button>}
      onRefresh={async () => { await list.refetch(); }}
      keyword={q}
      searchPlaceholder="搜索名称或编码"
      onKeywordChange={value => { setQ(value); setPage(1); }}
      filters={[{ key: 'kind', type: 'select', label: '种类', placeholder: '全部种类', options: (Object.keys(KIND_LABELS) as VariableKind[]).map(value => ({ value, label: KIND_LABELS[value].label })) }]}
      filterValues={kind ? { kind } : {}}
      onFilterValuesChange={values => { setKind(values.kind as VariableKind | undefined); setPage(1); }}
      notice={deleteError ? <div className="axc-decision-notice"><Notice type="danger">{deleteError}</Notice></div> : undefined}
      pagination={{ total: list.data?.total ?? 0, currentPage: page, pageSize, showSizeChanger: true, pageSizeOpts: [10, 20, 50, 100], onPageChange: setPage, onPageSizeChange: (size: number) => { setPageSize(size); setPage(1); } }}
    />
  </section>;
  if (!overlay && selectedCode) {
    if (selectedCode === 'new') return <ControlledEditor key="new" initial={newDefinition} mode="create" onSave={save} assistTransport={transport} />;
    if (record.isLoading) return <p role="status">正在加载变量…</p>;
    if (record.isError) return <Notice type="danger"><span>变量加载失败：{record.error.message} <Button size="small" onClick={() => void record.refetch()}>重试</Button></span></Notice>;
    if (record.data) return <ControlledEditor key={selectedCode} initial={record.data.definition} mode="edit" onSave={save} assistTransport={transport} />;
    return null;
  }

  const viewed = viewRecord.data?.definition;
  const dependencies = viewed ? engine.variableDependencies(viewed, host, decision.definitions.filter(item => item.code !== viewed.code)) : null;
  return <>{listContent}
    {overlay && <Dialog open={Boolean(selectedCode)} title={selectedCode === 'new' ? '新建变量' : '编辑变量'} width="large" footer={null} onClose={closeEditor}>
      {selectedCode === 'new' ? <ControlledEditor key="new" initial={newDefinition} mode="create" onSave={save} onCancel={closeEditor} assistTransport={transport} /> : record.isLoading ? <p role="status">正在加载变量…</p> : record.isError ? <Notice type="danger"><span>变量加载失败：{record.error.message} <Button size="small" onClick={() => void record.refetch()}>重试</Button></span></Notice> : record.data ? <ControlledEditor key={selectedCode} initial={record.data.definition} mode="edit" onSave={save} onCancel={closeEditor} assistTransport={transport} /> : null}
    </Dialog>}
    {overlay && <Drawer open={Boolean(viewCode)} title="查看变量" subtitle={viewCode} size="large" onClose={() => setViewCode(undefined)}>
      {viewRecord.isLoading && <p role="status">正在加载变量…</p>}
      {viewRecord.isError && <Notice type="danger"><span>变量加载失败：{viewRecord.error.message} <Button size="small" onClick={() => void viewRecord.refetch()}>重试</Button></span></Notice>}
      {viewed && <><Descriptions column={2} data={[
        { key: 'code', value: viewed.code }, { key: 'name', value: viewed.name }, { key: 'kind', value: KIND_LABELS[viewed.kind].label },
        { key: 'events', value: dependencies?.events.join('、') || '无' }, { key: 'fields', value: dependencies?.fields.join('、') || '无' },
        { key: 'variables', value: dependencies?.variables.join('、') || '无' }, { key: 'updatedBy', value: viewRecord.data?.updatedBy }, { key: 'updatedAt', value: viewRecord.data?.updatedAt },
      ]} /><ReadonlyJson value={viewed} label="变量定义 JSON" /></>}
    </Drawer>}
  </>;
}

function ControlledEditor({ initial, ...props }: Omit<VariableEditorProps, 'value' | 'onChange'> & { initial: VariableDefinition }) {
  const [value, setValue] = useState(initial);
  return <VariableEditor {...props} value={value} onChange={setValue} />;
}

function formatTime(value: string, timezone: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}`;
}
