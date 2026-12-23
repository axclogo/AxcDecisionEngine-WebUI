import { Input, InputNumber, Select } from '@douyinfe/semi-ui';
import type { HostCatalog } from '../core/protocol';
import { DateTimeInput, FieldRow, JsonValueEditor } from './common';

function timezoneOffset(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(date);
  const offset = parts.find(part => part.type === 'timeZoneName')?.value ?? 'GMT';
  return offset === 'GMT' ? '+00:00' : offset.replace(/^GMT(?=[+-])/, '');
}

/** 将墙上时间输入（yyyy-MM-ddTHH:mm:ss）序列化为宿主时区的 RFC 3339 时间；避免依赖浏览器本地时区。
 * Serializes a wall-clock input (yyyy-MM-ddTHH:mm:ss) in the host timezone, independent of the browser timezone. */
export function toRfc3339(local: string, timeZone: string): string {
  if (!local) return '';
  const [datePart, timePart = '00:00:00'] = local.split('T');
  const [year, month, day] = datePart.split('-').map(Number);
  const [hour, minute, secondText = '0'] = timePart.split(':');
  const second = Number.parseInt(secondText, 10);
  const wallTime = Date.UTC(year, month - 1, day, Number(hour), Number(minute), second);
  let instant = wallTime;
  let offsetText = '+00:00';
  for (let attempt = 0; attempt < 3; attempt++) {
    offsetText = timezoneOffset(new Date(instant), timeZone);
    const match = offsetText.match(/([+-])(\d{2}):(\d{2})/)!;
    const offsetMs = (Number(match[2]) * 60 + Number(match[3])) * 60_000 * (match[1] === '+' ? 1 : -1);
    const next = wallTime - offsetMs;
    if (next === instant) break;
    instant = next;
  }
  const match = local.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/);
  if (!match) return local;
  const fraction = match[2] ? `.${match[2].slice(0, 3).padEnd(3, '0')}` : '';
  return `${match[1]}${fraction}${offsetText}`;
}

export function formatHostDateTime(value: string, timeZone: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

export function EventField({ field, host, value, onChange, label, invalid }: {
  field: keyof HostCatalog['fields'] | string; host: HostCatalog; value: unknown;
  onChange: (value: unknown) => void; label?: string; invalid?: boolean;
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
      control = <DateTimeInput label={name} validateStatus={invalid ? 'error' : undefined} value={typeof value === 'string' ? value.slice(0, 19).replace('Z', '') : ''} onChange={next => onChange(next ? toRfc3339(next, host.timezone) : null)} />;
      break;
    case 'array':
      control = <JsonValueEditor label={name} value={value ?? []} onChange={onChange} />;
      break;
    default:
      control = <Input aria-label={name} value={typeof value === 'string' ? value : value == null ? '' : String(value)} onChange={onChange} showClear placeholder="请输入文本" />;
  }
  return <FieldRow label={name} invalid={invalid}>{control}</FieldRow>;
}
