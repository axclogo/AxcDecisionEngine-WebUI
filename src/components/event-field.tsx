import { Input, InputNumber, Select } from '@douyinfe/semi-ui';
import type { HostCatalog, JsonObject, JsonValue } from '../core/protocol';
import { formatHostDateTime, toRfc3339 } from '../core/time';
import { DateTimeInput, FieldRow, JsonValueEditor } from './common';

export function EventField({ field, host, value, onChange, label, invalid }: {
  field: string; host: HostCatalog; value: JsonValue | undefined;
  onChange: (value: JsonValue) => void; label?: string; invalid?: boolean;
}) {
  const descriptor = host.fields[field];
  const name = label ?? descriptor?.label ?? field;
  let control;
  if (!descriptor) control = <Input aria-label={name} value={typeof value === 'string' ? value : ''} onChange={onChange} placeholder="目录中未定义的字段" />;
  else switch (descriptor.dataType) {
    case 'number':
      control = <InputNumber aria-label={name} value={typeof value === 'number' ? value : undefined} onChange={next => onChange(next === null ? null : Number(next))} placeholder="请输入数字" size="small" innerButtons style={{ width: '100%' }} />;
      break;
    case 'boolean':
      control = <Select aria-label={name} value={value === true ? 'true' : value === false ? 'false' : undefined} optionList={[{ value: 'true', label: 'true' }, { value: 'false', label: 'false' }]} placeholder="请选择布尔值" style={{ width: '100%' }} onChange={next => onChange(next === 'true')} />;
      break;
    case 'enum':
      control = <Select aria-label={name} value={typeof value === 'string' ? value : undefined} optionList={(descriptor.options ?? []).map(option => ({ value: option, label: option }))} placeholder="请选择枚举值" style={{ width: '100%' }} showClear onChange={next => onChange(next ?? null)} />;
      break;
    case 'date':
      control = <DateTimeInput type="date" label={name} validateStatus={invalid ? 'error' : undefined} value={typeof value === 'string' ? value : ''} onChange={onChange} />;
      break;
    case 'datetime':
      control = <DateTimeInput label={name} validateStatus={invalid ? 'error' : undefined} value={typeof value === 'string' && value ? formatHostDateTime(value, host.timezone).replace(' ', 'T') : ''} onChange={next => onChange(next ? toRfc3339(next, host.timezone) : null)} />;
      break;
    case 'array':
      control = <JsonValueEditor label={name} value={value ?? []} onChange={onChange} />;
      break;
    default:
      control = <Input aria-label={name} value={typeof value === 'string' ? value : value == null ? '' : String(value)} onChange={onChange} showClear placeholder="请输入文本" />;
  }
  return <FieldRow label={name} invalid={invalid}>{control}</FieldRow>;
}

/**
 * The fields of one event record, each with the control for its host data type. `markMissing` flags fields that
 * have no value yet. / 按宿主数据类型编辑一条事件记录的全部字段。
 */
export function EventRecordForm({ host, eventCode, value, onChange, markMissing = false }: { host: HostCatalog; eventCode: string; value: JsonObject; onChange: (value: JsonObject) => void; markMissing?: boolean }) {
  return <div className="axc-form-grid">{(host.events[eventCode]?.fields ?? []).map(field => <EventField key={field} host={host} field={field} value={value[field]}
    invalid={markMissing && (value[field] === undefined || value[field] === null)} onChange={next => onChange({ ...value, [field]: next })} />)}</div>;
}
