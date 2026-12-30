import { Select, TagInput } from '@douyinfe/semi-ui';
import type { HostCatalog, Issue, Outputs } from '../core/protocol';
import { FieldRow } from './common';

export function OutputsFields({ value, onChange, path, issues, host, disabled = false }: { value: Outputs; onChange: (value: Outputs) => void; path: Array<string | number>; issues: Issue[]; host: HostCatalog; disabled?: boolean }) {
  const rule = host.labelRule;
  return <>
    <FieldRow label="标签" path={[...path, 'labels']} issues={issues} hint={`命中后给事件打上的标签，输入后按回车添加。最多 ${rule.maxCount} 个，每个不超过 ${rule.maxLength} 个字符。`}>
      <TagInput size="small" aria-label="命中标签" value={value.labels} disabled={disabled} placeholder="输入标签后按回车" separator={[',', '，']} allowDuplicates={false} addOnBlur
        onChange={labels => onChange({ ...value, labels: [...new Set(labels.map(label => label.trim()).filter(Boolean))] })} />
    </FieldRow>
    <div className="axc-form-grid">
      <FieldRow label="决策结果" path={[...path, 'decision']} issues={issues} hint="命中后给出的决策等级；不选表示只打标签。多个运行中策略命中时，最终决策取宿主决策等级里排得最靠前的一个；试运行命中不参与最终决策。">
        <Select value={value.decision ?? ''} disabled={disabled} style={{ width: '100%' }} optionList={[{ value: '', label: '不给出决策' }, ...host.decisionLevels.map(level => ({ value: level.id, label: `${level.label}（${level.id}）` }))]} onChange={decision => onChange({ ...value, decision: String(decision || '') || null })} />
      </FieldRow>
      <FieldRow label="命中后" path={[...path, 'interrupt']} issues={issues} hint="同一事件的策略按优先级依次执行；选择中断时，这条策略在运行中状态命中后不再执行后面的策略。试运行命中不会中断。">
        <Select aria-label="命中后" disabled={disabled} style={{ width: '100%' }} value={value.interrupt ? 'interrupt' : 'continue'} optionList={[{ value: 'continue', label: '继续执行后续策略' }, { value: 'interrupt', label: '中断，不再执行后续策略' }]} onChange={next => onChange({ ...value, interrupt: next === 'interrupt' })} />
      </FieldRow>
    </div>
  </>;
}
