import { useMemo, useReducer } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { Button, Collapse, Input, InputNumber, Radio, RadioGroup, Select, Typography } from '@douyinfe/semi-ui';
import { builtinDecisionPlugins } from '@axclogo/uikit/decision-plugins';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/json-editor/styles.css';
import '@axclogo/uikit/decision-plugins/styles.css';
import { errorIssues, mergeIssues } from '../core/issues';
import type { Strategy } from '../core/protocol';
import { earlierStrategies, editStrategy, type EditResult, type StrategyEdit } from '../core/strategy';
import { useDecision, useDecisionClient } from '../provider';
import { mutationKeys, queryKeys } from '../query-keys';
import { useSubmit } from '../components/requests';
import { ErrorMessage, FieldRow, IssueList, Notice, ReadonlyJson } from '../components/common';
import { BranchFields, FrequencyFields, NormalFields } from './strategy-fields';

export type StrategyEditorProps = {
  /** The strategy the editor starts from. The editor owns the draft; give it a new `key` to start over. */
  initialValue: Strategy;
  mode: 'create' | 'edit';
  /** Writes the strategy; a rejection with `issues` (an `HttpError`) places them on the fields. */
  onSave(value: Strategy): Promise<void>;
  onCancel?: () => void;
  /** Rendered inside a Dialog that already shows the title. */
  embedded?: boolean;
  /** Element that receives the save bar, such as a Dialog footer; omit to render it below the form. */
  footerSlot?: HTMLElement | null;
};


/**
 * Edits one strategy against the other strategies of its event: the engine validates the draft as part of that set
 * and builds the condition catalog from the strategies that run before it. The form is held while a save is in flight.
 * 在同事件其余策略的背景下编辑一条策略：引擎按整个集合校验草稿，并按其前面的策略构建条件目录；保存期间表单锁定。
 */
export function StrategyEditor({ initialValue, mode, onSave, onCancel, embedded = false, footerSlot }: StrategyEditorProps) {
  const { session, pluginServices, pluginEvaluator } = useDecision();
  const { host, constants: { limits } } = session;
  const client = useDecisionClient('StrategyEditor');
  // The reducer reads the current host catalog, so a catalog refresh applies to the next edit.
  const [{ strategy: value, notice }, apply] = useReducer((state: EditResult, edit: StrategyEdit) => editStrategy(state.strategy, edit, host), { strategy: initialValue });
  const save = useSubmit(onSave, mutationKeys.saveStrategy);
  const saving = save.isPending;
  const locked = mode === 'edit';
  // Host issues describe the saved draft: an edit clears them. Nothing is edited while a save is in flight.
  const dispatch = (edit: StrategyEdit) => { if (saving) return; apply(edit); save.reset(); };
  const others = useQuery({ queryKey: queryKeys.eventStrategies(value.event), queryFn: ({ signal }) => client.strategies.definitions({ event: value.event }, signal) });
  // Only the stored record being edited is replaced; a new strategy with an existing code collides with it.
  const ownCode = locked ? value.code : null;
  const otherStrategies = useMemo(() => (others.data ?? []).filter(strategy => strategy.code !== ownCode), [others.data, ownCode]);
  const earlier = earlierStrategies(value, otherStrategies);
  const earlierKey = earlier.join(',');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `earlierKey` stands for `earlier`, which is rebuilt every render.
  const catalog = useMemo(() => session.conditionCatalog(value.event, earlier), [session, value.event, earlierKey]);
  const issues = useMemo(() => mergeIssues([
    ...(catalog.ok ? [] : [catalog.issue]),
    ...session.validateStrategy(value, otherStrategies),
  ], errorIssues(save.error)), [catalog, session, value, otherStrategies, save.error]);
  const plugins = useMemo(() => builtinDecisionPlugins(pluginServices), [pluginServices]);
  const conditionCatalog = catalog.ok ? catalog.value : { fields: [] };
  const running = locked && (value.status === 'online' || value.status === 'trial');
  const blocked = issues.length > 0 || others.isLoading || others.isError || saving;
  const title = mode === 'create' ? '新建策略' : `编辑策略：${value.name || value.code}`;
  const [priorityMin, priorityMax] = limits.strategyPriority;
  const fields = { value, dispatch, issues, host, disabled: saving };

  const footer = <div className={footerSlot === undefined ? 'axc-editor-footer' : 'axc-editor-footer axc-editor-footer-dialog'}>
    <span className="axc-editor-status">{issues.length > 0 ? `还有 ${issues.length} 个问题` : ''}</span>
    {onCancel && <Button size="small" disabled={saving} onClick={onCancel}>取消</Button>}
    <Button size="small" theme="solid" type="primary" loading={saving} disabled={blocked} onClick={() => { if (!blocked) save.submit(value); }}>保存</Button>
  </div>;
  return <section className={embedded ? 'axc-editor axc-editor-embedded' : 'axc-editor'}>
    {others.isError && <><ErrorMessage error={others.error} /><Button size="small" onClick={() => void others.refetch()}>重试加载同事件策略</Button></>}
    {embedded ? locked && <p className="axc-muted">{title}</p> : <Typography.Title heading={3}>{title}</Typography.Title>}
    {running && <Notice type="warning">该策略正在运行，保存后立即按新配置生效。</Notice>}
    <section aria-label="基本信息" className="axc-editor-section"><Typography.Title heading={6} className="axc-section-title">基本信息</Typography.Title>
      <div className="axc-form-grid">
        <FieldRow label="名称" required path={['name']} issues={issues}><Input value={value.name} disabled={saving} maxLength={limits.strategyNameMax} placeholder="输入策略名称" onChange={name => dispatch({ type: 'patch', patch: { name } })} /></FieldRow>
        <FieldRow label="编码" required path={['code']} issues={issues} hint="小写字母开头，只含小写字母、数字和下划线；保存后不能修改。"><Input value={value.code} disabled={locked || saving} maxLength={limits.codeMax} placeholder="例如：strategy_01" onChange={code => dispatch({ type: 'patch', patch: { code } })} /></FieldRow>
        <FieldRow label="关联事件" required path={['event']} issues={issues} hint="策略只在这个事件发生时执行；更换事件会清空已配置的条件。"><Select value={value.event} disabled={locked || saving} style={{ width: '100%' }} optionList={Object.entries(host.events).map(([id, item]) => ({ value: id, label: `${item.label}（${id}）` }))} onChange={event => dispatch({ type: 'event', event: String(event) })} /></FieldRow>
        <FieldRow label="优先级" required path={['priority']} issues={issues} hint={`同一事件的策略按优先级从小到大执行，数字越小越先执行（${priorityMin}–${priorityMax}）。当前前面有 ${earlier.length} 个策略。`}><InputNumber size="small" value={value.priority} min={priorityMin} max={priorityMax} disabled={locked || saving} innerButtons style={{ width: '100%' }} onChange={priority => dispatch({ type: 'patch', patch: { priority: Number(priority) } })} /></FieldRow>
      </div>
      <FieldRow label="描述" path={['description']} issues={issues}><Input value={value.description} disabled={saving} maxLength={limits.strategyDescriptionMax} placeholder="说明这条策略拦截什么情况（选填）" onChange={description => dispatch({ type: 'patch', patch: { description } })} /></FieldRow>
    </section>
    <section aria-label="执行方式" className="axc-editor-section"><Typography.Title heading={6} className="axc-section-title">执行方式</Typography.Title>
      <FieldRow label="模式" required path={['mode']} issues={issues} hint={<>普通：满足条件就输出一组结果。<br />分支：按 If、Else if、Else 依次判断，命中第一个满足的分支。</>}><span className="axc-inline">
        <RadioGroup value={value.mode} disabled={saving} onChange={event => dispatch({ type: 'mode', mode: event.target.value as Strategy['mode'] })}><Radio value="normal" disabled={locked}>普通</Radio><Radio value="branches" disabled={locked || Boolean(value.plugin)}>分支</Radio></RadioGroup>
        {value.plugin && <span className="axc-hint">插件策略不支持分支模式</span>}
      </span></FieldRow>
      <FrequencyFields {...fields} />
    </section>
    {value.mode === 'normal'
      ? <NormalFields {...fields} catalog={conditionCatalog} plugins={plugins} evaluator={pluginEvaluator} />
      : <BranchFields {...fields} catalog={conditionCatalog} maxBranches={limits.branches[1]} />}
    <Notice>{notice}</Notice>
    {save.isError && <ErrorMessage error={save.error} />}
    <Collapse className="axc-editor-more" keepDOM>
      <Collapse.Panel header={`问题（${issues.length}）`} itemKey="issues"><IssueList issues={issues} /></Collapse.Panel>
      <Collapse.Panel header="协议 JSON" itemKey="json"><ReadonlyJson value={value} label="策略协议 JSON" /></Collapse.Panel>
    </Collapse>
    {footerSlot === undefined ? footer : footerSlot ? createPortal(footer, footerSlot) : null}
  </section>;
}
