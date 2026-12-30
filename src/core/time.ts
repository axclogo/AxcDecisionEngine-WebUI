import { formatSeconds } from './variable';

/** Host-timezone time helpers shared by forms, lists and trace queries. / 按宿主时区处理时间的工具。 */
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
  // Seconds are optional in the input (`HH:mm`), never in the output. / 输入可省略秒，输出总带秒。
  const match = local.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?(?:\.(\d+))?$/);
  if (!match) return local;
  const fraction = match[3] ? `.${match[3].slice(0, 3).padEnd(3, '0')}` : '';
  return `${match[1]}:${match[2] ?? '00'}${fraction}${offsetText}`;
}
/** `yyyy-MM-dd HH:mm:ss` in the host timezone; unparsable input is returned unchanged. */
export function formatHostDateTime(value: string, timeZone: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}
/**
 * Why a trace query range is invalid, or `null` when it can be sent: measured in `timeZone`, with `to` covering its
 * whole second, as sent; `maxMs` is the longest span the host accepts.
 */
export function validateRange(from: string, to: string, timeZone: string, maxMs: number): string | null {
  if (!from || !to) return '开始时间和结束时间必填。';
  const start = Date.parse(toRfc3339(from, timeZone));
  const end = Date.parse(toRfc3339(to, timeZone));
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '请输入有效的开始时间和结束时间。';
  if (end <= start) return '结束时间必须晚于开始时间。';
  if (end + 999 - start > maxMs) return `筛选时间范围最长为 ${formatSeconds(maxMs / 1000)}。`;
  return null;
}
