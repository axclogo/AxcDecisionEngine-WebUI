import { ConditionEditor } from '@axclogo/uikit/condition';
import { CodeEditor } from '@axclogo/uikit/code-editor';
import { Input, Select, Tabs, Tag, Typography } from '@douyinfe/semi-ui';
import type { AggregateSpec, DataType, Duration, ExpressionSpec, FailurePolicy, HostCatalog, Issue, IssuePath, JsonValue, LookupSpec, OutputType, Scope, ScriptSpec, TestResult, TimeUnit, TrendAlgorithm, TrendSpec, TypedOutput, VariableDefinition, VariableKind } from '../core/protocol';
import { fromOptionalEditorCondition, hostConditionFields, toEditorCondition } from '../core/condition';
import { maxLagLimit, NATURAL_UNITS, sampleValue, seriesPointCount, TREND_FUNCTIONS, trendOutputNames, trendTakesOffset, trendUsesSeries, windowTakesMaxLag } from '../core/engine-rules';
import { aggregationTargets, changeAggregation, changeTrendAlgorithm, changeWindow, dataTypeLabel, defaultProviderConfig, formatSeconds, KIND_LABELS, providerOutput, selectedChannel, sharedFields, TIME_UNIT_LABELS, VARIABLE_KINDS } from '../core/variable';
import { formatIssue, issueAt, relativeIssues } from '../core/issues';
import type { EngineSession } from '../core/session';
import { useIssueMessages } from '../provider';
import { FieldRow, InlineNumber, JsonValueEditor, Notice } from './common';
import { ExpressionEditor, ExpressionHelp, expressionSymbols } from './expression-editor';
import { TrendTrial } from './trend-trial';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/code-editor/styles.css';

type FormProps<T> = {
  spec: T; host: HostCatalog; issues: Issue[]; disabled?: boolean;
  onChange: (spec: T) => void; notice?: (message: string) => void;
};
const path = (prefix: IssuePath, ...parts: Array<string | number>): IssuePath => [...prefix, ...parts];
const unitOptions = (units: readonly TimeUnit[] = Object.keys(TIME_UNIT_LABELS) as TimeUnit[]) => units.map(unit => ({ value: unit, label: TIME_UNIT_LABELS[unit] }));
/** What each aggregation computes, shown in the field explanation. */
const AGGREGATION_HELP: Record<string, string> = {
  count: '窗口内的事件数。', distinct: '统计对象的不同取值个数。', sum: '统计对象（数字）的合计。',
  max: '统计对象的最大值，支持数字、日期和日期时间。', min: '统计对象的最小值，支持数字、日期和日期时间。', avg: '统计对象（数字）的平均值。',
  last: '最近一次事件中统计对象的取值。', top_n: '出现次数最多的前 N 个取值。',
};
const TREND_LABELS: Record<TrendAlgorithm, string> = { mom: '环比', yoy: '同比', half: '前后半段对比', slope: '线性斜率', streak: '连续上升/下降' };
const TREND_FORMULAS: Record<TrendAlgorithm, string> = {
  mom: '本期 ÷ 上一期 − 1', yoy: '本期 ÷ 往前偏移后的同期 − 1',
  half: '后一半 ÷ 前一半 − 1（前后半段分别求和）', slope: '最小二乘斜率 ÷ 均值', streak: '从最近一个点往前连续同向变化的点数（下降为负）',
};

function DurationFields({ value, fallbackUnit, disabled, units, onChange }: { value: Duration | undefined; fallbackUnit: TimeUnit; disabled?: boolean; units?: readonly TimeUnit[]; onChange: (value: Duration) => void }) {
  return <><InlineNumber value={value?.count} min={1} disabled={disabled} onChange={count => onChange({ count: Number(count), unit: value?.unit ?? fallbackUnit })} />
    <Select size="small" value={value?.unit ?? fallbackUnit} disabled={disabled} optionList={unitOptions(units)} onChange={unit => onChange({ count: value?.count ?? 1, unit: unit as TimeUnit })} /></>;
}

function ScopeFields<S extends Scope>({ host, value, prefix, onChange, disabled, trend = false, issues, notice }: {
  host: HostCatalog; value: S; prefix: IssuePath; onChange: (scope: S) => void;
  disabled?: boolean; /** Trend scopes offer only the trend statistics. */ trend?: boolean; issues: Issue[]; notice?: (message: string) => void;
}) {
  const shared = sharedFields(host, value.events);
  const allowed = Object.entries(host.aggregations).filter(([name]) => !trend || (TREND_FUNCTIONS as readonly string[]).includes(name));
  const targets = aggregationTargets(host, value.function, value.events);
  const needsTarget = host.aggregations[value.function]?.targetTypes != null;
  const topN = 'topN' in value ? value.topN : undefined;
  const withTarget = (scope: S, target: string | undefined): S => {
    const next = { ...scope };
    if (target) next.target = target; else delete next.target;
    return next;
  };
  const changeEvents = (events: string[]) => {
    const nextShared = sharedFields(host, events);
    const removed = value.groupBy.filter(field => !nextShared.includes(field));
    const keepTarget = value.target && aggregationTargets(host, value.function, events).includes(value.target);
    if (value.target && !keepTarget) removed.push(value.target);
    onChange(withTarget({ ...value, events, groupBy: value.groupBy.filter(field => nextShared.includes(field)) }, keepTarget ? value.target : undefined));
    if (removed.length) notice?.(`已清除不再可用的字段：${removed.join('、')}`);
  };
  const changeFunction = (fn: S['function']) => {
    const next = changeAggregation(value, fn);
    const dropTarget = next.target !== undefined && !aggregationTargets(host, fn, value.events).includes(next.target);
    onChange(dropTarget ? withTarget(next, undefined) : next);
    if (dropTarget) notice?.(`已清除不再可用的字段：${value.target}`);
  };
  return <div className="axc-variable-scope">
    <FieldRow label="事件" required path={path(prefix, 'events')} issues={issues}>
      <span className="axc-inline"><span>在</span><Select size="small" multiple style={{ minWidth: 220 }} value={value.events} disabled={disabled} optionList={Object.entries(host.events).map(([id, event]) => ({ value: id, label: event.label }))} onChange={events => changeEvents(events as string[])} /><span>事件发生时</span></span>
    </FieldRow>
    <FieldRow stacked label="前置条件" path={path(prefix, 'precondition')} issues={issues} hint="只统计满足这些条件的事件；不加条件表示统计全部事件。">
      <ConditionEditor fields={hostConditionFields(host, shared)} value={toEditorCondition(value.precondition)} additionalIssues={relativeIssues(issues, path(prefix, 'precondition'))} allowEmpty readOnly={disabled} onChange={condition => onChange({ ...value, precondition: fromOptionalEditorCondition(condition) })} />
    </FieldRow>
    <FieldRow label="分组与统计" required path={path(prefix, 'groupBy')} issues={issues} hint={<>按所选字段分组后统计：{allowed.map(([name, item]) => <div key={name}><b>{item.label}</b>：{AGGREGATION_HELP[name] ?? '宿主提供的统计方式'}</div>)}</>}>
      <span className="axc-inline"><span>按</span><Select size="small" multiple style={{ minWidth: 180 }} value={value.groupBy} disabled={disabled} optionList={shared.map(field => ({ value: field, label: host.fields[field]?.label ?? field }))} onChange={fields => onChange({ ...value, groupBy: fields as string[] })} />
        <span>分组，统计</span><Select size="small" value={value.function} disabled={disabled} optionList={allowed.map(([name, item]) => ({ value: name, label: item.label }))} onChange={fn => changeFunction(fn as S['function'])} />
        {needsTarget && <><span>对象</span><Select size="small" style={{ minWidth: 140 }} value={value.target} disabled={disabled} placeholder="选择字段" optionList={targets.map(field => ({ value: field, label: host.fields[field]?.label ?? field }))} onChange={target => onChange(withTarget(value, String(target)))} /></>}
        {value.function === 'top_n' && <><span>取前</span><InlineNumber value={topN ?? 5} min={host.aggregations.top_n?.topN?.min ?? 1} max={host.aggregations.top_n?.topN?.max} disabled={disabled} onChange={next => onChange({ ...value, topN: Number(next) })} /><span>个</span></>}
      </span>
    </FieldRow>
  </div>;
}

function Freshness<T extends AggregateSpec | TrendSpec>({ spec, host, onChange, disabled, issues, defaultMaxLag }: {
  spec: T; host: HostCatalog; onChange: (spec: T) => void; disabled?: boolean; issues: Issue[]; defaultMaxLag: () => Duration | null;
}) {
  if ('window' in spec && !windowTakesMaxLag(spec.window)) return <Notice>上一周期按完整周期取值，上一周期还没统计完时按取值失败处理。</Notice>;
  const limit = maxLagLimit(spec);
  const channel = selectedChannel(host, spec.maxLag);
  const setLag = (maxLag: Duration | null) => onChange({ ...spec, maxLag });
  return <FieldRow label="数据新鲜度" path={['spec', 'maxLag']} issues={issues} hint={<>允许取到的数据最多落后多久；超过就按取值失败处理。上限：{limit === null ? '无' : formatSeconds(limit)}。{channel && <>宿主将走「{channel.label}」。</>}</>}>
    <span className="axc-inline"><span>数据</span><Select size="small" value={spec.maxLag === null ? 'none' : 'lag'} disabled={disabled} optionList={[{ value: 'none', label: '不限' }, { value: 'lag', label: '最多延迟' }]} onChange={mode => {
      if (mode === 'none') setLag(null);
      else if (spec.maxLag === null) setLag(defaultMaxLag() ?? { count: 1, unit: 'minute' });
    }} />{spec.maxLag && <DurationFields value={spec.maxLag} fallbackUnit="minute" disabled={disabled} onChange={setLag} />}</span>
  </FieldRow>;
}

/** `allowUnbounded`: the host rejects switching an existing bounded window to unbounded, so editors pass `false`. */
export function AggregateForm({ spec, host, issues, disabled, onChange, notice, defaultMaxLag, allowUnbounded = true }: FormProps<AggregateSpec> & { defaultMaxLag: () => Duration | null; allowUnbounded?: boolean }) {
  const window = spec.window;
  const changeType = (type: AggregateSpec['window']['type']) => {
    const result = changeWindow(spec, type, window.type === 'unbounded' ? 'day' : window.unit);
    onChange(result.spec);
    if (result.notice) notice?.(result.notice);
  };
  const windowOptions: Array<{ value: AggregateSpec['window']['type']; label: string }> = [{ value: 'near', label: '近' }, { value: 'current', label: '本' }, { value: 'previous', label: '上一' }, ...(allowUnbounded || window.type === 'unbounded' ? [{ value: 'unbounded' as const, label: '不限' }] : [])];
  return <section>
    <ScopeFields host={host} value={spec} prefix={['spec']} issues={issues} disabled={disabled} notice={notice} onChange={scope => onChange({ ...spec, ...scope })} />
    <FieldRow label="时间窗口" path={['spec', 'window']} issues={issues} hint={window.type === 'unbounded' ? '从启用起一直累计；建好后只能改名称和描述。' : undefined}>
      <span className="axc-inline"><Select size="small" value={window.type} disabled={disabled} optionList={windowOptions} onChange={type => changeType(type as AggregateSpec['window']['type'])} />
        {window.type === 'near' && <DurationFields value={window} fallbackUnit="day" disabled={disabled} onChange={next => onChange({ ...spec, window: { type: 'near', ...next } })} />}
        {(window.type === 'current' || window.type === 'previous') && <Select size="small" value={window.unit} disabled={disabled} optionList={unitOptions(NATURAL_UNITS)} onChange={unit => onChange({ ...spec, window: { type: window.type, count: 1, unit: unit as (typeof NATURAL_UNITS)[number] } })} />}
      </span>
    </FieldRow>
    <Freshness spec={spec} host={host} disabled={disabled} issues={issues} onChange={onChange} defaultMaxLag={defaultMaxLag} />
  </section>;
}

export function TrendForm({ spec, host, issues, disabled, onChange, notice, session, code, defaultMaxLag }: FormProps<TrendSpec> & { session: EngineSession; code: string; defaultMaxLag: () => Duration | null }) {
  const series = trendUsesSeries(spec.algorithm);
  const durationRow = (key: 'period' | 'offset' | 'range' | 'interval', fallbackUnit: TimeUnit) =>
    <DurationFields value={spec[key]} fallbackUnit={fallbackUnit} disabled={disabled} onChange={value => onChange({ ...spec, [key]: value })} />;
  return <section>
    <ScopeFields host={host} value={spec.scope} prefix={['spec', 'scope']} issues={issues} disabled={disabled} trend notice={notice} onChange={scope => onChange({ ...spec, scope })} />
    <FieldRow label="趋势判定" path={['spec', 'algorithm']} issues={issues} hint={<>计算方式：{TREND_FORMULAS[spec.algorithm]}</>}>
      <span className="axc-inline"><span>算法</span><Select size="small" value={spec.algorithm} disabled={disabled} style={{ width: 160 }} optionList={session.constants.trendAlgorithms.map(algorithm => ({ value: algorithm, label: TREND_LABELS[algorithm] }))} onChange={algorithm => onChange(changeTrendAlgorithm(spec, algorithm as TrendAlgorithm))} /></span>
    </FieldRow>
    {!series && <FieldRow label="比较周期" path={['spec', 'period']} issues={issues}>
      <span className="axc-inline"><span>近</span>{durationRow('period', 'day')}{trendTakesOffset(spec.algorithm) ? <><span>对比往前</span>{durationRow('offset', 'year')}<span>的同期</span></> : <span>对比再往前同样长的一段</span>}</span>
    </FieldRow>}
    {series && <FieldRow label="观察序列" path={['spec', 'range']} issues={issues}>
      <span className="axc-inline"><span>近</span>{durationRow('range', 'day')}<span>，每</span>{durationRow('interval', 'day')}<SeriesPoints spec={spec} /></span>
    </FieldRow>}
    <FieldRow label="判定阈值" path={['spec', 'thresholds']} issues={issues} hint={spec.algorithm === 'streak' ? '连续同向变化达到次数才算上升或下降。' : '变化幅度达到阈值才算上升或下降，其余算持平。'}>
      <span className="axc-inline"><span>≥ +</span><InlineNumber value={spec.thresholds.up} disabled={disabled} onChange={up => onChange({ ...spec, thresholds: { ...spec.thresholds, up: Number(up) } })} /><span>{spec.algorithm === 'streak' ? '次为上升，≤ −' : '% 为上升，≤ −'}</span><InlineNumber value={spec.thresholds.down} disabled={disabled} onChange={down => onChange({ ...spec, thresholds: { ...spec.thresholds, down: Number(down) } })} /><span>{spec.algorithm === 'streak' ? '次为下降' : '% 为下降'}</span></span>
    </FieldRow>
    <FieldRow label="最少样本" path={['spec', 'minTotal']} issues={issues} hint="样本总量不足时结果为“数据不足”，不判断趋势。"><span className="axc-inline"><span>总量少于</span><InlineNumber value={spec.minTotal} min={0} disabled={disabled} onChange={minTotal => onChange({ ...spec, minTotal: Number(minTotal) })} /><span>时输出“数据不足”</span></span></FieldRow>
    <Freshness spec={spec} host={host} disabled={disabled} issues={issues} onChange={onChange} defaultMaxLag={defaultMaxLag} />
    <TrendOutputs code={code || '<编码>'} categories={session.constants.trendCategories} />
    <TrendTrial spec={spec} session={session} disabled={disabled} />
  </section>;
}
function TrendOutputs({ code, categories }: { code: string; categories: readonly string[] }) {
  const [value, category] = trendOutputNames(code);
  return <Notice>{value}: number|null；{category}: {categories.join('|')}</Notice>;
}
function SeriesPoints({ spec }: { spec: TrendSpec }) {
  const points = seriesPointCount(spec);
  return <span>一个点，共 {Number.isFinite(points) ? points : '—'} 个点</span>;
}

function matchesType(value: JsonValue, type: DataType): boolean {
  return type === 'array' ? Array.isArray(value) : type === 'number' ? typeof value === 'number' : type === 'boolean' ? typeof value === 'boolean' : typeof value === 'string';
}
/** The lookup after its output type may have changed: a default that no longer fits is reset, with a notice. */
function retypeDefault(spec: LookupSpec, output: TypedOutput, notice?: (message: string) => void): LookupSpec['onMissing'] {
  if (spec.onMissing.mode === 'fail' || matchesType(spec.onMissing.value, output.type)) return spec.onMissing;
  notice?.(`输出类型变为${dataTypeLabel(output.type)}，默认值已重置。`);
  return { mode: 'default', value: sampleValue(output) };
}

export function LookupForm({ spec, host, issues, disabled, onChange, notice, lockProvider = false }: FormProps<LookupSpec> & { lockProvider?: boolean }) {
  const known = Boolean(host.providers[spec.provider]);
  const output = known ? providerOutput(host, spec.provider, spec.config) : { type: 'string' as const };
  const changeConfig = (provider: string, config: Record<string, JsonValue>) => {
    const next = { ...spec, provider, config };
    onChange({ ...next, onMissing: retypeDefault(next, providerOutput(host, provider, config), notice) });
  };
  return <section>
    <FieldRow label="取值方" required path={['spec', 'provider']} issues={issues}><span className="axc-inline"><span>从</span><Select size="small" value={spec.provider} disabled={disabled || lockProvider} style={{ minWidth: 180 }} optionList={Object.entries(host.providers).map(([id, provider]) => ({ value: id, label: provider.label }))} onChange={provider => changeConfig(String(provider), defaultProviderConfig(host, String(provider)))} /><span>取值（输出{dataTypeLabel(output.type)}）</span></span></FieldRow>
    {(host.providers[spec.provider]?.config ?? []).map(item => {
      const selected = spec.config[item.key];
      return <FieldRow key={item.key} label={item.label} path={['spec', 'config', item.key]} issues={issues}><Select size="small" value={typeof selected === 'string' ? selected : undefined} disabled={disabled || lockProvider} optionList={item.options.map(value => ({ value, label: value }))} onChange={value => changeConfig(spec.provider, { ...spec.config, [item.key]: String(value) })} /></FieldRow>;
    })}
    <FieldRow label="查询字段" required path={['spec', 'key']} issues={issues}><span className="axc-inline"><span>用</span><Select size="small" value={spec.key} disabled={disabled} style={{ minWidth: 180 }} optionList={Object.entries(host.fields).map(([name, field]) => ({ value: name, label: field.label }))} onChange={key => onChange({ ...spec, key: String(key) })} /><span>去查</span></span></FieldRow>
    <FailureControl value={spec.onMissing} type={output.type} when="missing" fallback={() => sampleValue(output)} prefix={['spec', 'onMissing']} issues={issues} disabled={disabled} onChange={onMissing => onChange({ ...spec, onMissing })} />
    {spec.onMissing.mode === 'fail' && <Notice type="warning">引用它的策略记为报错，不当作未命中。</Notice>}
  </section>;
}

/** Single-line editor for a default value of the given output type; only arrays need JSON. */
function DefaultValueInput({ value, type, disabled, onChange }: { value: JsonValue; type: DataType; disabled?: boolean; onChange: (value: JsonValue) => void }) {
  switch (type) {
    case 'number':
      return <InlineNumber aria-label="默认值" value={typeof value === 'number' ? value : undefined} disabled={disabled} placeholder="默认值" style={{ width: 160 }} onChange={next => onChange(Number(next))} />;
    case 'boolean':
      return <Select size="small" aria-label="默认值" style={{ width: 120 }} value={value === true ? 'true' : 'false'} disabled={disabled} optionList={[{ value: 'true', label: '是（true）' }, { value: 'false', label: '否（false）' }]} onChange={next => onChange(next === 'true')} />;
    case 'array':
      return <div className="axc-default-json"><JsonValueEditor value={value} label="默认值 JSON" readOnly={disabled} onChange={onChange} /></div>;
    default:
      return <Input size="small" aria-label="默认值" style={{ width: 240 }} value={typeof value === 'string' ? value : ''} disabled={disabled}
        placeholder={type === 'date' ? '例如：2026-01-01' : type === 'datetime' ? '例如：2026-01-01T00:00:00+08:00' : '默认返回的文本'} onChange={onChange} />;
  }
}

const FAILURE_TEXT = {
  error: { label: '出错时', hint: '计算出错时的处理方式：返回默认值让策略照常判断；按失败处理则引用它的策略记为报错。' },
  missing: { label: '查不到时', hint: '取值方没有这个键的数据时的处理方式：返回默认值让策略照常判断；按失败处理则引用它的策略记为报错。取值方报错或返回类型不符时一律按失败处理。' },
};
/** `fallback` gives the default value when switching to 返回默认值; it must be valid for `type`. */
function FailureControl({ value, type, prefix, issues, disabled, onChange, fallback = () => sampleValue({ type }), when = 'error' }: { value: FailurePolicy; type: DataType; prefix: IssuePath; issues: Issue[]; disabled?: boolean; onChange: (value: FailurePolicy) => void; fallback?: () => JsonValue; when?: keyof typeof FAILURE_TEXT }) {
  return <FieldRow label={FAILURE_TEXT[when].label} required path={prefix} issues={issues} hint={FAILURE_TEXT[when].hint}>
    <span className="axc-inline"><Select size="small" style={{ width: 140 }} value={value.mode} disabled={disabled} optionList={[{ value: 'default', label: '返回默认值' }, { value: 'fail', label: '按失败处理' }]} onChange={mode => onChange(mode === 'fail' ? { mode: 'fail' } : { mode: 'default', value: fallback() })} />
      {value.mode === 'default' && <DefaultValueInput value={value.value} type={type} disabled={disabled} onChange={next => onChange({ mode: 'default', value: next })} />}</span>
  </FieldRow>;
}

export function ExpressionForm({ spec, host, issues, disabled, onChange, lockEvent = false, outputTypes, trendCategories, definitions }: FormProps<ExpressionSpec> & { lockEvent?: boolean; outputTypes: readonly OutputType[]; trendCategories: readonly string[]; /** Other variables the expression may reference. */ definitions: readonly VariableDefinition[] }) {
  const messages = useIssueMessages();
  const symbols = expressionSymbols(host, spec.event, definitions, trendCategories);
  const errors = issueAt(issues, ['spec', 'expression']).map(issue => formatIssue(issue, messages));
  return <section>
    <FieldRow label="关联事件" required path={['spec', 'event']} issues={issues} hint="选择事件后可以引用它的字段；选“通用”时只能引用其他变量，可在任意事件中使用。"><Select size="small" style={{ width: 280 }} value={spec.event ?? 'generic'} disabled={disabled || lockEvent} optionList={[{ value: 'generic', label: '通用（只引用已有变量）' }, ...Object.entries(host.events).map(([id, event]) => ({ value: id, label: `${event.label}（${id}）` }))]} onChange={event => onChange({ ...spec, event: event === 'generic' ? null : String(event) })} /></FieldRow>
    <FieldRow stacked required label="表达式" hint="直接写字段或变量的编码引用它们；输入时自动提示，按 Ctrl/⌘ + 空格可随时唤起；鼠标悬停名字可查看含义。" extra={<ExpressionHelp symbols={symbols} functions={host.expression.functions} methods={host.expression.methods} />}><ExpressionEditor value={spec.expression} disabled={disabled} symbols={symbols} functions={host.expression.functions} methods={host.expression.methods} errors={errors} onChange={expression => onChange({ ...spec, expression })} /></FieldRow>
    <div className="axc-form-grid">
      <FieldRow label="输出类型" required path={['spec', 'outputType']} issues={issues} hint="表达式计算结果的类型，必须与实际结果一致。"><Select value={spec.outputType} disabled={disabled} style={{ width: '100%' }} optionList={outputTypes.map(value => ({ value, label: dataTypeLabel(value) }))} onChange={outputType => onChange({ ...spec, outputType: outputType as OutputType })} /></FieldRow>
    </div>
    <FailureControl value={spec.onError} type={spec.outputType} prefix={['spec', 'onError']} issues={issues} disabled={disabled} onChange={onError => onChange({ ...spec, onError })} />
  </section>;
}

export function ScriptForm({ spec, issues, disabled, onChange, outputTypes, timeoutRange }: Omit<FormProps<ScriptSpec>, 'host'> & { outputTypes: readonly OutputType[]; timeoutRange: readonly [min: number, max: number] }) {
  return <section>
    <FieldRow stacked label="输入" required path={['spec', 'inputs']} issues={issues} hint="代码里用 input.name 读取 ref 指向的字段或变量。"><JsonValueEditor value={spec.inputs} label="脚本输入 JSON" readOnly={disabled} onChange={inputs => onChange({ ...spec, inputs: Array.isArray(inputs) ? inputs as ScriptSpec['inputs'] : [] })} /></FieldRow>
    <FieldRow stacked label="代码" required path={['spec', 'code']} issues={issues} hint="必须定义 function run(input)；禁止任何 I/O。"><CodeEditor aria-label="脚本代码" value={spec.code} label="脚本代码" readOnly={disabled} onChange={code => onChange({ ...spec, code })} autoGrow minHeight={220} maxHeight={480} wrap /></FieldRow>
    <FieldRow label="输出类型" required path={['spec', 'outputType']} issues={issues}><Select size="small" value={spec.outputType} disabled={disabled} optionList={outputTypes.map(value => ({ value, label: dataTypeLabel(value) }))} onChange={outputType => onChange({ ...spec, outputType: outputType as OutputType })} /></FieldRow>
    <FailureControl value={spec.onError} type={spec.outputType} prefix={['spec', 'onError']} issues={issues} disabled={disabled} onChange={onError => onChange({ ...spec, onError })} />
    <FieldRow label="超时毫秒" required path={['spec', 'timeoutMs']} issues={issues}><InlineNumber value={spec.timeoutMs} min={timeoutRange[0]} max={timeoutRange[1]} disabled={disabled} onChange={timeoutMs => onChange({ ...spec, timeoutMs: Number(timeoutMs) })} /></FieldRow>
    <Notice>不做权限控制，所有人都可以写脚本。</Notice>
  </section>;
}

export function TestsEditor({ tests, kind, issues, disabled, onChange }: { tests: ExpressionSpec['tests']; kind: 'expression' | 'script'; issues: Issue[]; disabled?: boolean; onChange: (tests: ExpressionSpec['tests']) => void }) {
  return <FieldRow stacked label="测试用例" required path={['spec', 'tests']} issues={issues} hint={kind === 'expression' ? 'inputs 的键是引用到的名字。' : 'inputs 的键是 inputs[].name。'}><JsonValueEditor value={tests} label="测试用例 JSON 数组" readOnly={disabled} onChange={value => onChange(Array.isArray(value) ? value as ExpressionSpec['tests'] : [])} /></FieldRow>;
}

const TEST_REASONS: Record<NonNullable<TestResult['reason']>, string> = { missingInput: '缺少输入', runtimeError: '运行出错', typeMismatch: '返回类型不符', timeout: '超时', mismatch: '结果不符', noScriptRuntime: '没有脚本运行时' };
export function TestResults({ results }: { results: TestResult[] }) {
  return <section aria-label="测试结果"><Typography.Title heading={5}>测试结果</Typography.Title>{results.length === 0 ? <p>尚未运行。</p> : results.map(result => <div key={result.index} className={result.pass ? 'axc-success' : 'axc-inline-error'}>
    <Tag>{result.pass ? `#${result.index + 1} 通过` : `#${result.index + 1} 失败`}</Tag>
    {!result.pass && <span>{result.reason ? TEST_REASONS[result.reason] ?? result.reason : '测试失败'}{result.detail === undefined ? '' : `：${JSON.stringify(result.detail)}`}</span>}
    {result.value !== undefined && <code>{JSON.stringify(result.value)}</code>}
  </div>)}</section>;
}

export function KindTabs({ value, onChange, locked }: { value: VariableKind; onChange: (kind: VariableKind) => void; locked?: boolean }) {
  const items = VARIABLE_KINDS.filter(kind => !locked || kind === value).map(kind => ({ itemKey: kind, tab: KIND_LABELS[kind].label }));
  return <Tabs aria-label="变量种类" tabList={items} activeKey={value} onChange={key => onChange(key as VariableKind)} />;
}

