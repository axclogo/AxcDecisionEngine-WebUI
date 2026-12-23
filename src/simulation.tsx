import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { IconPlay } from '@douyinfe/semi-icons';
import { Button, Card, Collapse, Input, Select, Switch, Tag } from '@douyinfe/semi-ui';
import type { AggregateSpec, DecisionEngine, HostCatalog, SimulationInput, TraceDetail, TrendSpec, VariableDefinition, VariableDependencies } from './core/protocol';
import { providerOutputType, seriesPointCount, zeroValue } from './core/variable';
import { useDecision } from './provider';
import { useDecisionNav } from './nav';
import { EventField } from './components/event-field';
import { ErrorMessage, FieldRow, JsonValueEditor, Notice } from './components/common';
import { TraceViewer } from './components/trace-viewer';
import { formatHostDateTime } from './components/event-field';
import '@axclogo/uikit/condition/styles.css';

const LazyTraceEventsPage = lazy(() => import('./trace').then(module => ({ default: module.TraceEventsPage })));

export type SourceSnapshot = Record<string, unknown>;

/** 从事件字段递归解析外部变量快照；表达式与脚本始终由引擎计算，不生成快照。
 * Resolves source-variable snapshots recursively; expressions and scripts are always computed by the engine. */
export function snapshotVariableCodes(definitions: VariableDefinition[], engine: DecisionEngine, host: HostCatalog, eventCode: string, roots?: string[]): string[] {
  const byCode = new Map(definitions.map(def => [def.code, def]));
  const found = new Set<string>();
  const visited = new Set<string>();
  const visit = (code: string) => {
    if (visited.has(code)) return;
    visited.add(code);
    const def = byCode.get(code);
    if (!def) return;
    if (['aggregate', 'trend', 'lookup'].includes(def.kind)) found.add(code);
    const dependencies: VariableDependencies = engine.variableDependencies(def, host, definitions);
    dependencies.variables.forEach(visit);
  };
  if (roots) { roots.forEach(visit); return [...found].sort(); }
  definitions.forEach(def => {
    if (!['aggregate', 'trend', 'lookup'].includes(def.kind)) return;
    const deps = engine.variableDependencies(def, host, definitions);
    if (deps.events.includes(eventCode)) visit(def.code);
  });
  return [...found];
}

export function createSourceSnapshots(definitions: VariableDefinition[], engine: DecisionEngine, host: HostCatalog, codes: string[], decidedAt: string): Record<string, SourceSnapshot> {
  return Object.fromEntries(codes.map(code => {
    const def = definitions.find(item => item.code === code) as VariableDefinition;
    const base = { definitionHash: engine.definitionHash(def), watermark: decidedAt };
    if (def.kind === 'lookup') return [code, { status: 'ok', value: zeroValue(providerOutputType(host, def.spec.provider, def.spec.config)) }];
    if (def.kind === 'aggregate') {
      const spec = def.spec as AggregateSpec;
      const target = spec.target ? host.fields[spec.target]?.dataType : 'number';
      const value = spec.function === 'count' || spec.function === 'sum' || spec.function === 'distinct' ? 0 : spec.function === 'top_n' ? [] : zeroValue(target);
      return [code, { ...base, status: 'ok', value, includesCurrent: false }];
    }
    const spec = def.spec as TrendSpec;
    return [code, { ...base, status: 'ok', includesCurrent: false, ...(spec.algorithm === 'mom' || spec.algorithm === 'yoy' ? { current: 0, previous: 0 } : { series: Array.from({ length: seriesPointCount(spec) }, () => 0) }) }];
  }));
}

function initialRecord(host: HostCatalog, eventCode: string): Record<string, unknown> {
  return Object.fromEntries((host.events[eventCode]?.fields ?? []).map(field => [field, zeroValue(host.fields[field]?.dataType ?? 'string')]));
}

function SnapshotEditor({ code, def, value, onChange, host }: { code: string; def: VariableDefinition; value: SourceSnapshot; onChange: (value: SourceSnapshot) => void; host: HostCatalog }) {
  const patch = (next: Record<string, unknown>) => onChange({ ...value, ...next });
  return <Collapse.Panel header={`${code} · ${def.name}`} itemKey={code}>
    <Notice>仅手填 aggregate / trend / lookup 快照；表达式和脚本由引擎递归计算。watermark 默认取决策时刻，可按数据实际进度修改。</Notice>
    {def.kind === 'lookup' ? <>
      <FieldRow label="状态"><Select aria-label={`${code} 状态`} value={String(value.status ?? 'none')} optionList={[{ value: 'none', label: 'none（未命中）' }, { value: 'ok', label: 'ok' }, { value: 'failed', label: 'failed' }]} onChange={status => patch({ status, ...(status === 'none' ? { value: undefined, reason: undefined } : status === 'failed' ? { reason: 'unavailable' } : { reason: undefined }) })} /></FieldRow>
      {value.status === 'ok' && <JsonValueEditor label={`${code} 值`} value={value.value ?? zeroValue(providerOutputType(host, (def.spec as { provider: string }).provider, (def.spec as { config: Record<string, string> }).config))} onChange={next => patch({ value: next })} />}
    </> : <>
      <FieldRow label="状态"><Select aria-label={`${code} 状态`} value={String(value.status ?? 'ok')} optionList={[{ value: 'ok', label: 'ok' }, ...(def.kind === 'aggregate' && def.spec.function === 'last' ? [{ value: 'none', label: 'none（仅 last）' }] : []), { value: 'failed', label: 'failed' }]} onChange={status => patch({ status, ...(status === 'none' ? { value: undefined, reason: undefined } : status === 'failed' ? { reason: 'unavailable' } : { reason: undefined }) })} /></FieldRow>
      <FieldRow label="watermark" hint={`${host.timezone}，RFC 3339`}><Input aria-label={`${code} watermark`} value={String(value.watermark ?? '')} onChange={watermark => patch({ watermark })} /></FieldRow>
      {def.kind === 'aggregate' ? <JsonValueEditor label={`${code} 原始值`} value={value.value} onChange={next => patch({ value: next })} /> : (() => {
        const spec = def.spec as TrendSpec;
        return <JsonValueEditor label={`${code} 原始序列`} value={spec.algorithm === 'mom' || spec.algorithm === 'yoy' ? { current: value.current, previous: value.previous } : { series: value.series }} onChange={next => patch((next ?? {}) as Record<string, unknown>)} />;
      })()}
      <div className="axc-inline"><span>includesCurrent</span><Switch aria-label={`${code} includesCurrent`} checked={value.includesCurrent === true} onChange={checked => patch({ includesCurrent: checked })} /></div>
      <small>definitionHash：<code>{String(value.definitionHash)}</code></small>
    </>}
  </Collapse.Panel>;
}

export function SimulationPage({ eventCode: initialEventCode }: { eventCode?: string } = {}) {
  const { client, engine, host, definitions } = useDecision();
  const nav = useDecisionNav();
  const [eventCode, setEventCode] = useState(() => initialEventCode && host.events[initialEventCode] ? initialEventCode : Object.keys(host.events)[0] ?? '');
  const [record, setRecord] = useState<Record<string, unknown>>(() => initialRecord(host, initialEventCode && host.events[initialEventCode] ? initialEventCode : Object.keys(host.events)[0] ?? ''));
  const [decidedAt, setDecidedAt] = useState('');
  const [manualSnapshots, setManualSnapshots] = useState(false);
  const [snapshots, setSnapshots] = useState<Record<string, SourceSnapshot>>({});
  const [includeDraft, setIncludeDraft] = useState(true);
  const [pluginMode, setPluginMode] = useState<SimulationInput['pluginMode']>('asConfigured');
  const [result, setResult] = useState<{ detail: TraceDetail; eventCode: string; decidedAt: string; sequence: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const runPending = useRef(false);
  const runSequence = useRef(0);
  const runController = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const [page, setPage] = useState<'simulation' | 'trace'>('simulation');
  const strategies = useQuery({ queryKey: ['axc-decision', 'simulation-strategies', eventCode], queryFn: async ({ signal }) => {
    const rows = [];
    for (let page = 1; ; page++) {
      const result = await client.strategies.list({ page, pageSize: 100, event: eventCode }, signal);
      rows.push(...result.items);
      if (rows.length >= result.total || !result.items.length) break;
    }
    return Promise.all(rows.map(row => client.strategies.get(row.code, signal)));
  } });
  const sourceVariables = useQuery({
    queryKey: ['axc-decision', 'simulation-variables', eventCode, includeDraft, definitions],
    queryFn: () => {
      const rows = (strategies.data ?? []).filter(row => row.strategy.status === 'trial' || row.strategy.status === 'online' || (includeDraft && row.strategy.status === 'draft'));
      const roots = rows.flatMap(row => engine.strategyDependencies(row.strategy, host, definitions).variables);
      return roots.length ? snapshotVariableCodes(definitions, engine, host, eventCode, roots) : [];
    },
    enabled: strategies.isSuccess,
  });
  const sourceCodes = sourceVariables.data ?? [];

  const invalidateRun = useCallback(() => {
    runSequence.current += 1;
    runController.current?.abort();
    runController.current = null;
    runPending.current = false;
    setResult(null); setError(null); setBusy(false);
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      runSequence.current += 1;
      runController.current?.abort();
      runPending.current = false;
    };
  }, []);
  useEffect(() => {
    invalidateRun();
  }, [invalidateRun, eventCode, record, decidedAt, manualSnapshots, snapshots, includeDraft, pluginMode, definitions]);
  useEffect(() => {
    if (initialEventCode && host.events[initialEventCode] && initialEventCode !== eventCode) {
      setEventCode(initialEventCode); setRecord(initialRecord(host, initialEventCode)); setSnapshots({});
    }
  }, [initialEventCode, host, eventCode]);
  const changeEvent = (code: string) => {
    invalidateRun();
    setEventCode(code); setRecord(initialRecord(host, code)); setSnapshots({});
  };
  const changeTime = (value: string) => {
    invalidateRun();
    setDecidedAt(value);
    const oldTime = decidedAt;
    setSnapshots(previous => Object.fromEntries(Object.entries(previous).map(([code, snapshot]) => [code, { ...snapshot, watermark: snapshot.watermark === oldTime ? value : snapshot.watermark }])));
  };

  const run = async () => {
    if (runPending.current) return;
    if (!eventCode) { setError('请先选择事件。'); return; }
    if (decidedAt && (!/^\d{4}-\d{2}-\d{2}T/.test(decidedAt) || Number.isNaN(Date.parse(decidedAt)))) { setError('决策时刻必须是带时区的 RFC 3339 时间。'); return; }
    const id = ++runSequence.current;
    const controller = new AbortController();
    runController.current = controller;
    runPending.current = true;
    setBusy(true); setError(null); setResult(null);
    try {
      const snapshotTime = decidedAt || new Date().toISOString();
      const snapshotVariables = { ...createSourceSnapshots(definitions, engine, host, sourceCodes, snapshotTime), ...snapshots };
      const detail = await client.simulation.run({ eventCode, eventRecord: record, ...(manualSnapshots ? { snapshotVariables } : {}), ...(decidedAt ? { decidedAt } : {}), includeDraft, pluginMode }, controller.signal);
      if (!mounted.current || id !== runSequence.current || controller.signal.aborted) return;
      setResult({ detail, eventCode, decidedAt: detail.result.decidedAt, sequence: id });
    } catch (reason) {
      if (mounted.current && id === runSequence.current && !controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : String(reason)); setResult(null);
      }
    } finally {
      if (id === runSequence.current) {
        runPending.current = false; runController.current = null;
        if (mounted.current) setBusy(false);
      }
    }
  };

  if (!nav && page === 'trace') return <div className="axc-page"><div><Button size="small" onClick={() => setPage('simulation')}>返回事件模拟</Button></div><Suspense fallback={<p role="status">正在加载回溯页面…</p>}><LazyTraceEventsPage /></Suspense></div>;
  return <div className="axc-page">
    {!nav && <div className="axc-inline" role="group" aria-label="页面切换"><Button size="small" theme={page === 'simulation' ? 'solid' : 'light'} type={page === 'simulation' ? 'primary' : 'tertiary'} onClick={() => setPage('simulation')}>事件模拟</Button><Button size="small" theme={page === 'trace' ? 'solid' : 'light'} type={page === 'trace' ? 'primary' : 'tertiary'} onClick={() => setPage('trace')}>事件回溯</Button></div>}
    <Notice>快照只用于重放 aggregate / trend / lookup 外部数据状态；决策仍由服务端引擎执行。</Notice>
    <Card title="模拟参数"><div className="axc-form-grid">
      <FieldRow label="事件" required><Select aria-label="模拟事件" style={{ width: '100%' }} value={eventCode} optionList={Object.entries(host.events).map(([code, event]) => ({ value: code, label: `${event.label}（${code}）` }))} onChange={code => changeEvent(String(code))} /></FieldRow>
      <FieldRow label="决策时刻" hint="可选，RFC 3339；留空由宿主取当前时间"><Input aria-label="决策时刻" placeholder="留空由宿主取当前时间" value={decidedAt} onChange={changeTime} /></FieldRow>
      <FieldRow label="插件模式"><Select aria-label="插件模式" style={{ width: '100%' }} value={pluginMode} optionList={[{ value: 'asConfigured', label: '按策略配置' }, { value: 'allLazy', label: '全部惰性' }, { value: 'allEager', label: '全部 eager' }]} onChange={mode => { invalidateRun(); setPluginMode(mode as SimulationInput['pluginMode']); }} /></FieldRow>
      <FieldRow label="包含草稿"><Switch size="small" aria-label="包含草稿" checked={includeDraft} onChange={checked => { invalidateRun(); setIncludeDraft(checked); }} /></FieldRow>
    </div></Card>
    <Card title="事件字段"><div className="axc-form-grid">{(host.events[eventCode]?.fields ?? []).map(field => <EventField key={field} host={host} field={field} label={host.fields[field]?.label ?? field} value={record[field]} invalid={record[field] === undefined || record[field] === null} onChange={value => { invalidateRun(); setRecord(previous => ({ ...previous, [field]: value })); }} />)}</div></Card>
    <Card title="变量取值" headerExtraContent={<label className="axc-inline"><span>手填变量快照</span><Switch size="small" aria-label="手填变量快照" checked={manualSnapshots} onChange={checked => { invalidateRun(); setManualSnapshots(checked); }} /></label>}>
      <p className="axc-muted axc-card-text">默认由宿主按真实链路取值；手填仅影响 aggregate / trend / lookup，表达式和脚本仍由引擎计算。</p>
      {manualSnapshots && <>
      <p>当前参与策略的外部变量：{sourceCodes.length} 个</p>
      {!sourceCodes.length && <p>当前事件没有外部变量依赖。</p>}
      <Collapse>{sourceCodes.map(code => {
        const def = definitions.find(item => item.code === code) as VariableDefinition;
        return <SnapshotEditor key={`${code}-${definitions.length}`} code={code} def={def} host={host} value={snapshots[code] ?? createSourceSnapshots(definitions, engine, host, [code], decidedAt || new Date().toISOString())[code]} onChange={value => { invalidateRun(); setSnapshots(previous => ({ ...previous, [code]: value })); }} />;
      })}</Collapse>
      </>}
    </Card>
    <ErrorMessage error={strategies.error ?? sourceVariables.error} />
    {error && <Notice type="danger">{error}</Notice>}
    <div className="axc-actions"><Button size="small" theme="solid" type="primary" icon={<IconPlay aria-hidden />} onClick={() => void run()} loading={busy} disabled={!eventCode || busy}>运行模拟</Button>{busy && <Button size="small" onClick={invalidateRun}>取消等待</Button>}<span className="axc-hint">取消等待会断开 HTTP；是否停止宿主执行取决于宿主实现，参考宿主支持取消。</span></div>
    {result && <section className="axc-sim-result" aria-label="模拟结果"><div className="axc-inline"><Tag size="small" color="green">模拟完成</Tag><span>运行 #{result.sequence}</span><span>事件：{result.eventCode}</span><span>决策时间：{formatHostDateTime(result.decidedAt, host.timezone)}</span><span>{result.detail.result.eventId}</span></div><TraceViewer detail={result.detail} host={host} /></section>}
  </div>;
}

export default SimulationPage;
