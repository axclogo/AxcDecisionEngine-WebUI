import { Button, Checkbox, Radio, RadioGroup, Select, Typography } from '@douyinfe/semi-ui';
import { IconDelete, IconPlus } from '@douyinfe/semi-icons';
import { ConditionEditor, type ConditionCatalog } from '@axclogo/uikit/condition';
import { PluginDecisionEditor, newPluginPlan, type builtinDecisionPlugins, type PluginEvaluator } from '@axclogo/uikit/decision-plugins';
import { fromEditorCondition, toEditorCondition } from '../core/condition';
import { FREQUENCY_MAX_SECONDS, FREQUENCY_UNITS, frequencyMaxCount } from '../core/engine-rules';
import { formatSeconds } from '../core/variable';
import { relativeIssues } from '../core/issues';
import { fromPluginPlan, toPluginPlan } from '../core/plugin';
import type { HostCatalog, Issue, Strategy } from '../core/protocol';
import { defaultFrequency, EMPTY_OUTPUTS, type StrategyEdit } from '../core/strategy';
import { DurationInput, FieldRow, InfoTip, Notice } from '../components/common';
import { OutputsFields } from '../components/strategy-outputs';

/** `disabled` holds the form while a save is in flight. */
export type StrategyFieldsProps = { value: Strategy; dispatch: (edit: StrategyEdit) => void; issues: Issue[]; host: HostCatalog; disabled: boolean };
type Plugins = ReturnType<typeof builtinDecisionPlugins>;
const sectionTitle = (text: string) => <Typography.Title heading={6} className="axc-section-title">{text}</Typography.Title>;

export function FrequencyFields({ value, dispatch, issues, host, disabled }: StrategyFieldsProps) {
  const frequency = value.frequency;
  const fields = host.events[value.event]?.fields ?? [];
  return <FieldRow label="频控" path={['frequency']} issues={issues} hint={`同一个键值在时间窗口内只执行一次这条策略，窗口最长 ${formatSeconds(FREQUENCY_MAX_SECONDS)}。`}><span className="axc-inline">
    <Checkbox checked={Boolean(frequency)} disabled={disabled || !fields.length} onChange={event => dispatch({ type: 'frequency', frequency: event.target.checked ? defaultFrequency(value, host) : null })}>启用</Checkbox>
    {frequency ? <><span>同一</span><Select size="small" style={{ width: 120 }} aria-label="频控键" value={frequency.key} disabled={disabled} optionList={fields.map(field => ({ value: field, label: host.fields[field]?.label ?? field }))} onChange={key => dispatch({ type: 'frequency', frequency: { ...frequency, key: String(key) } })} />
      <span>在</span><DurationInput value={frequency.window} countMax={frequencyMaxCount(frequency.window.unit)} units={FREQUENCY_UNITS} disabled={disabled} onChange={window => dispatch({ type: 'frequency', frequency: { ...frequency, window } })} /><span>内只执行一次</span></>
      : <span className="axc-muted">不限制执行次数</span>}
  </span></FieldRow>;
}

export function NormalFields({ value, dispatch, issues, host, disabled, catalog, plugins, evaluator }: StrategyFieldsProps & { catalog: ConditionCatalog; plugins: Plugins; evaluator?: PluginEvaluator }) {
  const method = value.plugin ? 'plugin' : 'condition';
  return <>
    <section aria-label="判断条件" className="axc-editor-section">{sectionTitle('判断条件')}
      <FieldRow label="判断方式" required hint="条件：按事件字段和变量直接判断。插件：调用外部服务（如 HTTP、AI）后再按返回结果判断。"><span className="axc-inline">
        <RadioGroup value={method} disabled={disabled} onChange={event => dispatch(event.target.value === 'plugin' ? { type: 'usePlugin', plugin: fromPluginPlan(newPluginPlan(plugins[0])) } : { type: 'useCondition' })}><Radio value="condition">条件</Radio><Radio value="plugin" disabled={!evaluator || !plugins.length}>插件</Radio></RadioGroup>
        {!evaluator && <span className="axc-hint">宿主未提供插件求值器，暂不能使用插件</span>}
      </span></FieldRow>
      {method === 'condition' ? <FieldRow stacked label="条件" required path={['condition']} issues={issues}>
        <ConditionEditor {...catalog} value={toEditorCondition(value.condition)} readOnly={disabled} additionalIssues={relativeIssues(issues, ['condition'])} onChange={condition => dispatch({ type: 'condition', condition: fromEditorCondition(condition) })} />
      </FieldRow> : !evaluator ? <Notice type="warning">这条策略使用插件，但宿主未提供插件求值器，无法编辑插件配置。</Notice> : <>
        <FieldRow stacked label="插件" required path={['plugin']} issues={issues}>
          <PluginDecisionEditor value={toPluginPlan(value.plugin!)} onChange={plan => dispatch({ type: 'plugin', plugin: fromPluginPlan(plan) })} catalog={catalog} plugins={plugins} evaluator={evaluator} samples={[]} allowExecution={false} additionalIssues={relativeIssues(issues, ['plugin'])} />
        </FieldRow>
        <FieldRow label="调用时机" path={['pluginCall']} issues={issues} hint="两种方式结果一样，只差费用和耗时。条件（前置或后置）引用了“命中策略”时，选“开始就调”也按“执行到时再调”处理。">
          <Select size="small" value={value.pluginCall ?? 'lazy'} disabled={disabled} optionList={[{ value: 'lazy', label: '执行到时再调（省调用费）' }, { value: 'eager', label: '决策开始就并发调（省时间）' }]} onChange={pluginCall => dispatch({ type: 'patch', patch: { pluginCall: pluginCall as Strategy['pluginCall'] } })} />
        </FieldRow>
      </>}
    </section>
    <section aria-label="命中输出" className="axc-editor-section">{sectionTitle('命中输出')}
      <OutputsFields value={value.outputs ?? EMPTY_OUTPUTS} disabled={disabled} onChange={outputs => dispatch({ type: 'outputs', outputs })} path={['outputs']} issues={issues} host={host} />
    </section>
  </>;
}

export function BranchFields({ value, dispatch, issues, host, disabled, catalog, maxBranches }: StrategyFieldsProps & { catalog: ConditionCatalog; maxBranches: number }) {
  const branches = value.branches ?? [];
  return <section aria-label="分支" className="axc-editor-section">
    <div className="axc-section-head">{sectionTitle('分支')}<InfoTip content={`从上到下依次判断，命中第一个满足条件的分支并输出它的结果；都不满足时走 Else（如果启用）。最多 ${maxBranches} 个分支。`} /></div>
    {branches.map((branch, index) => <fieldset className="axc-fieldset axc-branch" key={index}><legend>{index === 0 ? 'If' : `Else if ${index}`}</legend>
      <div className="axc-branch-head"><span className="axc-muted">{index === 0 ? '首先判断' : '上面的分支都不满足时判断'}</span><Button size="small" theme="borderless" type="danger" icon={<IconDelete aria-hidden />} disabled={disabled || branches.length <= 1} onClick={() => dispatch({ type: 'removeBranch', index })}>删除分支</Button></div>
      <ConditionEditor {...catalog} value={toEditorCondition(branch.condition)} readOnly={disabled} additionalIssues={relativeIssues(issues, ['branches', index, 'condition'])} onChange={condition => dispatch({ type: 'branch', index, branch: { ...branch, condition: fromEditorCondition(condition) } })} />
      <OutputsFields value={branch.outputs} disabled={disabled} onChange={outputs => dispatch({ type: 'branch', index, branch: { ...branch, outputs } })} path={['branches', index, 'outputs']} issues={issues} host={host} />
    </fieldset>)}
    {value.else && <fieldset className="axc-fieldset axc-branch"><legend>Else</legend><div className="axc-branch-head"><span className="axc-muted">以上分支都不满足时输出</span></div><OutputsFields value={value.else.outputs} disabled={disabled} onChange={outputs => dispatch({ type: 'else', outputs })} path={['else', 'outputs']} issues={issues} host={host} /></fieldset>}
    <div className="axc-actions">
      <Button size="small" icon={<IconPlus aria-hidden />} disabled={disabled || branches.length >= maxBranches} onClick={() => dispatch({ type: 'addBranch' })}>添加 Else if</Button>
      <Checkbox checked={Boolean(value.else)} disabled={disabled} onChange={event => dispatch({ type: 'else', outputs: event.target.checked ? EMPTY_OUTPUTS : null })}>Else</Checkbox>
    </div>
  </section>;
}
