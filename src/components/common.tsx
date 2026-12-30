import { cloneElement, isValidElement, useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { Banner, Button, DatePicker, Input, InputNumber, Select, Tag, TextArea, Tooltip, Typography } from '@douyinfe/semi-ui';
import { IconInfoCircle } from '@douyinfe/semi-icons';
import { JsonEditor, type JsonContent, type JsonValue } from '@axclogo/uikit/json-editor';
import type { Issue, IssuePath } from '../core/protocol';
import { formatIssue, issueAt } from '../core/issues';
import { useIssueMessages } from '../provider';
import { TIME_UNIT_LABELS } from '../core/variable';
import type { LogEntry, Paged, TimeUnit } from '../core/protocol';
import { formatHostDateTime } from '../core/time';
import '@axclogo/uikit/json-editor/styles.css';

/** Semi controls that take `size` and `validateStatus`; other children are passed through untouched. */
const SIZED_CONTROLS: readonly unknown[] = [Input, InputNumber, Select, TextArea, DatePicker];

/** Placeholder that tells the user what to enter, derived from the field label. */
function placeholderFor(type: unknown, label: string | undefined): string | undefined {
  if (!label) return undefined;
  if (type === Select || type === DatePicker) return `请选择${label}`;
  if (type === Input || type === InputNumber || type === TextArea) return `请输入${label}`;
  return undefined;
}

/**
 * Decorates a Semi control with the small editor size, the error status and a label-derived placeholder,
 * unless the caller set them.
 */
export function decorateControl(children: ReactNode, invalid: boolean, extra: Record<string, unknown> = {}, label?: string): ReactNode {
  if (!isValidElement(children) || typeof children.type === 'string') return children;
  const props = children.props as Record<string, unknown>;
  const semi = SIZED_CONTROLS.includes(children.type);
  return cloneElement(children as ReactElement<Record<string, unknown>>, {
    ...extra,
    ...(semi ? {
      size: props.size ?? 'small',
      validateStatus: props.validateStatus ?? (invalid ? 'error' : undefined),
      placeholder: props.placeholder ?? placeholderFor(children.type, label),
    } : {}),
  });
}

/** Info icon whose tooltip explains a field; the text also describes the control for assistive technology. */
export function InfoTip({ content, id }: { content: ReactNode; id?: string }) {
  return <>
    <Tooltip content={<div className="axc-info-content">{content}</div>} position="top">
      <span className="axc-info" tabIndex={0} role="img" aria-label="说明"><IconInfoCircle size="small" aria-hidden /></span>
    </Tooltip>
    {id && <span id={id} className="axc-visually-hidden">{content}</span>}
  </>;
}

/**
 * Shows an error message in a Tooltip while the field is hovered or focused, so errors never add height.
 * The message also stays in a visually hidden alert that the control references.
 * 错误信息只在悬停或聚焦时以 Tooltip 展示，不增加行高；同时保留一个视觉隐藏的 alert 供辅助技术读取。
 */
export function ErrorTip({ message, errorId, children }: { message?: ReactNode; errorId: string; children: ReactNode }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  return <Tooltip content={message} trigger="custom" visible={Boolean(message) && (hovered || focused)}>
    <div className="axc-field-tip" tabIndex={-1} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} onFocus={() => setFocused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
      {children}
      {message ? <span className="axc-visually-hidden" id={errorId} role="alert">{message}</span> : null}
    </div>
  </Tooltip>;
}

export function FieldRow({ label, required, path, issues = [], hint, invalid: invalidProp, stacked = false, extra, children }: { label: string; required?: boolean; path?: IssuePath; issues?: Issue[]; hint?: ReactNode; invalid?: boolean; /** Label above a full-width control, for wide editors such as conditions. */ stacked?: boolean; /** Content at the end of the label line, such as a help button. */ extra?: ReactNode; children: ReactNode }) {
  const messages = useIssueMessages();
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const matched = path ? issueAt(issues, path) : [];
  const invalid = Boolean(invalidProp) || matched.length > 0;
  const describedBy = [hint ? hintId : '', matched.length ? errorId : ''].filter(Boolean).join(' ') || undefined;
  const control = isValidElement(children) && typeof children.type !== 'string'
    ? decorateControl(children, invalid, {
      'aria-label': (children.props as Record<string, unknown>)['aria-label'] ?? label,
      'aria-labelledby': id,
      'aria-invalid': invalid || undefined,
      'aria-required': required || undefined,
      'aria-describedby': describedBy,
    }, label)
    : children;
  const message = matched.length > 0 ? matched.map((issue, i) => <div key={i}>{formatIssue(issue, messages)}</div>) : undefined;
  return <div className={stacked ? 'axc-field-row axc-field-row-stacked' : 'axc-field-row'}>
    <span className="axc-field-label"><span id={id}>{required && <span className="axc-decision-required" aria-hidden="true">*</span>}{label}</span>{hint && <InfoTip content={hint} id={hintId} />}{extra && <span className="axc-field-extra">{extra}</span>}</span>
    <div className="axc-field-control" role="group" aria-labelledby={id} aria-invalid={invalid || undefined} aria-describedby={describedBy}>
      <ErrorTip message={message} errorId={errorId}>{control}</ErrorTip>
    </div>
  </div>;
}

export function IssueList({ issues, title = '问题' }: { issues: Issue[]; title?: string }) {
  const messages = useIssueMessages();
  if (!issues.length) return <div className="axc-success">没有问题</div>;
  return <section className="axc-issues" aria-label={title}><Typography.Title heading={5}>{title}（{issues.length}）</Typography.Title>{issues.map((issue, i) => <div className="axc-issue" key={`${JSON.stringify(issue.path)}-${issue.code}-${i}`}><Tag color="red" size="small">{issue.code}</Tag><Typography.Text type="danger">{formatIssue(issue, messages)}</Typography.Text><Typography.Text type="tertiary" size="small">{JSON.stringify(issue.path)}</Typography.Text></div>)}</section>;
}

export function Notice({ children, type = 'info' }: { children: ReactNode; type?: 'info' | 'warning' | 'danger' | 'success' }) {
  if (!children) return null;
  return <Banner type={type} fullMode={false} bordered closeIcon={null} description={children} />;
}

export function ErrorMessage({ error }: { error: unknown }) {
  if (!error) return null;
  return <Notice type="danger">{String(error instanceof Error ? error.message : error)}</Notice>;
}

/** A count and a unit chosen from `units` (the first unit when there is no value yet). */
export function DurationInput<U extends TimeUnit>({ value, onChange, countMin = 1, countMax, units, disabled }: { value?: { count: number; unit: U } | null; onChange: (value: { count: number; unit: U }) => void; countMin?: number; countMax?: number; units: readonly U[]; disabled?: boolean }) {
  const unit = value?.unit ?? units[0];
  return <span className="axc-inline"><InputNumber size="small" innerButtons style={{ width: 96 }} aria-label="数量" value={value?.count ?? 1} min={countMin} max={countMax} disabled={disabled} onChange={count => onChange({ count: Number(count), unit })} /><Select size="small" style={{ width: 96 }} aria-label="单位" value={unit} optionList={units.map(item => ({ value: item, label: TIME_UNIT_LABELS[item] }))} disabled={disabled} onChange={next => onChange({ count: value?.count ?? 1, unit: next as U })} /></span>;
}
const pad = (value: number) => String(value).padStart(2, '0');
/** Reads a `yyyy-MM-dd[THH:mm[:ss]]` wall-clock string into a Date with the same local fields. */
function wallClockDate(value: string): Date | undefined {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!match) return undefined;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4] ?? 0), Number(match[5] ?? 0), Number(match[6] ?? 0));
}
/** Writes the local fields of a Date back as a wall-clock string (`yyyy-MM-dd` or `yyyy-MM-ddTHH:mm:ss`). */
function wallClockText(date: Date, withTime: boolean): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return withTime ? `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` : day;
}

/**
 * Semi DatePicker over a wall-clock string. The string carries no timezone: the host decides how to interpret it,
 * so the picker only maps its local fields and never shifts the value through the browser timezone.
 * 基于 Semi DatePicker 的墙上时间输入；字符串不带时区，由宿主解释，组件不经过浏览器时区换算。
 */
export function DateTimeInput({ value, onChange, type = 'dateTime', label, placeholder, size = 'small', validateStatus, style, ...aria }: {
  value: string; onChange: (value: string) => void; type?: 'date' | 'dateTime'; label: string; placeholder?: string;
  size?: 'small' | 'default'; validateStatus?: 'error'; style?: CSSProperties;
  'aria-labelledby'?: string; 'aria-invalid'?: boolean; 'aria-required'?: boolean; 'aria-describedby'?: string;
}) {
  const labelId = useId();
  const withTime = type === 'dateTime';
  return <div className="axc-date-input">
    <span id={labelId} className="axc-visually-hidden">{label}</span>
    <DatePicker
      type={type}
      size={size}
      density="compact"
      format={withTime ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd'}
      placeholder={placeholder ?? (withTime ? '请选择日期时间' : '请选择日期')}
      style={{ width: '100%', ...style }}
      value={value ? wallClockDate(value) : undefined}
      validateStatus={validateStatus}
      aria-invalid={aria['aria-invalid']}
      aria-required={aria['aria-required']}
      aria-describedby={aria['aria-describedby']}
      aria-labelledby={aria['aria-labelledby'] ?? labelId}
      onChange={date => onChange(date instanceof Date ? wallClockText(date, withTime) : '')}
    />
  </div>;
}

export function JsonValueEditor({ value, onChange, readOnly = false, label = 'JSON', 'aria-label': ariaLabel }: { value: unknown; onChange?: (value: JsonValue) => void; readOnly?: boolean; label?: string; 'aria-label'?: string }) {
  const [content, setContent] = useState<JsonContent>(() => ({ kind: 'value', value: value as JsonValue }));
  const focused = useRef(false);
  const lastEmitted = useRef<string>();
  useEffect(() => {
    const serialized = JSON.stringify(value);
    if (readOnly || !focused.current || serialized !== lastEmitted.current) setContent({ kind: 'value', value: value as JsonValue });
  }, [value, readOnly]);
  return <JsonEditor
    aria-label={ariaLabel ?? label}
    content={content}
    onChange={next => setContent(next)}
    onValidValueChange={next => { lastEmitted.current = JSON.stringify(next); onChange?.(next); }}
    onFocus={() => { focused.current = true; }}
    onBlur={() => { focused.current = false; }}
    defaultMode="json"
    readOnly={readOnly}
    jsonHeight={180}
  />;
}

export function ReadonlyJson({ value, label = 'JSON' }: { value: unknown; label?: string }) { return <JsonValueEditor value={value} readOnly label={label} />; }

/**
 * Clickable cell text aligned with the column header, like a UIKit table cell: a Semi text link with button
 * semantics instead of a padded borderless button.
 * 与表头左对齐的可点击单元格文字：使用 Semi 文本链接并提供按钮语义，而不是带内边距的按钮。
 */
export function CellLink({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  const activate = (event: { stopPropagation(): void; preventDefault(): void }) => { event.stopPropagation(); event.preventDefault(); onClick(); };
  return <Typography.Text link={{ role: 'button', tabIndex: 0, onClick: activate, onKeyDown: event => { if (event.key === 'Enter' || event.key === ' ') activate(event); } }}>{children}</Typography.Text>;
}

/** Compact number input for inline sentences in editors: small, narrow and with inner stepper buttons. */
export function InlineNumber(props: ComponentProps<typeof InputNumber>) {
  return <InputNumber size="small" innerButtons {...props} style={{ width: 96, ...props.style }} />;
}

const LOG_ACTIONS: Record<LogEntry['action'], string> = { create: '新建', update: '修改', remove: '删除', status: '状态', priority: '优先级' };
/** Change log of a variable or strategy, from the host's `log` route. / 变量或策略的变更记录。 */
export function ChangeLog({ log, timezone }: { log: { data?: Paged<LogEntry>; isLoading: boolean; error: Error | null; refetch(): unknown }; timezone: string }) {
  if (log.isLoading) return <p role="status">加载中…</p>;
  if (log.error) return <Notice type="danger">变更记录加载失败：{log.error.message} <Button size="small" onClick={() => void log.refetch()}>重试</Button></Notice>;
  if (!log.data?.items.length) return <p>暂无记录。</p>;
  return <>{log.data.items.map((entry, index) => <div key={`${entry.at}-${index}`}><Tag size="small">{LOG_ACTIONS[entry.action] ?? entry.action}</Tag> {formatHostDateTime(entry.at, timezone)} · {entry.actor} · {entry.summary}</div>)}</>;
}
