import { useMemo, useReducer, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { Button, Collapse, Descriptions, Input, Typography } from '@douyinfe/semi-ui';
import type { AssistTransport } from '@axclogo/uikit/condition';
import type { ExpressionSpec, TestResult, VariableDefinition, VariableKind } from '../core/protocol';
import { formatDuration, KIND_LABELS, selectedChannel } from '../core/variable';
import { errorIssues, formatIssue, mergeIssues } from '../core/issues';
import type { DraftContext } from '../core/session';
import { useDecision, useDecisionClient, useIssueMessages } from '../provider';
import { mutationKeys, queryKeys } from '../query-keys';
import { ChangeLog, FieldRow, InfoTip, IssueList, Notice, ReadonlyJson } from '../components/common';
import { AggregateForm, ExpressionForm, KindTabs, LookupForm, ScriptForm, TestResults, TestsEditor, TrendForm } from '../components/variable-forms';
import { VariableAssist } from '../components/variable-assist';
import { useRun, useSubmit } from '../components/requests';
import { draftDefinition, initialDraft, reduceDraft } from './draft';

export type VariableEditorProps = {
  /** The definition the editor starts from. The editor owns the draft; give it a new `key` to start over. */
  initialValue: VariableDefinition;
  mode: 'create' | 'edit';
  /** Writes the definition; a rejection with `issues` (an `HttpError`) places them on the fields. */
  onSave: (value: VariableDefinition) => Promise<void>;
  /** 可选覆盖值；未传时使用 DecisionProvider 的 assistTransport。 / Optional override; falls back to DecisionProvider's assistTransport. */
  assistTransport?: AssistTransport;
  /** 弹窗模式下的取消入口；内联模式不传。 / Optional cancel action for dialog presentation. */
  onCancel?: () => void;
  /**
   * Element that receives the save bar, such as a Dialog footer; `null` while it mounts. Omit to render the bar
   * below the form. / 保存栏的挂载点（如弹窗 footer）；不传则渲染在表单下方。
   */
  footerSlot?: HTMLElement | null;
};

const NO_RESULTS: TestResult[] = [];

export function VariableEditor({ initialValue, mode, onSave, assistTransport, onCancel, footerSlot }: VariableEditorProps) {
  const { session, assistTransport: contextTransport } = useDecision();
  const { host, constants } = session;
  const client = useDecisionClient('VariableEditor');
  const messages = useIssueMessages();
  const transport = assistTransport ?? contextTransport;
  const [draft, dispatch] = useReducer(reduceDraft, initialValue, value => initialDraft(value, session));
  const [notices, setNotices] = useState<string[]>([]);
  const save = useSubmit(onSave, mutationKeys.saveVariable);
  const busy = save.isPending;
  const edit: typeof dispatch = change => { dispatch(change); if (!busy) save.reset(); };

  const definition = useMemo(() => draftDefinition(draft), [draft]);
  // The stored record (when editing) is what locks, the validation context and the change log follow.
  const context: DraftContext = useMemo(() => mode === 'edit' ? { replaces: initialValue.code } : {}, [mode, initialValue.code]);
  const references = useMemo(() => session.contextFor(context), [session, context]);
  const updateSpec = (spec: VariableDefinition['spec']) => edit({ type: 'spec', spec });

  // Test results belong to the spec they ran on; editing it abandons the run. / 测试结果属于其运行时的配置。
  const kind = draft.kind;
  const needsTests = kind === 'expression' || kind === 'script';
  const testKey = `${kind}:${JSON.stringify(definition.spec)}`;
  const [testedKey, setTestedKey] = useState<string | null>(null);
  const tests = useRun(async (def: VariableDefinition, signal: AbortSignal): Promise<TestResult[]> => {
    if (def.kind === 'script') return client.variables.runScriptTests(def, signal);
    const outcome = session.runExpressionTests(def, context);
    if (!outcome.ok) throw new Error(formatIssue(outcome.issue, messages));
    return outcome.value;
  });
  const testsCurrent = needsTests && testedKey === testKey;
  const results = testsCurrent ? tests.data ?? NO_RESULTS : NO_RESULTS;
  const testing = testsCurrent && tests.isPending;
  const testsPassed = results.length > 0 && results.every(result => result.pass);
  const testsValid = !needsTests || testsPassed;
  const runTests = () => { if (tests.running()) return; setTestedKey(testKey); tests.mutate(definition); };
  const cancelTests = () => { tests.abandon(); setTestedKey(null); };
  if (testedKey !== null && testedKey !== testKey && (tests.isPending || tests.data || tests.error)) tests.abandon();

  const originalUnbounded = mode === 'edit' && initialValue.kind === 'aggregate' && initialValue.spec.window.type === 'unbounded';
  const formDisabled = busy || originalUnbounded;
  const issues = useMemo(() => mergeIssues(session.validateVariable(definition, context), errorIssues(save.error)), [session, definition, context, save.error]);
  const dependencies = useMemo(() => session.variableDependencies(definition, context), [session, definition, context]);
  const log = useQuery({ queryKey: queryKeys.variableLog(initialValue.code), queryFn: ({ signal }) => client.variables.log(initialValue.code, { page: 1, pageSize: 50 }, signal), enabled: mode === 'edit' });

  const canSave = !busy && !testing && issues.length === 0 && testsValid;
  const submit = () => { if (canSave) save.submit(definition); };
  const applyAssist = (candidate: VariableDefinition) => {
    if (mode === 'edit' && (candidate.code !== initialValue.code || candidate.kind !== initialValue.kind)) return;
    setNotices([]);
    edit({ type: 'replace', value: candidate });
  };
  const changeTests = (next: ExpressionSpec['tests']) => { if (definition.kind === 'expression' || definition.kind === 'script') updateSpec({ ...definition.spec, tests: next }); };
  const notice = (message: string) => setNotices(previous => [...previous, message]);
  const defaultMaxLag = () => session.defaultMaxLag(definition);
  const freshness = 'maxLag' in definition.spec ? definition.spec.maxLag : undefined;
  const channel = freshness === undefined ? null : selectedChannel(host, freshness);
  const dependencyText = (key: 'events' | 'fields' | 'variables') => dependencies.ok ? dependencies.value[key].join('、') || '无' : '定义完整后显示';

  const footer = <div className={footerSlot === undefined ? 'axc-editor-footer' : 'axc-editor-footer axc-editor-footer-dialog'}>
    <span className="axc-editor-status">{issues.length > 0 ? `还有 ${issues.length} 个问题` : needsTests && !testsValid ? '当前定义尚未测试通过' : ''}</span>
    {onCancel && <Button size="small" disabled={busy} onClick={onCancel}>取消</Button>}
    <Button size="small" theme="solid" type="primary" loading={busy} disabled={!canSave} onClick={submit}>保存</Button>
  </div>;
  const sectionTitle = (text: string) => <Typography.Title heading={6} className="axc-section-title">{text}</Typography.Title>;
  return <div className="axc-variable-editor">
    {transport && <VariableAssist transport={transport} current={definition} session={session} draft={context} locked={mode === 'edit' ? initialValue : undefined} disabled={busy} onApply={applyAssist} />}
    <section aria-label="变量种类" className="axc-editor-section">
      <div className="axc-section-head">{sectionTitle('变量种类')}<InfoTip content="优先选用累计、趋势、静态；表达式次之；脚本只在前几种都做不到时使用。建好后不能更换种类。" /></div>
      <KindTabs value={kind} onChange={(next: VariableKind) => { if (next !== kind) edit({ type: 'kind', kind: next }); }} locked={mode === 'edit' || busy} />
    </section>
    <section aria-label="基本信息" className="axc-editor-section">{sectionTitle('基本信息')}
      <div className="axc-form-grid">
        <FieldRow label="名称" required path={['name']} issues={issues}><Input value={draft.base.name} disabled={busy} maxLength={constants.limits.nameMax} placeholder="输入变量名称" onChange={name => edit({ type: 'base', patch: { name } })} /></FieldRow>
        <FieldRow label="编码" required path={['code']} issues={issues} hint="策略和表达式通过编码引用变量。小写字母开头，只含小写字母、数字和下划线；保存后不能修改。"><Input value={draft.base.code} disabled={busy || mode === 'edit'} maxLength={constants.limits.codeMax} placeholder="例如：variable_01" onChange={code => edit({ type: 'base', patch: { code } })} /></FieldRow>
      </div>
      <FieldRow label="描述" path={['description']} issues={issues}><Input value={draft.base.description} disabled={busy} maxLength={constants.limits.descriptionMax} placeholder="说明这个变量统计什么（选填）" onChange={description => edit({ type: 'base', patch: { description } })} /></FieldRow>
    </section>
    {originalUnbounded && <Notice type="warning">不限窗口建好后只能改名称和描述。</Notice>}
    {notices.map((message, index) => <Notice key={`${message}-${index}`} type="warning">{message}</Notice>)}
    <section aria-label="变量配置" className="axc-editor-section">{sectionTitle(`${KIND_LABELS[kind].label}配置`)}
      {definition.kind === 'aggregate' && <AggregateForm spec={definition.spec} host={host} issues={issues} disabled={formDisabled} allowUnbounded={mode === 'create'} defaultMaxLag={defaultMaxLag} onChange={updateSpec} notice={notice} />}
      {definition.kind === 'trend' && <TrendForm spec={definition.spec} host={host} issues={issues} disabled={formDisabled} defaultMaxLag={defaultMaxLag} onChange={updateSpec} notice={notice} session={session} code={draft.base.code} />}
      {definition.kind === 'lookup' && <LookupForm spec={definition.spec} host={host} issues={issues} disabled={formDisabled} lockProvider={mode === 'edit'} onChange={updateSpec} notice={notice} />}
      {definition.kind === 'expression' && <ExpressionForm spec={definition.spec} host={host} issues={issues} disabled={formDisabled} lockEvent={mode === 'edit'} outputTypes={constants.outputTypes} trendCategories={constants.trendCategories} definitions={references} onChange={updateSpec} />}
      {definition.kind === 'script' && <ScriptForm spec={definition.spec} issues={issues} disabled={formDisabled} outputTypes={constants.outputTypes} timeoutRange={constants.limits.timeoutMs} onChange={updateSpec} />}
    </section>
    {(definition.kind === 'expression' || definition.kind === 'script') && <section aria-label="测试" className="axc-editor-section">
      <div className="axc-section-head">{sectionTitle('测试')}<InfoTip content="表达式和脚本必须先跑通全部测试用例才能保存；改动配置后需要重跑。" /></div>
      <TestsEditor tests={definition.spec.tests} kind={definition.kind} issues={issues} disabled={formDisabled} onChange={changeTests} />
      <div className="axc-inline"><Button size="small" theme="solid" type="primary" disabled={formDisabled || testing} loading={testing} onClick={runTests}>运行测试</Button>{testing && kind === 'script' && <Button size="small" onClick={cancelTests}>取消测试</Button>}</div>
      {testsCurrent && tests.isError && <Notice type="danger">测试运行失败：{tests.error.message}</Notice>}
      <TestResults results={results} />
      {testsPassed && <Notice type="success">当前配置的测试已全部通过。</Notice>}
    </section>}
    {save.isError && <Notice type="danger">{save.error instanceof Error ? save.error.message : String(save.error)}</Notice>}
    <Collapse className="axc-editor-more" keepDOM>
      <Collapse.Panel header={`问题（${issues.length}）`} itemKey="issues"><IssueList issues={issues} title="问题列表" /></Collapse.Panel>
      <Collapse.Panel header="依赖与数据时效" itemKey="deps"><Descriptions row size="small" data={[
        { key: '事件', value: dependencyText('events') },
        { key: '字段', value: dependencyText('fields') },
        { key: '变量', value: dependencyText('variables') },
        { key: '数据时效', value: freshness === undefined ? '不适用' : freshness === null ? '不限' : `最多延迟 ${formatDuration(freshness)}${channel ? `；宿主将走「${channel.label}」` : ''}` },
      ]} /></Collapse.Panel>
      <Collapse.Panel header="协议 JSON" itemKey="json"><ReadonlyJson value={definition} label="变量协议 JSON" /></Collapse.Panel>
      {mode === 'edit' && <Collapse.Panel header="变更记录" itemKey="log"><ChangeLog log={log} timezone={host.timezone} /></Collapse.Panel>}
    </Collapse>
    {footerSlot === undefined ? footer : footerSlot ? createPortal(footer, footerSlot) : null}
  </div>;
}
