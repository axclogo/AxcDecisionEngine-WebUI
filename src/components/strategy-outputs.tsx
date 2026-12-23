import { useState } from 'react';
import { Button, Checkbox, Input, Select, Tag } from '@douyinfe/semi-ui';
import type { Outputs } from '../core/protocol';
import { FieldRow } from './common';

export function OutputsFields({ value, onChange, path, issues, host }: { value: Outputs; onChange: (value: Outputs) => void; path: Array<string | number>; issues: import('../core/protocol').Issue[]; host: import('../core/protocol').HostCatalog }) {
  const [label, setLabel] = useState('');
  return <>
    <FieldRow label="标签" path={[...path, 'labels']} issues={issues}><div className="axc-inline"><Input aria-label="新标签" value={label} onChange={setLabel} placeholder="输入标签后添加" /><Button onClick={() => { const next = label.trim(); if (next && !value.labels.includes(next)) onChange({ ...value, labels: [...value.labels, next] }); setLabel(''); }}>添加</Button></div><div className="axc-tags">{value.labels.map(item => <Tag key={item} size="small" closable onClose={() => onChange({ ...value, labels: value.labels.filter(existing => existing !== item) })}>{item}</Tag>)}</div></FieldRow>
    <FieldRow label="决策结果" path={[...path, 'decision']} issues={issues}><Select value={value.decision ?? ''} placeholder="不选" optionList={[{ value: '', label: '不选' }, ...host.decisionLevels.map(level => ({ value: level.id, label: `${level.label}（${level.id}）` }))]} onChange={decision => onChange({ ...value, decision: String(decision || '') || null })} /></FieldRow>
    <FieldRow label="命中后中断" path={[...path, 'interrupt']} issues={issues}><Checkbox checked={value.interrupt} onChange={event => onChange({ ...value, interrupt: Boolean(event.target.checked) })}>中断后续策略</Checkbox></FieldRow>
  </>;
}
