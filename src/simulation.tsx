import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { IconPlay } from '@douyinfe/semi-icons';
import { Button, Card, Collapse, Input, Select, Switch, Tag } from '@douyinfe/semi-ui';
import type { HostCatalog, JsonObject, JsonValue, SimulationInput, VariableDefinition } from './core/protocol';
import { okSnapshotBody, sampleValue, snapshotMayBeEmpty, trendUsesSeries } from './core/engine-rules';
import { formatIssue } from './core/issues';
import type { EngineSession } from './core/session';
import { useDecision, useDecisionClient, useIssueMessages } from './provider';
import { queryKeys } from './query-keys';
import { useRun } from './components/requests';
import { EventRecordForm } from './components/event-field';
import { ErrorMessage, FieldRow, JsonValueEditor, Notice } from './components/common';
import { TraceViewer } from './components/trace-viewer';
import { formatHostDateTime } from './core/time';
import '@axclogo/uikit/condition/styles.css';

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
function initialRecord(host: HostCatalog, eventCode: string): JsonObject {
  return Object.fromEntries((host.events[eventCode]?.fields ?? []).map(field => [field, sampleValue({ type: host.fields[field]?.dataType ?? 'string', options: host.fields[field]?.options })]));
}
/** Hand-edited snapshots whose watermark is empty follow the decision time, like unedited ones. */
function fillWatermarks(snapshots: Record<string, JsonObject>, decidedAt: string): Record<string, JsonObject> {
  return Object.fromEntries(Object.entries(snapshots).map(([code, snapshot]) => [code, snapshot.watermark === '' ? { ...snapshot, watermark: decidedAt } : snapshot]));
}
const pick = (snapshot: JsonObject, keys: string[]): JsonObject => Object.fromEntries(keys.map(key => [key, snapshot[key] ?? null]));
const asObject = (value: JsonValue): JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};

/** One source variable's snapshot, as the engine expects it; `fresh` is its empty snapshot. */
function SnapshotEditor({ code, def, value, onChange, host, fresh }: { code: string; def: VariableDefinition; value: JsonObject; onChange: (value: JsonObject) => void; host: HostCatalog; fresh: () => JsonObject }) {
  const patch = (next: JsonObject) => onChange({ ...value, ...next });
  const okBody = () => { const empty = fresh(); return empty.status === 'none' ? { ...empty, ...okSnapshotBody(def) } : empty; };
  return <Collapse.Panel header={`${code} · ${def.name}`} itemKey={code}>
    <Notice>仅手填 aggregate / trend / lookup 快照；表达式和脚本由引擎递归计算。watermark 留空时取决策时刻，可按数据实际进度修改。</Notice>
    {def.kind === 'lookup' ? <>
      <FieldRow label="状态"><Select size="small" aria-label={`${code} 状态`} value={String(value.status ?? 'none')} optionList={[{ value: 'none', label: 'none（未命中）' }, { value: 'ok', label: 'ok' }, { value: 'failed', label: 'failed' }]} onChange={status => onChange(status === 'none' ? { status } : status === 'failed' ? { status, reason: 'unavailable' } : { status: 'ok', value: value.value ?? fresh().value })} /></FieldRow>
      {value.status === 'ok' && <JsonValueEditor label={`${code} 值`} value={value.value} onChange={next => patch({ value: next })} />}
    </> : <>
      <FieldRow label="状态"><Select size="small" aria-label={`${code} 状态`} value={String(value.status ?? 'ok')} optionList={[{ value: 'ok', label: 'ok' }, ...(snapshotMayBeEmpty(def) ? [{ value: 'none', label: 'none（窗口内还没有数据）' }] : []), { value: 'failed', label: 'failed' }]} onChange={status => {
        const keep = { watermark: value.watermark ?? '', definitionHash: value.definitionHash ?? '' };
        onChange(status === 'none' ? { ...keep, status } : status === 'failed' ? { ...keep, status, reason: 'unavailable' } : { ...okBody(), ...keep });
      }} /></FieldRow>
      <FieldRow label="watermark" hint={`${host.timezone}，RFC 3339`}><Input size="small" aria-label={`${code} watermark`} value={String(value.watermark ?? '')} onChange={watermark => patch({ watermark })} /></FieldRow>
      {value.status === 'ok' && (def.kind === 'aggregate'
        ? def.spec.function === 'avg'
          ? <JsonValueEditor label={`${code} 求和与计数`} value={pick(value, ['sum', 'count'])} onChange={next => patch(asObject(next))} />
          : <JsonValueEditor label={`${code} 原始值`} value={value.value} onChange={next => patch({ value: next })} />
        : def.kind === 'trend' && <JsonValueEditor label={`${code} 原始序列`} value={pick(value, trendUsesSeries(def.spec.algorithm) ? ['series'] : ['current', 'previous'])} onChange={next => patch(asObject(next))} />)}
      {value.status === 'ok' && <div className="axc-inline"><span>includesCurrent</span><Switch aria-label={`${code} includesCurrent`} checked={value.includesCurrent === true} onChange={checked => patch({ includesCurrent: checked })} /></div>}
      <small>definitionHash：<code>{String(value.definitionHash)}</code></small>
    </>}
  </Collapse.Panel>;
}

type Params = { eventCode: string; record: JsonObject; decidedAt: string; manualSnapshots: boolean; snapshots: Record<string, JsonObject>; includeDraft: boolean; pluginMode: SimulationInput['pluginMode'] };
/**
 * The request for `params`. Only the snapshots the user edited are sent; the host fills the others from its plan.
 * Edited snapshots carry watermarks, so the run pins the decision time they were filled with.
 * 只发送用户改过的快照，其余由宿主按计划补齐；手填快照带水位，因此固定使用填入时的决策时刻。
 */
function simulationInput(params: Params): SimulationInput {
  const { eventCode, record, decidedAt, manualSnapshots, snapshots, includeDraft, pluginMode } = params;
  if (!manualSnapshots || !Object.keys(snapshots).length) return { eventCode, eventRecord: record, ...(decidedAt ? { decidedAt } : {}), includeDraft, pluginMode };
  const at = decidedAt || new Date().toISOString();
  return { eventCode, eventRecord: record, snapshotVariables: fillWatermarks(snapshots, at), decidedAt: at, includeDraft, pluginMode };
}

/** Props of `SimulationPage`: `eventCode` preselects an event on open and whenever the host changes it; the user may still pick another. */
export type SimulationPageProps = { eventCode?: string };
export function SimulationPage({ eventCode: requestedEvent }: SimulationPageProps = {}) {
  const { session } = useDecision();
  const { host, definitions } = session;
  const client = useDecisionClient('SimulationPage');
  const messages = useIssueMessages();
  const firstEvent = requestedEvent && host.events[requestedEvent] ? requestedEvent : Object.keys(host.events)[0] ?? '';
  const [params, setParams] = useState<Params>(() => ({ eventCode: firstEvent, record: initialRecord(host, firstEvent), decidedAt: '', manualSnapshots: false, snapshots: {}, includeDraft: true, pluginMode: 'asConfigured' }));
  const [inputError, setInputError] = useState<string | null>(null);
  // A run belongs to the parameters and definitions it was started with; any change abandons it (and cancels its request).
  const [submitted, setSubmitted] = useState<{ basis: Params; session: EngineSession; run: number } | null>(null);
  const update = (patch: Partial<Params>) => { setParams(previous => ({ ...previous, ...patch })); setInputError(null); };
  const changeEvent = (eventCode: string) => update({ eventCode, record: initialRecord(host, eventCode), snapshots: {} });
  const lastRequested = useRef(requestedEvent);
  useEffect(() => {
    if (requestedEvent === lastRequested.current) return;
    lastRequested.current = requestedEvent;
    if (requestedEvent && host.events[requestedEvent]) changeEvent(requestedEvent);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the host's requested event only.
  }, [requestedEvent, host]);
  const changeTime = (decidedAt: string) => setParams(previous => ({
    ...previous, decidedAt,
    snapshots: Object.fromEntries(Object.entries(previous.snapshots).map(([code, snapshot]) => [code, snapshot.watermark === previous.decidedAt ? { ...snapshot, watermark: decidedAt } : snapshot])),
  }));

  const strategies = useQuery({ queryKey: queryKeys.eventStrategies(params.eventCode), queryFn: ({ signal }) => client.strategies.definitions({ event: params.eventCode }, signal), enabled: Boolean(params.eventCode) });
  const sources = useMemo(() => strategies.data
    ? session.sourceVariables(strategies.data.filter(strategy => strategy.status === 'trial' || strategy.status === 'online' || (params.includeDraft && strategy.status === 'draft')))
    : null, [strategies.data, params.includeDraft, session]);
  const sourceCodes = sources?.ok ? sources.value : [];

  const live = submitted !== null && submitted.basis === params && submitted.session === session;
  const run = useRun((input: SimulationInput, signal: AbortSignal) => client.simulation.run(input, signal));
  const { abandon } = run;
  useEffect(() => { if (submitted && !live) { abandon(); setSubmitted(null); } }, [submitted, live, abandon]);
  const busy = run.isPending;
  const start = () => {
    if (run.running()) return;
    if (!params.eventCode) { setInputError('请先选择事件。'); return; }
    if (params.decidedAt && (!RFC3339.test(params.decidedAt) || Number.isNaN(Date.parse(params.decidedAt)))) { setInputError('决策时刻必须是带时区的 RFC 3339 时间。'); return; }
    setInputError(null);
    setSubmitted(previous => ({ basis: params, session, run: (previous?.run ?? 0) + 1 }));
    run.mutate(simulationInput(params));
  };
  const result = live && run.data ? run.data : null;

  return <div className="axc-page">
    <Notice>快照只用于重放 aggregate / trend / lookup 外部数据状态；决策仍由服务端引擎执行。</Notice>
    <Card title="模拟参数"><div className="axc-form-grid">
      <FieldRow label="事件" required><Select size="small" aria-label="模拟事件" style={{ width: '100%' }} value={params.eventCode} optionList={Object.entries(host.events).map(([code, event]) => ({ value: code, label: `${event.label}（${code}）` }))} onChange={code => changeEvent(String(code))} /></FieldRow>
      <FieldRow label="决策时刻" hint="可选，RFC 3339；留空由宿主取当前时间"><Input size="small" aria-label="决策时刻" placeholder="留空由宿主取当前时间" value={params.decidedAt} onChange={changeTime} /></FieldRow>
      <FieldRow label="插件模式"><Select size="small" aria-label="插件模式" style={{ width: '100%' }} value={params.pluginMode} optionList={[{ value: 'asConfigured', label: '按策略配置' }, { value: 'allLazy', label: '全部惰性' }, { value: 'allEager', label: '全部 eager' }]} onChange={mode => update({ pluginMode: mode as SimulationInput['pluginMode'] })} /></FieldRow>
      <FieldRow label="包含草稿"><Switch size="small" aria-label="包含草稿" checked={params.includeDraft} onChange={includeDraft => update({ includeDraft })} /></FieldRow>
    </div></Card>
    <Card title="事件字段"><EventRecordForm host={host} eventCode={params.eventCode} value={params.record} markMissing onChange={record => setParams(previous => ({ ...previous, record }))} /></Card>
    <Card title="变量取值" headerExtraContent={<label className="axc-inline"><span>手填变量快照</span><Switch size="small" aria-label="手填变量快照" checked={params.manualSnapshots} onChange={manualSnapshots => update({ manualSnapshots })} /></label>}>
      <p className="axc-muted axc-card-text">默认由宿主按真实链路取值；手填仅影响 aggregate / trend / lookup，表达式和脚本仍由引擎计算。</p>
      {params.manualSnapshots && <>
        <p>当前参与策略的外部变量：{sourceCodes.length} 个</p>
        {!sourceCodes.length && <p>当前事件没有外部变量依赖。</p>}
        <Collapse>{sourceCodes.map(code => {
          const def = definitions.find(item => item.code === code)!;
          const fresh = () => session.emptySnapshots([code], params.decidedAt)[code];
          return <SnapshotEditor key={code} code={code} def={def} host={host} fresh={fresh} value={params.snapshots[code] ?? fresh()} onChange={value => setParams(previous => ({ ...previous, snapshots: { ...previous.snapshots, [code]: value } }))} />;
        })}</Collapse>
      </>}
    </Card>
    <ErrorMessage error={strategies.error} />
    {sources && !sources.ok && <Notice type="danger">{formatIssue(sources.issue, messages)}</Notice>}
    {inputError && <Notice type="danger">{inputError}</Notice>}
    {live && run.isError && <Notice type="danger">{run.error instanceof Error ? run.error.message : String(run.error)}</Notice>}
    <div className="axc-actions"><Button size="small" theme="solid" type="primary" icon={<IconPlay aria-hidden />} onClick={start} loading={busy} disabled={!params.eventCode || busy}>运行模拟</Button>{busy && <Button size="small" onClick={() => { abandon(); setSubmitted(null); }}>取消等待</Button>}<span className="axc-hint">取消等待会断开 HTTP；是否停止宿主执行取决于宿主实现，参考宿主支持取消。</span></div>
    {result && submitted && <section className="axc-sim-result" aria-label="模拟结果"><div className="axc-inline"><Tag size="small" color="green">模拟完成</Tag><span>运行 #{submitted.run}</span><span>事件：{result.eventCode}</span><span>决策时间：{formatHostDateTime(result.result.decidedAt, host.timezone)}</span><span>{result.result.eventId}</span></div><TraceViewer detail={result} /></section>}
  </div>;
}

export { EventRecordForm } from './components/event-field';
