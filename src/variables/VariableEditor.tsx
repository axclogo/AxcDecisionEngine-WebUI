import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Descriptions, Tag, Typography } from '@douyinfe/semi-ui';
import type { AssistTransport } from '@axclogo/uikit/condition';
import type { AggregateSpec, DecisionEngine, ExpressionSpec, Issue, LogEntry, ScriptSpec, TestResult, TrendSpec, VariableDefinition, VariableKind } from '../core/protocol';
import { createVariableDrafts, formatDuration, KIND_LABELS, selectedChannel } from '../core/variable';
import { HttpError } from '../client';
import { useDecision } from '../provider';
import { FieldRow, Input, IssueList, Notice, ReadonlyJson } from '../components/common';
import { AggregateForm, ExpressionForm, KindTabs, LookupForm, ScriptForm, TestResults, TestsEditor, TrendForm } from '../components/variable-forms';
import { VariableAssist } from '../components/variable-assist';

export type VariableEditorProps = {
  value: VariableDefinition; onChange: (value: VariableDefinition) => void;
  mode: 'create' | 'edit'; onSave: (value: VariableDefinition, signal?: AbortSignal) => Promise<void>; saving?: boolean;
  /** 可选覆盖值；未传时使用 DecisionProvider 的 assistTransport。 / Optional override; falls back to DecisionProvider's assistTransport. */
  assistTransport?: AssistTransport;
  /** 弹窗模式下的取消入口；内联模式不传。 / Optional cancel action for dialog presentation. */
  onCancel?: () => void;
};

type Base = Omit<VariableDefinition, 'kind' | 'spec'>;
type Drafts = { [K in VariableKind]: Extract<VariableDefinition, { kind: K }>['spec'] };

function initialDrafts(value: VariableDefinition, host: Parameters<typeof createVariableDrafts>[0], defaultMaxLag: DecisionEngine['defaultMaxLag']): Drafts {
  const drafts = createVariableDrafts(host, defaultMaxLag) as Drafts;
  return withSpec(drafts, value.kind, value.spec);
}

function makeDefinition(base: Base, kind: VariableKind, spec: VariableDefinition['spec']): VariableDefinition {
  switch (kind) {
    case 'aggregate': return { ...base, kind, spec: spec as AggregateSpec };
    case 'trend': return { ...base, kind, spec: spec as TrendSpec };
    case 'lookup': return { ...base, kind, spec: spec as Extract<VariableDefinition, { kind: 'lookup' }>['spec'] };
    case 'expression': return { ...base, kind, spec: spec as ExpressionSpec };
    case 'script': return { ...base, kind, spec: spec as ScriptSpec };
  }
}

function withSpec(drafts: Drafts, kind: VariableKind, spec: VariableDefinition['spec']): Drafts {
  const next = { ...drafts };
  switch (kind) {
    case 'aggregate': next.aggregate = spec as AggregateSpec; break;
    case 'trend': next.trend = spec as TrendSpec; break;
    case 'lookup': next.lookup = spec as Extract<VariableDefinition, { kind: 'lookup' }>['spec']; break;
    case 'expression': next.expression = spec as ExpressionSpec; break;
    case 'script': next.script = spec as ScriptSpec; break;
  }
  return next;
}

function formatTime(value: string, timezone: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}`;
}

export function VariableEditor({ value, onChange, mode, onSave, saving = false, assistTransport, onCancel }: VariableEditorProps) {
  const { client, engine, host, definitions, assistTransport: contextTransport } = useDecision();
  const transport = assistTransport ?? contextTransport;
  const [snapshot] = useState(value);
  const [base, setBase] = useState<Base>(value);
  const [drafts, setDrafts] = useState<Drafts>(() => initialDrafts(value, host, engine.defaultMaxLag));
  const [kind, setKind] = useState<VariableKind>(value.kind);
  const [notices, setNotices] = useState<string[]>([]);
  const [serverIssues, setServerIssues] = useState<Issue[]>([]);
  const [error, setError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  const [passed, setPassed] = useState<Partial<Record<VariableKind, string>>>({});
  const [results, setResults] = useState<TestResult[]>([]);
  const [testing, setTesting] = useState(false);
  const [testDiscarded, setTestDiscarded] = useState(false);
  const [savingState, setSavingState] = useState(false);
  const savingPending = useRef(false);
  const saveController = useRef<AbortController | null>(null);
  const testPending = useRef(false);
  const mounted = useRef(true);
  const emitted = useRef(JSON.stringify(value));
  const testSequence = useRef(0);
  const testController = useRef<AbortController | null>(null);
  const busy = saving || savingState;
  const definition = useMemo(() => makeDefinition(base, kind, drafts[kind]), [base, kind, drafts]);
  const specText = JSON.stringify(definition.spec);
  const needsTests = kind === 'expression' || kind === 'script';
  const testsValid = !needsTests || passed[kind] === specText;
  const originalUnbounded = mode === 'edit' && snapshot.kind === 'aggregate' && snapshot.spec.window.type === 'unbounded';
  const formDisabled = busy || originalUnbounded;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; testController.current?.abort(); saveController.current?.abort(); };
  }, []);

  useEffect(() => {
    const incoming = JSON.stringify(value);
    if (incoming === emitted.current) return;
    emitted.current = incoming;
    setBase(value); setDrafts(initialDrafts(value, host, engine.defaultMaxLag)); setKind(value.kind);
    setPassed({}); setResults([]); setServerIssues([]); setError('');
    testSequence.current += 1;
    testController.current?.abort();
    if (testPending.current) setTestDiscarded(true);
  }, [value, host, engine]);

  const emit = (nextBase: Base, nextDrafts: Drafts, nextKind: VariableKind) => {
    const next = makeDefinition(nextBase, nextKind, nextDrafts[nextKind]);
    emitted.current = JSON.stringify(next);
    setBase(nextBase); setDrafts(nextDrafts); setKind(nextKind);
    setServerIssues([]); setError('');
    onChange(next);
  };
  const updateSpec = (nextSpec: VariableDefinition['spec']) => {
    testSequence.current += 1;
    testController.current?.abort();
    if (testPending.current) setTestDiscarded(true);
    setResults([]);
    const nextDrafts = withSpec(drafts, kind, nextSpec);
    const next = makeDefinition(base, kind, nextSpec);
    emitted.current = JSON.stringify(next);
    setDrafts(nextDrafts); setServerIssues([]); setError('');
    onChange(next);
  };
  const updateBase = (patch: Partial<Base>) => {
    const nextBase = { ...base, ...patch };
    const next = makeDefinition(nextBase, kind, drafts[kind]);
    emitted.current = JSON.stringify(next);
    setBase(nextBase); setServerIssues([]); setError(''); onChange(next);
  };
  const switchKind = (nextKind: VariableKind) => {
    if (nextKind === kind) return;
    testSequence.current += 1;
    testController.current?.abort();
    if (testPending.current) setTestDiscarded(true);
    const next = makeDefinition(base, nextKind, drafts[nextKind]);
    emitted.current = JSON.stringify(next);
    setKind(nextKind); setResults([]); setError(''); setServerIssues([]); onChange(next);
  };

  const context = useMemo(() => definitions.filter(item => item.code !== snapshot.code), [definitions, snapshot.code]);
  const issues = useMemo(() => {
    const own = engine.validateVariable(definition, host, context);
    return [...own, ...serverIssues.filter(issue => !own.some(other => JSON.stringify(other.path) === JSON.stringify(issue.path) && other.code === issue.code))];
  }, [engine, definition, host, context, serverIssues]);
  const dependencies = useMemo(() => engine.variableDependencies(definition, host, context), [engine, definition, host, context]);
  const log = useQuery({ queryKey: ['axc-decision', 'variables', snapshot.code, 'log'], queryFn: ({ signal }) => client.variables.log(snapshot.code, { page: 1, pageSize: 50 }, signal), enabled: mode === 'edit' });

  const runTests = async () => {
    if (!needsTests || testPending.current || busy) return;
    const id = ++testSequence.current;
    testPending.current = true;
    const controller = kind === 'script' ? new AbortController() : null;
    testController.current = controller;
    setTesting(true); setTestDiscarded(false); setResults([]); setError('');
    try {
      const next = kind === 'expression' ? engine.runVariableTests(definition, host, context) : await client.variables.runScriptTests(definition, controller?.signal);
      if (!mounted.current || id !== testSequence.current) return;
      setResults(next);
      if (next.length > 0 && next.every(result => result.pass)) setPassed(previous => ({ ...previous, [kind]: specText }));
      else setPassed(previous => { const copy = { ...previous }; delete copy[kind]; return copy; });
    } catch (reason) {
      if (controller?.signal.aborted) return;
      if (mounted.current && id === testSequence.current) { setError(reason instanceof Error ? reason.message : String(reason)); setPassed(previous => { const copy = { ...previous }; delete copy[kind]; return copy; }); }
    } finally {
      testPending.current = false;
      if (testController.current === controller) testController.current = null;
      if (mounted.current) { setTesting(false); setTestDiscarded(false); }
    }
  };
  const save = async () => {
    if (issues.length || !testsValid || busy || savingPending.current) return;
    savingPending.current = true;
    const controller = new AbortController();
    saveController.current = controller;
    setSavingState(true); setError(''); setSaveNotice('');
    try { await onSave(definition, controller.signal); } catch (reason) {
      if (!mounted.current) return;
      if (controller.signal.aborted) { setSaveNotice('已取消保存等待；若请求已写入，请刷新列表确认。'); return; }
      if (reason instanceof HttpError || (reason !== null && typeof reason === 'object' && 'status' in reason && reason.status === 422)) {
        const returned = (reason as { issues?: Issue[] }).issues;
        if (returned?.length) setServerIssues(returned.map(issue => ({ ...issue, path: issue.path[0] === 'affected' ? issue.path.slice(2) : issue.path })));
      }
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      savingPending.current = false;
      if (saveController.current === controller) saveController.current = null;
      if (mounted.current) setSavingState(false);
    }
  };
  const applyAssist = (candidate: VariableDefinition) => {
    if (mode === 'edit' && (candidate.code !== snapshot.code || candidate.kind !== snapshot.kind)) return;
    testSequence.current += 1;
    testController.current?.abort();
    if (testPending.current) setTestDiscarded(true);
    const nextDrafts = withSpec(drafts, candidate.kind, candidate.spec);
    setPassed(previous => { const copy = { ...previous }; delete copy[candidate.kind]; return copy; });
    setResults([]); setNotices([]);
    emit(candidate, nextDrafts, candidate.kind);
  };
  const changeTestSpec = (tests: ExpressionSpec['tests'] | ScriptSpec['tests']) => {
    if (kind === 'expression') updateSpec({ ...definition.spec, tests });
    if (kind === 'script') updateSpec({ ...definition.spec, tests });
  };
  const notice = (message: string) => setNotices(previous => [...previous, message]);
  const freshness = 'maxLag' in definition.spec ? definition.spec.maxLag : null;
  const canSave = !busy && !testing && issues.length === 0 && testsValid;
  const timeoutLimit: unknown = engine.PROTOCOL_CONSTANTS.limits.timeoutMs;
  const timeoutRange: [number, number] = Array.isArray(timeoutLimit) ? [Number(timeoutLimit[0]), Number(timeoutLimit[1])] : [1, 1000];

  return <div className="axc-variable-editor">
    {transport && <VariableAssist transport={transport} current={definition} host={host} definitions={context} engine={engine} locked={mode === 'edit' ? snapshot : undefined} onApply={applyAssist} />}
    <section aria-label="基本信息"><Typography.Title heading={4}>基本信息</Typography.Title>
      <FieldRow label="名称" required path={['name']} issues={issues}><Input value={base.name} disabled={busy} onChange={name => updateBase({ name })} /></FieldRow>
      <FieldRow label="编码" required path={['code']} issues={issues} hint="小写字母开头；edit 模式不可修改。"><Input value={base.code} disabled={busy || mode === 'edit'} onChange={code => updateBase({ code })} /></FieldRow>
      <FieldRow label="描述" path={['description']} issues={issues}><Input value={base.description} disabled={busy} onChange={description => updateBase({ description })} /></FieldRow>
      <KindTabs value={kind} onChange={switchKind} locked={mode === 'edit' || busy} />
    </section>
    {originalUnbounded && <Notice type="warning">不限窗口建好后只能改名称和描述。</Notice>}
    {notices.map((message, index) => <Notice key={`${message}-${index}`} type="warning">{message}</Notice>)}
    <section aria-label="变量配置"><Typography.Title heading={4}>{KIND_LABELS[kind].label}配置</Typography.Title>
      {definition.kind === 'aggregate' && <AggregateForm spec={definition.spec} host={host} issues={issues} disabled={formDisabled} prefillMaxLag={() => engine.defaultMaxLag(definition)} onChange={updateSpec} notice={notice} />}
      {definition.kind === 'trend' && <TrendForm spec={definition.spec} host={host} issues={issues} disabled={formDisabled} prefillMaxLag={() => engine.defaultMaxLag(definition)} onChange={updateSpec} notice={notice} engine={engine} code={base.code} />}
      {definition.kind === 'lookup' && <LookupForm spec={definition.spec} host={host} issues={issues} disabled={formDisabled} lockProvider={mode === 'edit'} onChange={updateSpec} notice={notice} />}
      {definition.kind === 'expression' && <ExpressionForm spec={definition.spec} host={host} issues={issues} disabled={formDisabled} lockEvent={mode === 'edit'} outputTypes={engine.PROTOCOL_CONSTANTS.outputTypes} onChange={updateSpec} />}
      {definition.kind === 'script' && <ScriptForm spec={definition.spec} issues={issues} disabled={formDisabled} outputTypes={engine.PROTOCOL_CONSTANTS.outputTypes} timeoutRange={timeoutRange} onChange={updateSpec} />}
    </section>
    {needsTests && definition.kind !== 'aggregate' && definition.kind !== 'trend' && definition.kind !== 'lookup' && <section aria-label="测试"><Typography.Title heading={4}>测试</Typography.Title><TestsEditor tests={definition.spec.tests} kind={definition.kind} issues={issues} disabled={formDisabled} onChange={changeTestSpec} /><Button disabled={formDisabled || testing} loading={testing} onClick={() => void runTests()}>运行测试</Button>{testing && kind === 'script' && <Button onClick={() => testController.current?.abort()}>取消测试</Button>}<TestResults results={results} />{testDiscarded && <Notice type="warning">已请求取消旧测试；修改前的测试结果将被丢弃。</Notice>}{passed[kind] === specText && <Notice type="success">当前 spec 的测试已全部通过；修改 spec 后需要重跑。</Notice>}</section>}
    {error && <Notice type="danger">{error}</Notice>}
    {saveNotice && <Notice type="info">{saveNotice}</Notice>}
    <div className="axc-variable-save"><Button type="primary" loading={busy} disabled={!canSave} onClick={() => void save()}>保存</Button>{savingState && <Button onClick={() => saveController.current?.abort()}>取消保存</Button>}{onCancel && <Button disabled={busy} onClick={onCancel}>取消</Button>}{issues.length > 0 && <span>还有 {issues.length} 个问题</span>}{needsTests && !testsValid && <span>当前定义尚未测试通过</span>}</div>
    <aside aria-label="变量信息" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16, marginTop: 24 }}>
      <IssueList issues={issues} title="问题列表" />
      <section><Typography.Title heading={5}>依赖</Typography.Title><Descriptions column={1} data={[
        { key: 'events', value: dependencies.events.join('、') || '无' },
        { key: 'fields', value: dependencies.fields.join('、') || '无' },
        { key: 'variables', value: dependencies.variables.join('、') || '无' },
        { key: 'freshness', value: freshness === undefined ? '不适用' : freshness === null ? '不限' : `最多延迟 ${formatDuration(freshness)}${selectedChannel(host, freshness) ? `；宿主将走「${selectedChannel(host, freshness)!.label}」` : ''}` },
      ]} /></section>
      <section><Typography.Title heading={5}>协议 JSON</Typography.Title><ReadonlyJson value={definition} label="变量协议 JSON" /></section>
      {mode === 'edit' && <section><Typography.Title heading={5}>变更记录</Typography.Title>{log.isLoading && <p role="status">加载中…</p>}{log.isError && <Notice type="danger">变更记录加载失败：{log.error.message} <Button size="small" onClick={() => void log.refetch()}>重试</Button></Notice>}{log.data?.items.length === 0 && <p>暂无记录。</p>}{log.data?.items.map((entry: LogEntry, index: number) => <div key={`${entry.at}-${index}`}><Tag>{entry.action}</Tag> {formatTime(entry.at, host.timezone)} · {entry.actor} · {entry.summary}</div>)}</section>}
    </aside>
  </div>;
}
