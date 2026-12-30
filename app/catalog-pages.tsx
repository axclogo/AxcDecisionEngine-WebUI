import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Checkbox, CheckboxGroup, Descriptions, Empty, Input, Select } from '@douyinfe/semi-ui';
import { IconDelete, IconEdit, IconEyeOpened, IconPlus } from '@douyinfe/semi-icons';
import { DataCrudTable, type TableColumn } from '@axclogo/uikit/table';
import { Dialog } from '@axclogo/uikit/feedback';
import { Drawer } from '@axclogo/uikit/drawer';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import { DATA_TYPE_LABELS, type DataType, type HostCatalog } from '@axclogo/decision-workbench';
import { useDecision, useRefreshCatalog } from '@axclogo/decision-workbench/provider';
import type { DemoApi, DemoCatalogResource, DemoEventDefinition, DemoFieldDefinition } from './demo-api';
import { DemoError, DemoField, dialogErrors, errorText, pagination } from './demo-ui';

const DATA_TYPES = (Object.keys(DATA_TYPE_LABELS) as DataType[]).map(value => ({ value, label: DATA_TYPE_LABELS[value] }));

type Entry = { code: string; label: string };
type CatalogPageProps<T extends Entry> = {
  noun: string; resource: DemoCatalogResource<T>; queryKey: string; blank: () => T;
  columns: (host: HostCatalog) => TableColumn<T>[];
  /** The dialog's fields; `errors` holds the host's messages by field. */
  form: (draft: T, change: (patch: Partial<T>) => void, errors: Record<string, string>, editing: boolean, host: HostCatalog) => ReactNode;
  formFields: readonly string[];
  details: (row: T, host: HostCatalog) => Array<{ key: string; value: ReactNode }>;
  /** Normalizes the draft into the definition sent to the host. */
  toDefinition: (draft: T) => T;
};

/**
 * One host-catalog resource (fields or events): list, view, create, edit and delete. The host validates every write
 * with the engine; its issues are shown on the dialog's fields. A successful write refreshes the SDK's catalog.
 * 宿主目录资源页：增删改查；写入由宿主用引擎校验，问题显示在对应字段上；成功后刷新 SDK 目录。
 */
function CatalogPage<T extends Entry>({ noun, resource, queryKey, blank, columns, form, formFields, details, toDefinition }: CatalogPageProps<T>) {
  const { host } = useDecision().session;
  const refreshCatalog = useRefreshCatalog();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [editor, setEditor] = useState<{ original?: string; draft: T } | null>(null);
  const [viewing, setViewing] = useState<T | null>(null);
  const list = useQuery({ queryKey: ['demo', queryKey], queryFn: ({ signal }) => resource.list(signal) });
  const changed = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ['demo', queryKey] }), refreshCatalog()]); };
  const save = useMutation({
    mutationFn: async ({ original, definition }: { original?: string; definition: T }) => { if (original) await resource.update(original, definition); else await resource.create(definition); },
    onSuccess: async () => { setEditor(null); setPage(1); await changed(); },
  });
  const remove = async (row: T) => { await resource.remove(row.code); await changed(); };
  const open = (row?: T) => { save.reset(); setEditor({ original: row?.code, draft: row ? structuredClone(row) : blank() }); };
  const errors = dialogErrors(save.error, formFields);
  const rows = list.data?.items ?? [];
  return <section className="axc-page" aria-label={`${noun}管理`}>
    <Dialog open={Boolean(editor)} title={editor?.original ? `编辑${noun}：${editor.original}` : `新建${noun}`} width="medium" okText={`保存${noun}`} onClose={() => setEditor(null)}
      onOk={async () => {
        if (!editor || save.isPending) return false;
        try { await save.mutateAsync({ original: editor.original, definition: toDefinition(editor.draft) }); } catch { return false; }
      }}>
      {editor && form(editor.draft, patch => { save.reset(); setEditor({ ...editor, draft: { ...editor.draft, ...patch } }); }, errors, Boolean(editor.original), host)}
      {errors._form && <DemoError message={errors._form} />}
    </Dialog>
    {list.isError && <DemoError message={`${noun}列表加载失败：${errorText(list.error)}`} onRetry={() => void list.refetch()} />}
    <DataCrudTable<T>
      columns={columns(host)}
      rows={rows.slice((page - 1) * pageSize, page * pageSize)}
      rowKey={row => row.code}
      loading={list.isLoading}
      actions={[
        { key: 'view', label: '查看', icon: <IconEyeOpened aria-hidden />, iconOnly: true, onClick: setViewing },
        { key: 'edit', label: '编辑', icon: <IconEdit aria-hidden />, iconOnly: true, onClick: row => open(row) },
        { key: 'delete', label: '删除', type: 'danger', icon: <IconDelete aria-hidden />, iconOnly: true, disabled: save.isPending, confirmTitle: `删除${noun}`, confirm: row => `确定删除${noun}「${row.label}」（${row.code}）？删除前会检查变量和策略引用。`, onClick: remove },
      ]}
      toolbarStart={<Button size="small" theme="solid" type="primary" icon={<IconPlus aria-hidden />} disabled={Boolean(editor)} onClick={() => open()}>新建{noun}</Button>}
      onRefresh={() => void list.refetch()}
      empty={list.isError ? `${noun}列表加载失败，请重试` : <Empty description={`暂无${noun}，请新建${noun}`} />}
      pagination={pagination(list.data?.total ?? 0, page, pageSize, (next, size) => { setPage(next); setPageSize(size); })}
    />
    <Drawer open={Boolean(viewing)} title={`查看${noun}`} onClose={() => setViewing(null)} footer={<Button size="small" onClick={() => setViewing(null)}>关闭</Button>}>
      {viewing && <Descriptions data={details(viewing, host)} />}
    </Drawer>
  </section>;
}

const dataTypeLabel = (type: DataType) => DATA_TYPE_LABELS[type] ?? type;
const usedBy = (host: HostCatalog, field: string) => Object.values(host.events).filter(event => event.fields.includes(field)).map(event => event.label).join('、') || '—';

export function FieldsPage({ api }: { api: DemoApi }) {
  return <CatalogPage<DemoFieldDefinition>
    noun="字段" resource={api.fields} queryKey="fields" formFields={['code', 'label', 'dataType', 'options']}
    blank={() => ({ code: '', label: '', dataType: 'string' })}
    toDefinition={draft => ({ code: draft.code.trim(), label: draft.label.trim(), dataType: draft.dataType, ...(draft.dataType === 'enum' ? { options: (draft.options ?? []).map(option => option.trim()).filter(Boolean) } : {}) })}
    columns={host => [
      { key: 'code', title: '编码', dataIndex: 'code', width: 180, ellipsis: true },
      { key: 'label', title: '名称', dataIndex: 'label', width: 160, ellipsis: true },
      { key: 'dataType', title: '数据类型', dataIndex: 'dataType', width: 110, render: cell => dataTypeLabel(cell.row.dataType) },
      { key: 'options', title: '枚举选项', dataIndex: 'options', width: 200, ellipsis: true, render: cell => cell.row.options?.join('、') || '—' },
      { key: 'usedBy', title: '引用事件', width: 200, ellipsis: true, render: cell => usedBy(host, cell.row.code) },
    ]}
    form={(draft, change, errors, editing) => <div className="axc-form-grid">
      <DemoField label="编码" required error={errors.code} hint="事件数据里的字段名，条件和变量通过它取值；保存后不能修改。"><Input aria-label="字段编码" placeholder="例如：amount" value={draft.code} disabled={editing} onChange={code => change({ code })} /></DemoField>
      <DemoField label="名称" required error={errors.label}><Input aria-label="字段名称" placeholder="例如：金额" value={draft.label} onChange={label => change({ label })} /></DemoField>
      <DemoField label="数据类型" required error={errors.dataType} hint="决定条件里能用哪些比较方式，例如数字可以比大小，枚举只能从选项里选。"><Select aria-label="字段数据类型" style={{ width: '100%' }} value={draft.dataType} optionList={DATA_TYPES} onChange={value => change({ dataType: value as DataType })} /></DemoField>
      {draft.dataType === 'enum' && <DemoField label="枚举选项" required error={errors.options} hint="多个选项用英文逗号分隔。"><Input aria-label="字段枚举选项" placeholder="例如：app, web, store" value={(draft.options ?? []).join(', ')} onChange={value => change({ options: value.split(',').map(option => option.trim()) })} /></DemoField>}
    </div>}
    details={(row, host) => [
      { key: '编码', value: row.code }, { key: '名称', value: row.label }, { key: '数据类型', value: dataTypeLabel(row.dataType) },
      { key: '枚举选项', value: row.options?.join('、') || '—' }, { key: '引用事件', value: usedBy(host, row.code) },
    ]}
  />;
}

export function EventsPage({ api }: { api: DemoApi }) {
  const fieldNames = (host: HostCatalog, fields: string[]) => fields.map(field => host.fields[field]?.label ?? field).join('、') || '—';
  return <CatalogPage<DemoEventDefinition>
    noun="事件" resource={api.events} queryKey="events" formFields={['code', 'label', 'fields']}
    blank={() => ({ code: '', label: '', fields: [] })}
    toDefinition={draft => ({ code: draft.code.trim(), label: draft.label.trim(), fields: draft.fields })}
    columns={host => [
      { key: 'code', title: '编码', dataIndex: 'code', width: 180, ellipsis: true },
      { key: 'label', title: '名称', dataIndex: 'label', width: 160, ellipsis: true },
      { key: 'fields', title: '字段', dataIndex: 'fields', width: 360, ellipsis: true, render: cell => fieldNames(host, cell.row.fields) },
    ]}
    form={(draft, change, errors, editing, host) => <>
      <div className="axc-form-grid">
        <DemoField label="编码" required error={errors.code} hint="接入事件时传入的事件编码，策略和变量按它关联事件；保存后不能修改。"><Input aria-label="事件编码" placeholder="例如：order" value={draft.code} disabled={editing} onChange={code => change({ code })} /></DemoField>
        <DemoField label="名称" required error={errors.label}><Input aria-label="事件名称" placeholder="例如：下单" value={draft.label} onChange={label => change({ label })} /></DemoField>
      </div>
      <DemoField label="字段" required error={errors.fields} hint="这个事件会携带哪些字段；策略条件和变量只能使用这里勾选的字段。"><CheckboxGroup className="axc-checkbox-list" aria-label="事件字段多选" value={draft.fields} onChange={fields => change({ fields: fields as string[] })}>{Object.entries(host.fields).map(([code, field]) => <Checkbox key={code} value={code} aria-label={`${field.label}（${code}）`}>{field.label}（{code}）</Checkbox>)}</CheckboxGroup></DemoField>
    </>}
    details={(row, host) => [
      { key: '编码', value: row.code }, { key: '名称', value: row.label },
      { key: '字段', value: row.fields.map(code => `${host.fields[code]?.label ?? code}（${code}）`).join('、') || '—' },
    ]}
  />;
}
