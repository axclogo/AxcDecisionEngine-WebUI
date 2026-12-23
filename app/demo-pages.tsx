import { isValidElement, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button, Card, Checkbox, CheckboxGroup, Descriptions, Empty, Input, Select, Tag } from '@douyinfe/semi-ui';
import { IconDelete, IconEdit, IconEyeOpened, IconPlus, IconSend } from '@douyinfe/semi-icons';
import { BaseTable, DataCrudTable, type TableAction, type TableColumn, type TablePagination } from '@axclogo/uikit/table';
import '@axclogo/uikit/table/styles.css';
import { Dialog } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/feedback/styles.css';
import { Drawer } from '@axclogo/uikit/drawer';
import '@axclogo/uikit/drawer/styles.css';
import type { DataType, Issue, StrategyRow, StrategyTrace, TraceDetail } from '../src/core';
import { formatIssue } from '../src/core/issues';
import { useDecision } from '../src/provider';
import { useDecisionNav } from '../src/nav';
import { decorateControl, ErrorTip, Notice } from '../src/components/common';
import { EventField, formatHostDateTime } from '../src/components/event-field';
import { TraceViewer } from '../src/components/trace-viewer';
import { demoErrorIssues, demoErrorMessage, type DemoApi, type DemoEventDefinition, type DemoFieldDefinition, type StrategyHit } from './demo-api';

const DATA_TYPES: Array<{ value: DataType; label: string }> = [
  { value: 'string', label: '字符串' }, { value: 'number', label: '数字' }, { value: 'boolean', label: '布尔' },
  { value: 'date', label: '日期' }, { value: 'datetime', label: '日期时间' }, { value: 'enum', label: '枚举' }, { value: 'array', label: '数组' },
];
const codePattern = /^[A-Za-z][A-Za-z0-9_-]*$/;
const errorText = demoErrorMessage;

function EditorField({ label, error, required, children }: { label: string; error?: string; required?: boolean; children: ReactNode }) {
  const id = useId();
  const labelId = `${id}-label`;
  const errorId = `${id}-error`;
  const control = isValidElement(children)
    ? decorateControl(children, Boolean(error), { id, 'aria-labelledby': labelId, 'aria-invalid': error ? true : undefined, 'aria-required': required || undefined, 'aria-describedby': error ? errorId : undefined })
    : children;
  return <div className="axc-field-row">
    <label id={labelId} className="axc-field-label" htmlFor={id}>{required && <span className="axc-decision-required" aria-hidden="true">*</span>}{label}</label>
    <div className="axc-field-control"><ErrorTip message={error} errorId={errorId}>{control}</ErrorTip></div>
  </div>;
}

function RetryError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <Notice type="danger"><span role="alert">{message} <Button size="small" onClick={onRetry}>重试</Button></span></Notice>;
}

function serverIssues(error: unknown): Issue[] {
  const issues = demoErrorIssues(error);
  return issues.length ? issues : error ? [{ code: 'inputField', path: [], params: { field: errorText(error) } }] : [];
}

function issueMessages(error: unknown): Record<string, string> {
  const messages: Record<string, string> = {};
  for (const issue of serverIssues(error)) messages[issue.path.join('.') || '_form'] = formatIssue(issue);
  return messages;
}

function pagination(total: number, page: number, pageSize: number, onChange: (page: number, pageSize: number) => void): TablePagination {
  return { total, currentPage: page, pageSize, showSizeChanger: true, pageSizeOpts: [10, 20, 50, 100], onPageChange: next => onChange(next, pageSize), onPageSizeChange: size => onChange(1, size) };
}

function NewButton({ children, disabled, onClick }: { children: ReactNode; disabled?: boolean; onClick: () => void }) {
  return <Button size="small" theme="solid" type="primary" icon={<IconPlus aria-hidden />} disabled={disabled} onClick={onClick}>{children}</Button>;
}

/** View, edit and delete actions shared by the catalog tables; delete asks in the standard Dialog. */
function catalogActions<Row extends { code: string; label: string }>(noun: string, view: (row: Row) => void, edit: (row: Row) => void, remove: (row: Row) => Promise<void>, disabled: boolean): TableAction<Row>[] {
  return [
    { key: 'view', label: '查看', icon: <IconEyeOpened aria-hidden />, iconOnly: true, onClick: view },
    { key: 'edit', label: '编辑', icon: <IconEdit aria-hidden />, iconOnly: true, onClick: edit },
    { key: 'delete', label: '删除', type: 'danger', icon: <IconDelete aria-hidden />, iconOnly: true, disabled, confirmTitle: `删除${noun}`, confirm: row => `确定删除${noun}「${row.label}」（${row.code}）？删除前会检查变量和策略引用。`, onClick: remove },
  ];
}

function useMounted() {
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return mounted;
}

export type FieldsPageProps = { api: DemoApi; onCatalogChanged: () => void };

export function FieldsPage({ api, onCatalogChanged }: FieldsPageProps) {
  const { host } = useDecision();
  const [rows, setRows] = useState<DemoFieldDefinition[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [editor, setEditor] = useState<{ original?: string } | null>(null);
  const [viewing, setViewing] = useState<DemoFieldDefinition | null>(null);
  const [draft, setDraft] = useState<DemoFieldDefinition>({ code: '', label: '', dataType: 'string' });
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const mounted = useMounted();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(undefined);
    api.fields.list(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setRows(result.items); setTotal(result.total);
    }).catch(reason => { if (!controller.signal.aborted) setError(errorText(reason)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, attempt]);

  const open = (field?: DemoFieldDefinition) => {
    setEditor(field ? { original: field.code } : {});
    setDraft(field ? { ...field, options: field.options ? [...field.options] : undefined } : { code: '', label: '', dataType: 'string' });
    setFieldErrors({}); setSaveError(undefined);
  };
  const validate = () => {
    const errors: Record<string, string> = {};
    if (!codePattern.test(draft.code.trim())) errors.code = '编码必须以字母开头，且只包含字母、数字、下划线或连字符';
    if (!draft.label.trim()) errors.label = '字段名称必填';
    if (draft.dataType === 'enum' && !(draft.options ?? []).some(option => option.trim())) errors.options = '枚举字段至少需要一个选项';
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };
  const save = async (): Promise<boolean> => {
    if (saveLock.current || !validate()) return false;
    saveLock.current = true; setSaving(true); setSaveError(undefined);
    const definition: DemoFieldDefinition = { code: draft.code.trim(), label: draft.label.trim(), dataType: draft.dataType, ...(draft.dataType === 'enum' ? { options: draft.options?.map(option => option.trim()).filter(Boolean) } : {}) };
    try {
      if (editor?.original) await api.fields.update(editor.original, definition);
      else await api.fields.create(definition);
      onCatalogChanged();
      if (mounted.current) { setPage(1); setAttempt(value => value + 1); }
      return true;
    } catch (reason) {
      if (mounted.current) { setSaveError(reason); const messages = issueMessages(reason); if (Object.keys(messages).length) setFieldErrors(messages); }
      return false;
    } finally { saveLock.current = false; if (mounted.current) setSaving(false); }
  };
  const remove = async (row: DemoFieldDefinition) => { await api.fields.remove(row.code); onCatalogChanged(); if (mounted.current) setAttempt(value => value + 1); };
  const columns: TableColumn<DemoFieldDefinition>[] = [
    { key: 'code', title: '编码', dataIndex: 'code', width: 180, ellipsis: true },
    { key: 'label', title: '名称', dataIndex: 'label', width: 160, ellipsis: true },
    { key: 'dataType', title: '数据类型', dataIndex: 'dataType', width: 110, render: cell => DATA_TYPES.find(type => type.value === cell.row.dataType)?.label ?? cell.row.dataType },
    { key: 'options', title: '枚举选项', dataIndex: 'options', width: 200, ellipsis: true, render: cell => cell.row.options?.join('、') || '—' },
    { key: 'usedBy', title: '引用事件', width: 200, ellipsis: true, render: cell => Object.values(host.events).filter(event => event.fields.includes(cell.row.code)).map(event => event.label).join('、') || '—' },
  ];
  const close = () => { setEditor(null); setSaveError(undefined); };
  return <section className="axc-page" aria-label="字段管理">
    <Dialog open={Boolean(editor)} title={editor?.original ? `编辑字段：${editor.original}` : '新建字段'} onClose={close} okText="保存字段" onOk={async () => (await save()) ? undefined : false} width="medium">
      <div className="axc-form-grid">
        <EditorField label="编码" required error={fieldErrors.code}><Input aria-label="字段编码" value={draft.code} onChange={value => setDraft(previous => ({ ...previous, code: value }))} disabled={Boolean(editor?.original)} /></EditorField>
        <EditorField label="名称" required error={fieldErrors.label}><Input aria-label="字段名称" value={draft.label} onChange={value => setDraft(previous => ({ ...previous, label: value }))} /></EditorField>
        <EditorField label="数据类型" required error={fieldErrors.dataType}><Select aria-label="字段数据类型" style={{ width: '100%' }} value={draft.dataType} optionList={DATA_TYPES} onChange={value => setDraft(previous => ({ ...previous, dataType: value as DataType }))} /></EditorField>
        {draft.dataType === 'enum' && <EditorField label="枚举选项" required error={fieldErrors.options}><Input aria-label="字段枚举选项" placeholder="多个选项用逗号分隔" value={(draft.options ?? []).join(', ')} onChange={value => setDraft(previous => ({ ...previous, options: value.split(',').map(option => option.trim()) }))} /></EditorField>}
      </div>
      {Boolean(saveError) && <RetryError message={fieldErrors._form ?? errorText(saveError)} onRetry={() => void save().then(ok => { if (ok) close(); })} />}
    </Dialog>
    {error && <RetryError message={`字段列表加载失败：${error}`} onRetry={() => setAttempt(value => value + 1)} />}
    <DataCrudTable<DemoFieldDefinition>
      columns={columns}
      rows={rows.slice((page - 1) * pageSize, page * pageSize)}
      rowKey="code"
      loading={loading}
      actions={catalogActions('字段', setViewing, open, remove, saving)}
      toolbarStart={<NewButton disabled={Boolean(editor)} onClick={() => open()}>新建字段</NewButton>}
      onRefresh={() => setAttempt(value => value + 1)}
      empty={error ? '字段列表加载失败，请重试' : <Empty description="暂无字段，请新建字段" />}
      pagination={pagination(total, page, pageSize, (next, size) => { setPage(next); setPageSize(size); })}
    />
    <Drawer open={Boolean(viewing)} title="查看字段" onClose={() => setViewing(null)} footer={<Button size="small" onClick={() => setViewing(null)}>关闭</Button>}>
      {viewing && <Descriptions data={[
        { key: '编码', value: viewing.code },
        { key: '名称', value: viewing.label },
        { key: '数据类型', value: DATA_TYPES.find(type => type.value === viewing.dataType)?.label ?? viewing.dataType },
        { key: '枚举选项', value: viewing.options?.join('、') || '—' },
      ]} />}
    </Drawer>
  </section>;
}

export type EventsPageProps = { api: DemoApi; onCatalogChanged: () => void };

export function EventsPage({ api, onCatalogChanged }: EventsPageProps) {
  const { host } = useDecision();
  const [rows, setRows] = useState<DemoEventDefinition[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [editor, setEditor] = useState<{ original?: string } | null>(null);
  const [viewing, setViewing] = useState<DemoEventDefinition | null>(null);
  const [draft, setDraft] = useState<DemoEventDefinition>({ code: '', label: '', fields: [] });
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const mounted = useMounted();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(undefined);
    api.events.list(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setRows(result.items); setTotal(result.total);
    }).catch(reason => { if (!controller.signal.aborted) setError(errorText(reason)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, attempt]);

  const open = (event?: DemoEventDefinition) => {
    setEditor(event ? { original: event.code } : {});
    setDraft(event ? { ...event, fields: [...event.fields] } : { code: '', label: '', fields: [] });
    setFieldErrors({}); setSaveError(undefined);
  };
  const validate = () => {
    const errors: Record<string, string> = {};
    if (!codePattern.test(draft.code.trim())) errors.code = '编码必须以字母开头，且只包含字母、数字、下划线或连字符';
    if (!draft.label.trim()) errors.label = '事件名称必填';
    if (!draft.fields.length) errors.fields = '请至少选择一个字段';
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };
  const save = async (): Promise<boolean> => {
    if (saveLock.current || !validate()) return false;
    saveLock.current = true; setSaving(true); setSaveError(undefined);
    const definition = { code: draft.code.trim(), label: draft.label.trim(), fields: draft.fields };
    try {
      if (editor?.original) await api.events.update(editor.original, definition);
      else await api.events.create(definition);
      onCatalogChanged();
      if (mounted.current) { setPage(1); setAttempt(value => value + 1); }
      return true;
    } catch (reason) {
      if (mounted.current) { setSaveError(reason); const messages = issueMessages(reason); if (Object.keys(messages).length) setFieldErrors(messages); }
      return false;
    } finally { saveLock.current = false; if (mounted.current) setSaving(false); }
  };
  const remove = async (row: DemoEventDefinition) => { await api.events.remove(row.code); onCatalogChanged(); if (mounted.current) setAttempt(value => value + 1); };
  const columns: TableColumn<DemoEventDefinition>[] = [
    { key: 'code', title: '编码', dataIndex: 'code', width: 180, ellipsis: true },
    { key: 'label', title: '名称', dataIndex: 'label', width: 160, ellipsis: true },
    { key: 'fields', title: '字段', dataIndex: 'fields', width: 360, ellipsis: true, render: cell => cell.row.fields.map(field => host.fields[field]?.label ?? field).join('、') || '—' },
  ];
  const close = () => { setEditor(null); setSaveError(undefined); };
  return <section className="axc-page" aria-label="事件管理">
    <Dialog open={Boolean(editor)} title={editor?.original ? `编辑事件：${editor.original}` : '新建事件'} onClose={close} okText="保存事件" onOk={async () => (await save()) ? undefined : false} width="medium">
      <div className="axc-form-grid">
        <EditorField label="编码" required error={fieldErrors.code}><Input aria-label="事件编码" value={draft.code} onChange={value => setDraft(previous => ({ ...previous, code: value }))} disabled={Boolean(editor?.original)} /></EditorField>
        <EditorField label="名称" required error={fieldErrors.label}><Input aria-label="事件名称" value={draft.label} onChange={value => setDraft(previous => ({ ...previous, label: value }))} /></EditorField>
      </div>
      <EditorField label="字段" required error={fieldErrors.fields}><CheckboxGroup className="axc-checkbox-list" aria-label="事件字段多选" value={draft.fields} onChange={value => setDraft(previous => ({ ...previous, fields: value as string[] }))}>{Object.entries(host.fields).map(([code, field]) => <Checkbox key={code} value={code} aria-label={`${field.label}（${code}）`}>{field.label}（{code}）</Checkbox>)}</CheckboxGroup></EditorField>
      {Boolean(saveError) && <RetryError message={fieldErrors._form ?? errorText(saveError)} onRetry={() => void save().then(ok => { if (ok) close(); })} />}
    </Dialog>
    {error && <RetryError message={`事件列表加载失败：${error}`} onRetry={() => setAttempt(value => value + 1)} />}
    <DataCrudTable<DemoEventDefinition>
      columns={columns}
      rows={rows.slice((page - 1) * pageSize, page * pageSize)}
      rowKey="code"
      loading={loading}
      actions={catalogActions('事件', setViewing, open, remove, saving)}
      toolbarStart={<NewButton disabled={Boolean(editor)} onClick={() => open()}>新建事件</NewButton>}
      onRefresh={() => setAttempt(value => value + 1)}
      empty={error ? '事件列表加载失败，请重试' : <Empty description="暂无事件，请新建事件" />}
      pagination={pagination(total, page, pageSize, (next, size) => { setPage(next); setPageSize(size); })}
    />
    <Drawer open={Boolean(viewing)} title="查看事件" onClose={() => setViewing(null)} footer={<Button size="small" onClick={() => setViewing(null)}>关闭</Button>}>
      {viewing && <Descriptions data={[
        { key: '编码', value: viewing.code },
        { key: '名称', value: viewing.label },
        { key: '字段', value: viewing.fields.map(code => `${host.fields[code]?.label ?? code}（${code}）`).join('、') || '—' },
      ]} />}
    </Drawer>
  </section>;
}

const conclusions: Record<StrategyTrace['conclusion'], { label: string; color: 'green' | 'blue' | 'grey' | 'red' | 'orange' }> = {
  hit: { label: '命中', color: 'green' }, trialHit: { label: '试运行命中', color: 'blue' }, miss: { label: '未命中', color: 'grey' }, error: { label: '错误', color: 'red' }, skipped: { label: '跳过', color: 'orange' },
};
const branchText = (branch: StrategyHit['branch']) => branch === null ? '无' : branch === 'else' ? 'Else' : `分支 ${branch + 1}`;

export type StrategyHitsPageProps = { api: DemoApi; initialCode?: string };

export function StrategyHitsPage({ api, initialCode }: StrategyHitsPageProps) {
  const strategyLabelId = useId();
  const { client, host } = useDecision();
  const [strategies, setStrategies] = useState<StrategyRow[]>([]);
  const [strategyLoading, setStrategyLoading] = useState(true);
  const [strategyError, setStrategyError] = useState<string>();
  const [strategyAttempt, setStrategyAttempt] = useState(0);
  const [code, setCode] = useState<string | undefined>(initialCode);
  const [rows, setRows] = useState<StrategyHit[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [eventId, setEventId] = useState<string>();
  const [detail, setDetail] = useState<TraceDetail>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string>();
  const [detailAttempt, setDetailAttempt] = useState(0);
  const detailController = useRef<AbortController | null>(null);

  useEffect(() => () => detailController.current?.abort(), []);

  useEffect(() => {
    if (!eventId) return;
    const controller = new AbortController();
    detailController.current = controller;
    setDetail(undefined); setDetailError(undefined); setDetailLoading(true);
    client.trace.detail(eventId, controller.signal).then(next => {
      if (!controller.signal.aborted) setDetail(next);
    }).catch(reason => {
      if (!controller.signal.aborted) setDetailError(errorText(reason));
    }).finally(() => {
      if (!controller.signal.aborted) setDetailLoading(false);
    });
    return () => {
      controller.abort();
      if (detailController.current === controller) detailController.current = null;
    };
  }, [client, eventId, detailAttempt]);

  useEffect(() => {
    const controller = new AbortController();
    setStrategyLoading(true); setStrategyError(undefined);
    const load = async () => {
      const all: StrategyRow[] = [];
      for (let nextPage = 1; ; nextPage += 1) {
        const result = await client.strategies.list({ page: nextPage, pageSize: 100 }, controller.signal);
        if (controller.signal.aborted) return;
        all.push(...result.items);
        if (result.items.length < 100 || all.length >= result.total) break;
      }
      if (!controller.signal.aborted) setStrategies(all);
    };
    load().catch(reason => { if (!controller.signal.aborted) setStrategyError(errorText(reason)); })
      .finally(() => { if (!controller.signal.aborted) setStrategyLoading(false); });
    return () => controller.abort();
  }, [client, strategyAttempt]);

  useEffect(() => {
    if (!code) { setRows([]); setTotal(0); setLoaded(false); setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true); setError(undefined);
    api.hits(code, { page, pageSize }, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setRows(result.items); setTotal(result.total); setLoaded(true);
    }).catch(reason => { if (!controller.signal.aborted) { setLoaded(false); setError(errorText(reason)); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, code, page, pageSize, attempt]);

  const columns: TableColumn<StrategyHit>[] = [
    { key: 'eventId', title: '事件 ID', dataIndex: 'eventId', width: 220, ellipsis: true, render: cell => <Button size="small" theme="borderless" type="primary" onClick={() => { setDetail(undefined); setDetailError(undefined); setEventId(cell.row.eventId); }}>{cell.row.eventId}</Button> },
    { key: 'eventCode', title: '事件', dataIndex: 'eventCode', width: 120, render: cell => host.events[cell.row.eventCode]?.label ?? cell.row.eventCode },
    { key: 'decidedAt', title: '决策时间', dataIndex: 'decidedAt', width: 180, render: cell => formatHostDateTime(cell.row.decidedAt, host.timezone) },
    { key: 'conclusion', title: '结论', dataIndex: 'conclusion', width: 100, render: cell => <Tag size="small" color={conclusions[cell.row.conclusion].color}>{conclusions[cell.row.conclusion].label}</Tag> },
    { key: 'decision', title: '决策', dataIndex: 'decision', width: 120, render: cell => cell.row.decision ? host.decisionLevels.find(level => level.id === cell.row.decision)?.label ?? cell.row.decision : '无' },
    { key: 'branch', title: '分支', dataIndex: 'branch', width: 90, render: cell => branchText(cell.row.branch) },
    { key: 'labels', title: '标签', dataIndex: 'outputs', width: 200, ellipsis: true, render: cell => cell.row.outputs?.labels.join('、') || '无' },
  ];
  const strategyFilter = <div className="axc-labelled"><span id={strategyLabelId} className="axc-visually-hidden">选择策略</span><Select size="small" filter style={{ width: '100%' }} aria-labelledby={strategyLabelId} placeholder="请选择策略" value={code} loading={strategyLoading} showClear optionList={strategies.map(strategy => ({ value: strategy.code, label: `${strategy.name}（${strategy.code}）` }))} onChange={value => { setCode(value as string | undefined); setPage(1); }} /></div>;
  return <section className="axc-page" aria-label="策略命中日志">
    {strategyError && <RetryError message={`策略列表加载失败：${strategyError}`} onRetry={() => setStrategyAttempt(value => value + 1)} />}
    {error && <RetryError message={`命中日志加载失败：${error}`} onRetry={() => setAttempt(value => value + 1)} />}
    {strategyLoading && <span className="axc-visually-hidden" role="status">正在加载策略…</span>}
    {loading && <span className="axc-visually-hidden" role="status">正在加载命中日志…</span>}
    <DataCrudTable<StrategyHit>
      columns={columns}
      rows={code ? rows : []}
      rowKey="eventId"
      loading={loading}
      filters={[{ key: 'strategy', type: 'custom', label: '策略', render: () => strategyFilter }]}
      onResetFilters={() => { setCode(undefined); setPage(1); }}
      onRefresh={code ? () => setAttempt(value => value + 1) : undefined}
      empty={!code ? <Empty description="请选择策略后查询命中日志" /> : error ? '命中日志加载失败，请重试' : loaded ? <Empty description="该策略暂无命中日志" /> : '暂无命中日志'}
      pagination={code ? pagination(total, page, pageSize, (next, size) => { setPage(next); setPageSize(size); }) : undefined}
    />
    <Drawer open={Boolean(eventId)} title={`查看回溯：${eventId ?? ''}`} onClose={() => { detailController.current?.abort(); setEventId(undefined); setDetailLoading(false); }} footer={detailLoading ? <Button size="small" onClick={() => { detailController.current?.abort(); setEventId(undefined); setDetailLoading(false); }}>取消等待</Button> : detailError ? <Button size="small" onClick={() => setDetailAttempt(value => value + 1)}>重试</Button> : <Button size="small" onClick={() => setEventId(undefined)}>关闭</Button>}>
      {detailLoading && <p role="status">正在加载回溯…</p>}
      {detailError && <RetryError message={`回溯加载失败：${detailError}`} onRetry={() => setDetailAttempt(value => value + 1)} />}
      {detail && <TraceViewer detail={detail} />}
    </Drawer>
  </section>;
}

export type RealtimePageProps = { api: DemoApi };

export function RealtimePage({ api }: RealtimePageProps) {
  const { host } = useDecision();
  const nav = useDecisionNav();
  const [events, setEvents] = useState<DemoEventDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [eventCode, setEventCode] = useState<string>();
  const [record, setRecord] = useState<Record<string, unknown>>({});
  const [includeDraft, setIncludeDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string>();
  const [result, setResult] = useState<TraceDetail>();
  const controller = useRef<AbortController | null>(null);
  const submitLock = useRef(false);

  useEffect(() => {
    const request = new AbortController();
    setLoading(true); setError(undefined);
    api.events.list(request.signal).then(list => {
      if (request.signal.aborted) return;
      setEvents(list.items);
      setEventCode(current => current && list.items.some(event => event.code === current) ? current : list.items[0]?.code);
    }).catch(reason => { if (!request.signal.aborted) setError(errorText(reason)); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [api, attempt]);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    controller.current?.abort(); controller.current = null; submitLock.current = false; setSubmitting(false);
    setRecord({}); setResult(undefined); setSubmitError(undefined);
  }, [eventCode]);

  const fillSample = () => {
    if (!eventCode) return;
    const sample: Record<string, unknown> = {};
    for (const code of host.events[eventCode]?.fields ?? []) {
      const field = host.fields[code];
      if (!field) { sample[code] = `${code}-sample`; continue; }
      switch (field.dataType) {
        case 'number': sample[code] = code === 'amount' ? 1680 : 128; break;
        case 'boolean': sample[code] = true; break;
        case 'enum': sample[code] = field.options?.[0] ?? ''; break;
        case 'date': sample[code] = new Date().toISOString().slice(0, 10); break;
        case 'datetime': sample[code] = new Date().toISOString(); break;
        case 'array': sample[code] = ['sample']; break;
        default: sample[code] = code === 'user' ? 'u-demo' : `${code}-sample`;
      }
    }
    setRecord(sample);
  };
  const submit = async () => {
    if (!eventCode || submitLock.current) return;
    submitLock.current = true; setSubmitting(true); setSubmitError(undefined); setResult(undefined);
    const request = new AbortController(); controller.current = request;
    try { const trace = await api.ingest({ eventCode, eventRecord: record, includeDraft }, request.signal); if (!request.signal.aborted) setResult(trace); }
    catch (reason) { if (!request.signal.aborted) setSubmitError(errorText(reason)); }
    finally { if (!request.signal.aborted) { submitLock.current = false; setSubmitting(false); controller.current = null; } }
  };
  const cancel = () => { controller.current?.abort(); controller.current = null; submitLock.current = false; setSubmitting(false); };
  const strategyColumns: TableColumn<StrategyTrace>[] = [
    { key: 'code', title: '策略', dataIndex: 'code' },
    { key: 'conclusion', title: '结论', dataIndex: 'conclusion', render: cell => <Tag size="small" color={conclusions[cell.row.conclusion].color}>{conclusions[cell.row.conclusion].label}</Tag> },
    { key: 'decision', title: '决策', dataIndex: 'outputs', render: cell => cell.row.outputs?.decision ?? '无' },
    { key: 'labels', title: '标签', dataIndex: 'outputs', render: cell => cell.row.outputs?.labels.join('、') || '无' },
    { key: 'branch', title: '分支', dataIndex: 'branch', render: cell => branchText(cell.row.branch) },
  ];
  const fields = eventCode ? host.events[eventCode]?.fields ?? [] : [];
  const decision = result ? !result.result.hit ? '未命中' : result.result.decision ? host.decisionLevels.find(level => level.id === result.result.decision)?.label ?? result.result.decision : '命中（无决策等级）' : '';
  return <section className="axc-page" aria-label="实时接入">
    {error && <RetryError message={`事件列表加载失败：${error}`} onRetry={() => setAttempt(value => value + 1)} />}
    {loading && <p role="status" className="axc-muted">正在加载事件…</p>}
    {!loading && !error && events.length === 0 && <Empty description="暂无事件，请先在事件管理中创建" />}
    {events.length > 0 && <Card title="发送事件" headerExtraContent={<Checkbox aria-label="包含草稿策略" checked={includeDraft} onChange={event => setIncludeDraft(Boolean(event.target.checked))}>包含草稿策略</Checkbox>}>
      <div className="axc-form-grid">
        <EditorField label="事件" required><Select aria-label="实时接入事件" style={{ width: '100%' }} value={eventCode} optionList={events.map(event => ({ value: event.code, label: `${event.label}（${event.code}）` }))} onChange={value => setEventCode(value as string)} /></EditorField>
        {fields.map(code => <EventField key={code} field={code} host={host} value={record[code]} onChange={value => setRecord(previous => ({ ...previous, [code]: value }))} />)}
      </div>
      {submitError && <Notice type="danger"><span role="alert">{submitError}</span></Notice>}
      <div className="axc-form-actions"><Button size="small" theme="solid" type="primary" icon={<IconSend aria-hidden />} loading={submitting} disabled={!eventCode || submitting} onClick={() => void submit()}>提交事件</Button><Button size="small" disabled={submitting} onClick={fillSample}>填充样例</Button>{submitting && <Button size="small" onClick={cancel}>取消等待</Button>}</div>
    </Card>}
    {result && <Card title="实时接入结果" headerExtraContent={nav ? <Button size="small" theme="borderless" type="primary" onClick={() => nav.trace(result.eventId)}>打开完整回溯</Button> : undefined}>
      <Descriptions row size="small" data={[
        { key: '事件 ID', value: result.eventId }, { key: '事件', value: result.eventCode },
        { key: '决策时间', value: formatHostDateTime(result.result.decidedAt, host.timezone) },
        { key: '命中', value: <Tag size="small" color={result.result.hit ? 'green' : 'grey'}>{result.result.hit ? '命中' : '未命中'}</Tag> },
        { key: '决策', value: decision },
        { key: '标签', value: result.result.labels.length ? result.result.labels.map(label => <Tag key={label} size="small" color="indigo">{label}</Tag>) : '无' },
      ]} />
      <BaseTable rows={result.result.strategies} rowKey="code" columns={strategyColumns} empty="没有策略执行轨迹" />
    </Card>}
  </section>;
}
