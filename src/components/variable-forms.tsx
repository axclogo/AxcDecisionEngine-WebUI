import { useMemo, useState } from 'react';
import { ConditionEditor, emptyCondition, type ConditionField, type ConditionValue } from '@axclogo/uikit/condition';
import { CodeEditor } from '@axclogo/uikit/code-editor';
import { Button, Descriptions, Input, Select, Tabs, Tag, Typography } from '@douyinfe/semi-ui';
import type { AggregateSpec, DataType, Duration, ExpressionSpec, FailurePolicy, HostCatalog, Issue, IssuePath, LookupSpec, Scope, ScriptSpec, TestResult, TrendAlgorithm, TrendResult, TrendSpec, TimeUnit, ValueType } from '../core/protocol';
import { aggregationTargets, changeAggregation, changeTrendAlgorithm, changeWindow, durationSeconds, formatSeconds, KIND_LABELS, NATURAL_UNITS, providerOutputType, selectedChannel, seriesPointCount, sharedFields, TIME_UNIT_LABELS, zeroValue } from '../core/variable';
import { FieldRow, InputNumber, JsonValueEditor, Notice, ReadonlyJson } from './common';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/code-editor/styles.css';

type FormProps<T> = {
  spec: T; host: HostCatalog; issues: Issue[]; disabled?: boolean;
  onChange: (spec: T) => void; notice?: (message: string) => void;
};
const path = (prefix: IssuePath, ...parts: Array<string | number>): IssuePath => [...prefix, ...parts];
const relativeIssues = (issues: Issue[], prefix: IssuePath): Issue[] => issues.filter(issue => prefix.every((part, index) => issue.path[index] === part)).map(issue => ({ ...issue, path: issue.path.slice(prefix.length) }));
const outputTypes: ValueType[] = ['string', 'number', 'boolean', 'date', 'datetime', 'array'];
const trendLabels: Record<TrendAlgorithm, string> = { mom: '环比', yoy: '同比', half: '前后半段对比', slope: '线性斜率', streak: '连续上升/下降' };
const trendFormulas: Record<TrendAlgorithm, string> = {
  mom: '本期 ÷ 上一期 − 1', yoy: '本期 ÷ 往前偏移后的同期 − 1',
  half: '后一半 ÷ 前一半 − 1（前后半段分别求和）', slope: '最小二乘斜率 ÷ 均值', streak: '从最近一个点往前连续同向变化的点数（下降为负）',
};

export function conditionFields(host: HostCatalog, names: string[]): ConditionField[] {
  const fields: ConditionField[] = [];
  for (const name of names) {
    const field = host.fields[name];
    if (!field) continue;
    if (field.dataType === 'enum' || field.dataType === 'array') fields.push({ name, label: field.label, dataType: field.dataType, options: (field.options ?? []).map(value => ({ value, label: value })) });
    else if (field.dataType === 'string') fields.push({ name, label: field.label, dataType: 'string' });
    else fields.push({ name, label: field.label, dataType: field.dataType });
  }
  return fields;
}

function conditionDraft(value: unknown): ConditionValue {
  const candidate = value as Partial<ConditionValue> | null;
  return candidate && (candidate.combinator === 'and' || candidate.combinator === 'or') && typeof candidate.not === 'boolean' && Array.isArray(candidate.rules)
    ? candidate as ConditionValue : emptyCondition();
}

function ScopeFields({ host, value, prefix, onChange, disabled, numericOnly = false, issues, notice }: {
  host: HostCatalog; value: Scope; prefix: IssuePath; onChange: (scope: Scope) => void;
  disabled?: boolean; numericOnly?: boolean; issues: Issue[]; notice?: (message: string) => void;
}) {
  const shared = sharedFields(host, value.events);
  const functions = Object.entries(host.aggregations).filter(([name, item]) => (!numericOnly || ['count', 'sum', 'distinct'].includes(name)) && item.output === 'number').map(([name, item]) => ({ value: name, label: item.label }));
  const targets = aggregationTargets(host, value.function, value.events);
  const needsTarget = host.aggregations[value.function]?.targetTypes != null;
  const changeEvents = (events: string[]) => {
    const nextShared = sharedFields(host, events);
    const removed = [...value.groupBy.filter(field => !nextShared.includes(field))];
    let target = value.target;
    if (target && !aggregationTargets(host, value.function, events).includes(target)) { removed.push(target); target = undefined; }
    const next: Scope = { ...value, events, groupBy: value.groupBy.filter(field => nextShared.includes(field)) };
    if (target) next.target = target; else delete next.target;
    onChange(next);
    if (removed.length) notice?.(`已清除不再可用的字段：${removed.join('、')}`);
  };
  return <div className="axc-variable-scope">
    <FieldRow label="事件" required path={path(prefix, 'events')} issues={issues}>
      <span className="axc-inline"><span>在</span><Select multiple style={{ minWidth: 220 }} value={value.events} disabled={disabled} optionList={Object.entries(host.events).map(([id, event]) => ({ value: id, label: event.label }))} onChange={events => changeEvents(events as string[])} /><span>事件发生时</span></span>
    </FieldRow>
    <FieldRow label="前置条件" path={path(prefix, 'precondition')} issues={issues} hint="只统计满足条件的事件；没有规则时存 null。">
      <ConditionEditor fields={conditionFields(host, shared)} value={conditionDraft(value.precondition)} additionalIssues={relativeIssues(issues, path(prefix, 'precondition'))} allowEmpty readOnly={disabled} onChange={condition => onChange({ ...value, precondition: condition.rules.length ? condition : null })} />
    </FieldRow>
    <FieldRow label="分组与统计" required path={path(prefix, 'groupBy')} issues={issues}>
      <span className="axc-inline"><span>按</span><Select multiple style={{ minWidth: 180 }} value={value.groupBy} disabled={disabled} optionList={shared.map(field => ({ value: field, label: host.fields[field]?.label ?? field }))} onChange={fields => onChange({ ...value, groupBy: fields as string[] })} /><span>分组，统计</span><Select value={value.function} disabled={disabled} optionList={functions} onChange={fn => {
        const next = changeAggregation(value, String(fn));
        const removedTarget = next.target && !aggregationTargets(host, String(fn), value.events).includes(next.target) ? next.target : undefined;
        if (removedTarget) delete next.target;
        onChange(next);
        if (removedTarget) notice?.(`已清除不再可用的字段：${removedTarget}`);
      }} />{needsTarget && <><span>对象</span><Select style={{ minWidth: 140 }} value={value.target} disabled={disabled} placeholder="选择字段" optionList={targets.map(field => ({ value: field, label: host.fields[field]?.label ?? field }))} onChange={target => onChange({ ...value, target: String(target) })} /></>}{value.function === 'top_n' && <><span>取前</span><InputNumber value={value.topN ?? 5} min={host.aggregations.top_n?.topN?.min ?? 1} max={host.aggregations.top_n?.topN?.max} disabled={disabled} onChange={topN => onChange({ ...value, topN: Number(topN) })} /><span>个</span></>}</span>
    </FieldRow>
  </div>;
}

function Freshness({ spec, host, prefix, onChange, disabled, previous = false, issues, defaultMaxLag }: {
  spec: AggregateSpec | TrendSpec; host: HostCatalog; prefix: IssuePath;
  onChange: (spec: AggregateSpec | TrendSpec) => void; disabled?: boolean; previous?: boolean; issues: Issue[];
  defaultMaxLag: () => AggregateSpec['maxLag'] | undefined;
}) {
  const limit = 'window' in spec
    ? spec.window.type === 'unbounded' ? null : durationSeconds(spec.window)
    : durationSeconds(spec.algorithm === 'mom' || spec.algorithm === 'yoy' ? spec.period ?? { count: 1, unit: 'day' } : spec.interval ?? { count: 1, unit: 'day' });
  const channel = selectedChannel(host, spec.maxLag);
  if (previous) return <Notice>上一周期按完整周期取值，上一周期还没统计完时按取值失败处理。</Notice>;
  const setLag = (maxLag: AggregateSpec['maxLag']) => onChange({ ...spec, maxLag } as AggregateSpec | TrendSpec);
  return <FieldRow label="数据新鲜度" path={path(prefix, 'maxLag')} issues={issues} hint={<>上限：{limit === null ? '无' : formatSeconds(limit)}。{channel && <>宿主将走「{channel.label}」。</>}</>}>
    <span className="axc-inline"><span>数据</span><Select value={spec.maxLag === null ? 'none' : 'lag'} disabled={disabled} optionList={[{ value: 'none', label: '不限' }, { value: 'lag', label: '最多延迟' }]} onChange={mode => {
      if (mode === 'none') setLag(null);
      else if (spec.maxLag === null) setLag(defaultMaxLag() ?? { count: 1, unit: 'minute' });
    }} />{spec.maxLag && <><InputNumber value={spec.maxLag.count} min={1} disabled={disabled} onChange={count => setLag({ ...spec.maxLag!, count: Number(count) })} /><Select value={spec.maxLag.unit} disabled={disabled} optionList={(Object.keys(TIME_UNIT_LABELS) as Array<keyof typeof TIME_UNIT_LABELS>).map(unit => ({ value: unit, label: TIME_UNIT_LABELS[unit] }))} onChange={unit => setLag({ ...spec.maxLag!, unit: unit as TimeUnit })} /><span>，超过按取值失败处理</span></>}</span>
  </FieldRow>;
}

export function AggregateForm({ spec, host, issues, disabled, onChange, notice, prefillMaxLag }: FormProps<AggregateSpec> & { prefillMaxLag: () => AggregateSpec['maxLag'] | undefined }) {
  const originalUnbounded = disabled && spec.window.type === 'unbounded';
  const changeType = (type: AggregateSpec['window']['type']) => {
    const result = changeWindow(spec, type, spec.window.type === 'unbounded' ? 'day' : spec.window.unit);
    onChange(result.spec);
    if (result.notice) notice?.(result.notice);
  };
  const units = (Object.keys(TIME_UNIT_LABELS) as TimeUnit[]).map(unit => ({ value: unit, label: TIME_UNIT_LABELS[unit] }));
  const windowOptions: Array<{ value: AggregateSpec['window']['type']; label: string }> = [{ value: 'near', label: '近' }, { value: 'current', label: '本' }, { value: 'previous', label: '上一' }, ...(disabled ? [] : [{ value: 'unbounded' as const, label: '不限' }])];
  return <section>
    <ScopeFields host={host} value={spec} prefix={['spec']} issues={issues} disabled={disabled} notice={notice} onChange={scope => onChange({ ...spec, ...scope })} />
    <FieldRow label="时间窗口" path={['spec', 'window']} issues={issues} hint={spec.window.type === 'unbounded' ? '从启用起一直累计；建好后只能改名称和描述。' : undefined}>
      <span className="axc-inline"><Select value={spec.window.type} disabled={disabled} optionList={windowOptions} onChange={type => changeType(type as AggregateSpec['window']['type'])} />
        {spec.window.type === 'near' && <><InputNumber value={spec.window.count} min={1} disabled={disabled} onChange={count => onChange({ ...spec, window: { type: 'near', count: Number(count), unit: spec.window.type === 'near' ? spec.window.unit : 'day' } })} /><Select value={spec.window.unit} disabled={disabled} optionList={units} onChange={unit => onChange({ ...spec, window: { type: 'near', count: spec.window.type === 'near' ? spec.window.count : 1, unit: unit as TimeUnit } })} /></>}
        {(spec.window.type === 'current' || spec.window.type === 'previous') && <Select value={spec.window.unit} disabled={disabled} optionList={NATURAL_UNITS.map(unit => ({ value: unit, label: TIME_UNIT_LABELS[unit] }))} onChange={unit => onChange({ ...spec, window: { type: spec.window.type as 'current' | 'previous', count: 1, unit: unit as TimeUnit } })} />}
      </span>
    </FieldRow>
    {originalUnbounded && <Notice type="warning">不限窗口建好后只能改名称和描述。</Notice>}
    <Freshness spec={spec} host={host} prefix={['spec']} previous={spec.window.type === 'previous'} disabled={disabled} issues={issues} onChange={next => onChange(next as AggregateSpec)} defaultMaxLag={prefillMaxLag} />
  </section>;
}

export function TrendForm({ spec, host, issues, disabled, onChange, notice, engine, code, prefillMaxLag }: FormProps<TrendSpec> & { engine: DecisionEngineLike; code: string; prefillMaxLag: () => AggregateSpec['maxLag'] | undefined }) {
  const [series, setSeries] = useState('10, 20, 30, 40, 60, 80, 100, 120');
  const [periods, setPeriods] = useState({ current: '130', previous: '100' });
  const [result, setResult] = useState<TrendResult | null>(null);
  const [trialError, setTrialError] = useState('');
  const sequence = ['half', 'slope', 'streak'].includes(spec.algorithm);
  const points = spec.range && spec.interval ? seriesPointCount(spec) : Number.NaN;
  const changeAlgorithm = (algorithm: TrendAlgorithm) => { onChange(changeTrendAlgorithm(spec, algorithm)); setResult(null); };
  const changeDuration = (key: 'range' | 'interval' | 'period' | 'offset', value: Duration | null) => {
    if (!value) return;
    const next = { ...spec, [key]: value };
    onChange(next); setResult(null);
  };
  const run = () => {
    setTrialError('');
    try {
      const values = series.split(/[,，\s]+/).filter(Boolean).map(Number);
      if (sequence && Number.isFinite(points)) values.splice(Math.max(0, points));
      const current = Number(periods.current); const previous = Number(periods.previous);
      if ((sequence && (!values.length || values.some(value => !Number.isFinite(value)))) || (!sequence && (!periods.current.trim() || !periods.previous.trim() || !Number.isFinite(current) || !Number.isFinite(previous)))) {
        setResult(null);
        setTrialError(sequence ? '请输入至少一个有效数字，多个数字用逗号分隔。' : '本期和对比期都必须填写有效数字。');
        return;
      }
      setResult(sequence ? engine.trendFromSeries(spec.algorithm, values, spec.thresholds, spec.minTotal) : engine.trendFromPeriods(current, previous, spec.thresholds, spec.minTotal));
    } catch (error) { setResult(null); setTrialError(error instanceof Error ? error.message : String(error)); }
  };
  const pointText = Number.isFinite(points) ? String(points) : '—';
  const chart = useMemo(() => {
    const values = series.split(/[,，\s]+/).filter(Boolean).map(Number).filter(Number.isFinite).slice(0, Math.max(0, points || 0));
    if (values.length < 2) return null;
    const min = Math.min(...values); const max = Math.max(...values); const span = max - min || 1;
    return values.map((value, index) => `${20 + index * 560 / (values.length - 1)},${100 - (value - min) * 80 / span}`).join(' ');
  }, [series, points]);
  return <section>
    <ScopeFields host={host} value={spec.scope} prefix={['spec', 'scope']} issues={issues} disabled={disabled} numericOnly notice={notice} onChange={scope => onChange({ ...spec, scope })} />
    <FieldRow label="趋势判定" path={['spec', 'algorithm']} issues={issues} hint={trendFormulas[spec.algorithm]}>
      <span className="axc-inline"><span>算法</span><Select value={spec.algorithm} disabled={disabled} optionList={(Object.keys(trendLabels) as TrendAlgorithm[]).map(algorithm => ({ value: algorithm, label: trendLabels[algorithm] }))} onChange={algorithm => changeAlgorithm(algorithm as TrendAlgorithm)} /><code>{trendFormulas[spec.algorithm]}</code></span>
    </FieldRow>
    {(spec.algorithm === 'mom' || spec.algorithm === 'yoy') && <FieldRow label="比较周期" path={['spec', 'period']} issues={issues}>
      <span className="axc-inline"><span>近</span><InputNumber value={spec.period?.count} min={1} disabled={disabled} onChange={count => changeDuration('period', { count: Number(count), unit: spec.period?.unit ?? 'day' })} /><Select value={spec.period?.unit ?? 'day'} disabled={disabled} optionList={(Object.keys(TIME_UNIT_LABELS) as Array<keyof typeof TIME_UNIT_LABELS>).map(unit => ({ value: unit, label: TIME_UNIT_LABELS[unit] }))} onChange={unit => changeDuration('period', { count: spec.period?.count ?? 1, unit: unit as TimeUnit })} />{spec.algorithm === 'mom' ? <span>对比再往前同样长的一段</span> : <><span>对比往前</span><InputNumber value={spec.offset?.count} min={1} disabled={disabled} onChange={count => changeDuration('offset', { count: Number(count), unit: spec.offset?.unit ?? 'year' })} /><Select value={spec.offset?.unit ?? 'year'} disabled={disabled} optionList={(Object.keys(TIME_UNIT_LABELS) as Array<keyof typeof TIME_UNIT_LABELS>).map(unit => ({ value: unit, label: TIME_UNIT_LABELS[unit] }))} onChange={unit => changeDuration('offset', { count: spec.offset?.count ?? 1, unit: unit as TimeUnit })} /><span>的同期</span></>}</span>
    </FieldRow>}
    {sequence && <FieldRow label="观察序列" path={['spec', 'range']} issues={issues}>
      <span className="axc-inline"><span>近</span><InputNumber value={spec.range?.count} min={1} disabled={disabled} onChange={count => changeDuration('range', { count: Number(count), unit: spec.range?.unit ?? 'day' })} /><Select value={spec.range?.unit ?? 'day'} disabled={disabled} optionList={(Object.keys(TIME_UNIT_LABELS) as Array<keyof typeof TIME_UNIT_LABELS>).map(unit => ({ value: unit, label: TIME_UNIT_LABELS[unit] }))} onChange={unit => changeDuration('range', { count: spec.range?.count ?? 1, unit: unit as TimeUnit })} /><span>，每</span><InputNumber value={spec.interval?.count} min={1} disabled={disabled} onChange={count => changeDuration('interval', { count: Number(count), unit: spec.interval?.unit ?? 'day' })} /><Select value={spec.interval?.unit ?? 'day'} disabled={disabled} optionList={(Object.keys(TIME_UNIT_LABELS) as Array<keyof typeof TIME_UNIT_LABELS>).map(unit => ({ value: unit, label: TIME_UNIT_LABELS[unit] }))} onChange={unit => changeDuration('interval', { count: spec.interval?.count ?? 1, unit: unit as TimeUnit })} /><span>一个点，共 {pointText} 个点</span></span>
    </FieldRow>}
    <FieldRow label="判定阈值" path={['spec', 'thresholds']} issues={issues}>
      <span className="axc-inline"><span>变化 ≥ +</span><InputNumber value={spec.thresholds.up} disabled={disabled} onChange={up => onChange({ ...spec, thresholds: { ...spec.thresholds, up: Number(up) } })} /><span>{spec.algorithm === 'streak' ? '次算上升，≤ −' : '% 算上升，≤ −'}</span><InputNumber value={spec.thresholds.down} disabled={disabled} onChange={down => onChange({ ...spec, thresholds: { ...spec.thresholds, down: Number(down) } })} /><span>{spec.algorithm === 'streak' ? '次算下降，其余持平' : '% 算下降，其余持平'}</span></span>
    </FieldRow>
    <FieldRow label="最少样本" path={['spec', 'minTotal']} issues={issues}><span className="axc-inline"><span>总量少于</span><InputNumber value={spec.minTotal} min={0} disabled={disabled} onChange={minTotal => onChange({ ...spec, minTotal: Number(minTotal) })} /><span>时输出“数据不足”</span></span></FieldRow>
    <Freshness spec={spec} host={host} prefix={['spec']} disabled={disabled} issues={issues} onChange={next => onChange(next as TrendSpec)} defaultMaxLag={prefillMaxLag} />
    <Notice>{code || '<编码>'}.value: number|null；{code || '<编码>'}.category: up|down|flat|insufficient</Notice>
    <section aria-label="趋势试算">
      <Typography.Title heading={5}>试算</Typography.Title>
      {sequence ? <><FieldRow label="数字序列" invalid={Boolean(trialError)} hint={`按当前 N 取点（当前 ${pointText} 个）。`}><Input aria-label="数字序列" value={series} onChange={value => { setSeries(value); setTrialError(''); }} disabled={disabled} /></FieldRow><div className="axc-inline"><Button size="small" disabled={disabled} onClick={() => { setSeries(Array.from({ length: Math.max(2, Math.min(engine.PROTOCOL_CONSTANTS.seriesPoints.max, points || 2)) }, (_, index) => index + 1).join(', ')); setResult(null); }}>上升样例</Button><Button size="small" disabled={disabled} onClick={() => { setSeries(Array.from({ length: Math.max(2, Math.min(engine.PROTOCOL_CONSTANTS.seriesPoints.max, points || 2)) }, (_, index) => 100 - index).join(', ')); setResult(null); }}>下降样例</Button><Button size="small" disabled={disabled} onClick={() => { setSeries('1'); setResult(null); }}>少样本</Button></div>{chart && <svg viewBox="0 0 600 120" role="img" aria-label="试算折线图" style={{ width: '100%', maxHeight: 140 }}><polyline points={chart} fill="none" stroke="var(--semi-color-primary)" strokeWidth="2" /></svg>}</> : <div className="axc-inline"><FieldRow label="本期" invalid={Boolean(trialError)}><Input aria-label="本期" value={periods.current} onChange={current => { setPeriods({ ...periods, current }); setTrialError(''); }} /></FieldRow><FieldRow label="对比期" invalid={Boolean(trialError)}><Input aria-label="对比期" value={periods.previous} onChange={previous => { setPeriods({ ...periods, previous }); setTrialError(''); }} /></FieldRow></div>}
      <Button disabled={disabled} onClick={run}>运行试算</Button>
      {trialError && <Notice type="danger">试算失败：{trialError}</Notice>}
      <div role="status" aria-live="polite">{result && <><Descriptions column={2} data={[{ key: 'value', value: String(result.value) }, { key: 'category', value: `category: ${result.category}` }]} /><ReadonlyJson value={result.detail} label="趋势试算明细" /></>}</div>
    </section>
  </section>;
}

type DecisionEngineLike = Pick<import('../core/protocol').DecisionEngine, 'PROTOCOL_CONSTANTS' | 'trendFromSeries' | 'trendFromPeriods'>;

function sameDefaultType(value: unknown, type: DataType): boolean {
  return type === 'array' ? Array.isArray(value) : type === 'number' ? typeof value === 'number' : type === 'boolean' ? typeof value === 'boolean' : typeof value === 'string';
}

export function LookupForm({ spec, host, issues, disabled, onChange, notice, lockProvider = false }: FormProps<LookupSpec> & { lockProvider?: boolean }) {
  const outputType = host.providers[spec.provider] ? providerOutputType(host, spec.provider, spec.config) : 'string';
  const changeProvider = (provider: string) => {
    const config = Object.fromEntries((host.providers[provider]?.config ?? []).map(item => [item.key, item.options[0]]));
    const type = providerOutputType(host, provider, config);
    const keepDefault = spec.onMissing.mode === 'default' && sameDefaultType(spec.onMissing.value, type);
    onChange({ ...spec, provider, config, onMissing: spec.onMissing.mode === 'fail' ? spec.onMissing : { mode: 'default', value: keepDefault ? spec.onMissing.value : zeroValue(type) } });
    if (!keepDefault && spec.onMissing.mode === 'default') notice?.(`输出类型变为 ${type}，默认值已重置。`);
  };
  return <section>
    <FieldRow label="取值方" required path={['spec', 'provider']} issues={issues}><span className="axc-inline"><span>从</span><Select value={spec.provider} disabled={disabled || lockProvider} style={{ minWidth: 180 }} optionList={Object.entries(host.providers).map(([id, provider]) => ({ value: id, label: provider.label }))} onChange={provider => changeProvider(String(provider))} /><span>取（输出 {outputType}）</span></span></FieldRow>
    {(host.providers[spec.provider]?.config ?? []).map(item => <FieldRow key={item.key} label={item.label} path={['spec', 'config', item.key]} issues={issues}><Select value={spec.config[item.key]} disabled={disabled || lockProvider} optionList={item.options.map(value => ({ value, label: value }))} onChange={value => {
      const selected = String(value); const config = { ...spec.config, [item.key]: selected }; const type = providerOutputType(host, spec.provider, config);
      const reset = spec.onMissing.mode === 'default' && (type !== outputType || !sameDefaultType(spec.onMissing.value, type));
      onChange({ ...spec, config, onMissing: reset ? { mode: 'default', value: zeroValue(type) } : spec.onMissing });
      if (reset) notice?.(`输出类型变为 ${type}，默认值已重置。`);
    }} /></FieldRow>)}
    <FieldRow label="查询字段" required path={['spec', 'key']} issues={issues}><span className="axc-inline"><span>用</span><Select value={spec.key} disabled={disabled} style={{ minWidth: 180 }} optionList={Object.values(host.fields).map(field => ({ value: Object.keys(host.fields).find(key => host.fields[key] === field)!, label: field.label }))} onChange={key => onChange({ ...spec, key: String(key) })} /><span>去查</span></span></FieldRow>
    <FailureControl value={spec.onMissing} type={outputType} prefix={['spec', 'onMissing']} issues={issues} disabled={disabled} onChange={onMissing => onChange({ ...spec, onMissing })} />
    {spec.onMissing.mode === 'fail' && <Notice type="warning">引用它的策略记为报错，不当作未命中。</Notice>}
  </section>;
}

function FailureControl({ value, type, prefix, issues, disabled, onChange }: { value: FailurePolicy; type: DataType; prefix: IssuePath; issues: Issue[]; disabled?: boolean; onChange: (value: FailurePolicy) => void }) {
  return <FieldRow label="出错时" required path={prefix} issues={issues}><span className="axc-inline"><Select value={value.mode} disabled={disabled} optionList={[{ value: 'default', label: '返回默认值' }, { value: 'fail', label: '按失败处理' }]} onChange={mode => onChange(mode === 'fail' ? { mode: 'fail' } : { mode: 'default', value: zeroValue(type) })} />{value.mode === 'default' && <JsonValueEditor value={value.value} label="默认值 JSON" onChange={next => onChange({ mode: 'default', value: next })} />}</span></FieldRow>;
}

export function ExpressionForm({ spec, host, issues, disabled, onChange, lockEvent = false, outputTypes: allowedOutputTypes = outputTypes }: FormProps<ExpressionSpec> & { lockEvent?: boolean; outputTypes?: ValueType[] }) {
  return <section>
    <FieldRow label="关联事件" required path={['spec', 'event']} issues={issues}><Select value={spec.event ?? 'generic'} disabled={disabled || lockEvent} optionList={[{ value: 'generic', label: '通用（只能引用已有变量）' }, ...Object.entries(host.events).map(([id, event]) => ({ value: id, label: event.label }))]} onChange={event => onChange({ ...spec, event: event === 'generic' ? null : String(event) })} /></FieldRow>
    <FieldRow label="表达式" required path={['spec', 'expression']} issues={issues} hint={<>直接写名字引用，带点的照写。可用函数：{host.expression.functions.join('、') || '无'}；方法：{host.expression.methods.join('、') || '无'}。除法常量写成 2.0。</>}><Input value={spec.expression} disabled={disabled} placeholder="例如 amount > 100.0" onChange={expression => onChange({ ...spec, expression })} /></FieldRow>
    <FieldRow label="输出类型" required path={['spec', 'outputType']} issues={issues}><Select value={spec.outputType} disabled={disabled} optionList={allowedOutputTypes.map(value => ({ value, label: value }))} onChange={outputType => onChange({ ...spec, outputType: outputType as ValueType })} /></FieldRow>
    <FailureControl value={spec.onError} type={spec.outputType} prefix={['spec', 'onError']} issues={issues} disabled={disabled} onChange={onError => onChange({ ...spec, onError })} />
  </section>;
}

export function ScriptForm({ spec, issues, disabled, onChange, outputTypes: allowedOutputTypes = outputTypes, timeoutRange }: Omit<FormProps<ScriptSpec>, 'host'> & { outputTypes?: ValueType[]; timeoutRange?: [number, number] }) {
  return <section>
    <FieldRow label="输入" required path={['spec', 'inputs']} issues={issues} hint="代码里用 input.name 读取 ref 指向的字段或变量。"><JsonValueEditor value={spec.inputs} label="脚本输入 JSON" onChange={inputs => onChange({ ...spec, inputs: Array.isArray(inputs) ? inputs as ScriptSpec['inputs'] : [] })} /></FieldRow>
    <FieldRow label="代码" required path={['spec', 'code']} issues={issues} hint="必须定义 function run(input)；禁止任何 I/O。"><CodeEditor aria-label="脚本代码" value={spec.code} label="脚本代码" readOnly={disabled} onChange={code => onChange({ ...spec, code })} height={220} wrap /></FieldRow>
    <FieldRow label="输出类型" required path={['spec', 'outputType']} issues={issues}><Select value={spec.outputType} disabled={disabled} optionList={allowedOutputTypes.map(value => ({ value, label: value }))} onChange={outputType => onChange({ ...spec, outputType: outputType as ValueType })} /></FieldRow>
    <FailureControl value={spec.onError} type={spec.outputType} prefix={['spec', 'onError']} issues={issues} disabled={disabled} onChange={onError => onChange({ ...spec, onError })} />
    <FieldRow label="超时毫秒" required path={['spec', 'timeoutMs']} issues={issues}><InputNumber value={spec.timeoutMs} min={timeoutRange?.[0] ?? 1} max={timeoutRange?.[1] ?? 1000} disabled={disabled} onChange={timeoutMs => onChange({ ...spec, timeoutMs: Number(timeoutMs) })} /></FieldRow>
    <Notice>不做权限控制，所有人都可以写脚本。</Notice>
  </section>;
}

export function TestsEditor({ tests, kind, issues, disabled, onChange }: { tests: ExpressionSpec['tests']; kind: 'expression' | 'script'; issues: Issue[]; disabled?: boolean; onChange: (tests: ExpressionSpec['tests']) => void }) {
  return <FieldRow label="测试用例" required path={['spec', 'tests']} issues={issues} hint={kind === 'expression' ? 'inputs 的键是引用到的名字。' : 'inputs 的键是 inputs[].name。'}><JsonValueEditor value={tests} label="测试用例 JSON 数组" readOnly={disabled} onChange={value => onChange(Array.isArray(value) ? value as ExpressionSpec['tests'] : [])} /></FieldRow>;
}

export function TestResults({ results }: { results: TestResult[] }) {
  return <section aria-label="测试结果"><Typography.Title heading={5}>测试结果</Typography.Title>{results.length === 0 ? <p>尚未运行。</p> : results.map(result => <div key={result.index} className={result.pass ? 'axc-success' : 'axc-inline-error'}><Tag>{result.pass ? `#${result.index + 1} 通过` : `#${result.index + 1} 失败`}</Tag>{!result.pass && <span>{testReason(result)}{result.detail === undefined ? '' : `：${JSON.stringify(result.detail)}`}</span>}{result.value !== undefined && <code>{JSON.stringify(result.value)}</code>}</div>)}</section>;
}

function testReason(result: TestResult): string {
  return ({ missingInput: '缺少输入', runtimeError: '运行出错', typeMismatch: '返回类型不符', timeout: '超时', mismatch: '结果不符', noScriptRuntime: '没有脚本运行时' } as Record<string, string>)[result.reason ?? ''] ?? result.reason ?? '测试失败';
}

export function KindTabs({ value, onChange, locked }: { value: keyof typeof KIND_LABELS; onChange: (kind: keyof typeof KIND_LABELS) => void; locked?: boolean }) {
  const items = (Object.entries(KIND_LABELS) as Array<[keyof typeof KIND_LABELS, { label: string; priority: number }]>).filter(([kind]) => !locked || kind === value).map(([kind, item]) => ({ itemKey: kind, tab: `${item.label}（优先级 ${item.priority}）` }));
  return <Tabs aria-label="变量种类" tabList={items} activeKey={value} onChange={key => onChange(key as keyof typeof KIND_LABELS)} />;
}
