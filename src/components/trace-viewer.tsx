import type { ComponentProps } from 'react';
import { Button, Card, Descriptions, Empty, Tag, Typography } from '@douyinfe/semi-ui';
import { useDecisionNav } from '../nav';
import { BaseTable, type TableColumn } from '@axclogo/uikit/table';
import '@axclogo/uikit/table/styles.css';
import { formatHostDateTime } from './event-field';
import { Notice } from './common';
import type { ConditionField, ConditionSimulation, ConditionValue } from '@axclogo/uikit/condition';
import type { PluginPlan } from '@axclogo/uikit/decision-plugins';
import { ExecutedCondition } from './executed-condition';
import type { DecisionEngine, HostCatalog, Strategy, StrategyTrace, TraceDetail, VariableDefinition, VariableTrace } from '../core/protocol';
import { formatDuration } from '../core/variable';
import { ReadonlyJson } from './common';
import { useDecision } from '../provider';
import '@axclogo/uikit/condition/styles.css';

type TagColor = NonNullable<ComponentProps<typeof Tag>['color']>;
const conclusions: Record<StrategyTrace['conclusion'], { label: string; color: TagColor }> = {
  hit: { label: '命中', color: 'green' }, trialHit: { label: '试运行命中', color: 'blue' },
  miss: { label: '未命中', color: 'grey' }, error: { label: '错误', color: 'red' }, skipped: { label: '跳过', color: 'orange' },
};
const variableStates: Record<VariableTrace['state'], { label: string; color: TagColor }> = {
  ok: { label: '正常', color: 'green' }, null: { label: '空值', color: 'grey' }, defaulted: { label: '已默认', color: 'orange' },
  failed: { label: '失败', color: 'red' }, notNeeded: { label: '未需要', color: 'grey' },
};
const statusLabels: Record<StrategyTrace['status'], string> = { draft: '草稿', trial: '试运行', online: '运行中', offline: '已下线' };
const reasonLabels: Record<string, string> = { interrupted: '被中断', frequency: '频控跳过', frequencyKeyMissing: '缺频控字段', dependencyFailed: '依赖变量失败', fieldMissing: '缺字段', evalError: '求值出错', pluginFailed: '插件失败' };
const failureLabels: Record<string, string> = { unavailable: '取不到', typeMismatch: '类型不符', runtimeError: '运行出错', timeout: '超时', budgetExceeded: '脚本预算用完', noScriptRuntime: '没有脚本运行时', dependencyFailed: '依赖失败', stale: '数据延迟超限', incompletePeriod: '上一周期未统计完', definitionMismatch: '按旧定义计算', keyMissing: '缺分组字段或查询键' };
const outputText = (labels: string[], decision: string | null, interrupt: boolean) => `标签：${labels.join('、') || '无'}；决策：${decision ?? '无'}；中断：${interrupt ? '是' : '否'}`;

function conditionFields(engine: DecisionEngine, host: HostCatalog, variables: VariableDefinition[], event: string, earlier: string[]): ConditionField[] {
  const catalog = engine.buildCatalog(host, variables, event, earlier) as { fields: Array<{ name: string; label: string; dataType: string; values?: Array<{ value: string; label: string }> }> };
  return catalog.fields.map((field): ConditionField => {
    if (field.dataType === 'enum') return { name: field.name, label: field.label, dataType: 'enum', options: field.values ?? [] };
    if (field.dataType === 'array') return { name: field.name, label: field.label, dataType: 'array' };
    if (field.dataType === 'object') return { name: field.name, label: field.label, dataType: 'string' };
    return { name: field.name, label: field.label, dataType: field.dataType as ConditionField['dataType'] };
  });
}

function StrategyDetail({ trace, definition, fields, record }: { trace: StrategyTrace; definition?: Strategy; fields: ConditionField[]; record: Record<string, unknown> }) {
  const state = conclusions[trace.conclusion];
  const condition = definition?.condition ?? null;
  const simulations = trace.trace?.type === 'branches' ? trace.trace.simulations : [];
  const plugin = definition?.plugin as PluginPlan | null | undefined;
  const pluginFields: ConditionField[] = plugin ? [...fields, ...plugin.outputs.map(output => ({ name: `plugin.${output.key}`, label: output.key, dataType: output.type }))] : fields;
  return <Card title={<span className="axc-inline"><code>{trace.code}</code><Tag color={state.color}>{state.label}</Tag></span>}>
    <Descriptions column={2} data={[
      { key: 'priority', value: trace.priority },
      { key: 'status', value: statusLabels[trace.status] },
      { key: 'branch', value: trace.branch === null ? '无' : trace.branch === 'else' ? 'Else' : `分支 ${trace.branch + 1}` },
      { key: 'reason', value: trace.reason ? <span>{reasonLabels[trace.reason.code] ?? trace.reason.code}{trace.reason.detail !== undefined && <ReadonlyJson label={`${trace.code} 原因详情`} value={trace.reason.detail} />}</span> : '无' },
    ]} />
    <section><Typography.Title heading={6}>结论与命中输出</Typography.Title><p>{outputText(trace.outputs?.labels ?? [], trace.outputs?.decision ?? null, trace.outputs?.interrupt ?? false)}</p></section>
    {trace.trace?.type === 'condition' && <section><Typography.Title heading={6}>条件树与执行结果</Typography.Title>{condition !== null && condition !== undefined ? <ExecutedCondition fields={fields} condition={condition as ConditionValue} result={trace.trace.simulation as ConditionSimulation} record={record} label={`${trace.code} 条件`} /> : <Empty description="无条件" />}</section>}
    {trace.trace?.type === 'branches' && <section><Typography.Title heading={6}>分支条件与求值轨迹</Typography.Title>{simulations.map((simulation, index) => {
      const branchCondition = definition?.branches?.[index]?.condition ?? null;
      return <Card key={index} title={`分支 ${index + 1}`}>{branchCondition !== null ? <ExecutedCondition fields={fields} condition={branchCondition as ConditionValue} result={simulation as ConditionSimulation} record={record} label={`${trace.code} 分支 ${index + 1}`} /> : <Empty description="无条件" />}</Card>;
    })}{trace.branch === 'else' && definition?.else && <Card title="Else"><p>{outputText(definition.else.outputs.labels, definition.else.outputs.decision, definition.else.outputs.interrupt)}</p></Card>}</section>}
    {trace.trace?.type === 'plugin' && <section><Typography.Title heading={6}>插件条件与结果</Typography.Title>{Boolean(plugin?.precondition) && Boolean(trace.trace.pre) && <ExecutedCondition fields={pluginFields} condition={plugin!.precondition as ConditionValue} result={trace.trace.pre as ConditionSimulation} record={record} label={`${trace.code} 插件前置条件`} />}{plugin && Boolean(trace.trace.post) && <ExecutedCondition fields={pluginFields} condition={plugin.postcondition} result={trace.trace.post as ConditionSimulation} record={record} label={`${trace.code} 插件后置条件`} />}</section>}
    <section><Typography.Title heading={6}>插件 called / used / degraded</Typography.Title>
      {trace.plugin ? <Descriptions column={3} data={[
        { key: 'called', value: trace.plugin.called ? '已调用' : '未调用' },
        { key: 'used', value: trace.plugin.used ? '已使用' : '未使用' },
        { key: 'degraded', value: trace.plugin.degraded === null ? '无' : trace.plugin.degraded === 'dependsOnEarlierHits' ? '依赖先前命中' : trace.plugin.degraded },
      ]} /> : <p>非插件策略</p>}
      {trace.plugin?.called && !trace.plugin.used && <Notice type="warning">已调用、未采用：该插件结果没有用于本次结论。</Notice>}
      {trace.plugin && <ReadonlyJson label={`${trace.code} 插件元数据`} value={trace.plugin} />}
    </section>
    <ReadonlyJson label={`${trace.code} 完整轨迹`} value={trace} />
  </Card>;
}

export function TraceViewer({ detail, host: hostOverride }: { detail: TraceDetail; host?: HostCatalog }) {
  const { engine, host: contextHost } = useDecision();
  const nav = useDecisionNav();
  const host = hostOverride ?? contextHost;
  const result = detail.result;
  const record: Record<string, unknown> = { ...detail.eventRecord };
  for (const variable of result.variables) {
    if (variable.kind === 'trend' && variable.value && typeof variable.value === 'object') {
      const value = variable.value as { value?: unknown; category?: unknown };
      record[`${variable.code}.value`] = value.value ?? null;
      record[`${variable.code}.category`] = value.category ?? null;
    } else if (variable.state === 'ok' || variable.state === 'defaulted' || variable.state === 'null') record[variable.code] = variable.value;
  }
  const orderedDefinitions = [...detail.strategies].sort((a, b) => a.priority - b.priority || a.code.localeCompare(b.code));
  const finalDecision = !result.hit ? '未命中' : result.decision === null ? '命中（无决策等级）' : host.decisionLevels.find(level => level.id === result.decision)?.label ?? result.decision;
  return <div className="axc-trace-viewer">
    <Card title="决策概要">
      <Descriptions column={3} data={[
        { key: 'event', value: `${host.events[detail.eventCode]?.label ?? detail.eventCode}（${result.eventCode}）` },
        { key: 'eventId', value: result.eventId },
        { key: 'decidedAt', value: formatHostDateTime(result.decidedAt, host.timezone) },
        { key: 'hit', value: result.hit ? '是' : '否' },
        { key: 'decision', value: finalDecision },
        { key: 'labels', value: result.labels.join('、') || '无' },
        { key: 'incomplete', value: result.incomplete ? '是' : '否' },
        { key: 'setVersion', value: result.setVersion },
        { key: 'protocolVersion', value: result.protocolVersion },
      ]} />
    </Card>
    {result.incomplete && <Notice type="danger">有策略报错，结果不完整</Notice>}
    <Card title="策略执行">
      {!result.strategies.length ? <Empty description="没有策略执行轨迹" /> : <BaseTable rows={result.strategies} rowKey="code" frameProps={{ className: 'axc-table-frame' }} empty="暂无策略轨迹" columns={[
        { key: 'strategy', title: '策略', dataIndex: 'code', render: cell => <>{nav ? <Button theme="borderless" onClick={() => nav.strategy(cell.row.code)}>{detail.strategies.find(strategy => strategy.code === cell.row.code)?.name ?? cell.row.code}</Button> : detail.strategies.find(strategy => strategy.code === cell.row.code)?.name ?? cell.row.code} <code>{cell.row.code}</code></> },
        { key: 'conclusion', title: '结论', dataIndex: 'conclusion', render: cell => <Tag color={conclusions[cell.row.conclusion].color}>{conclusions[cell.row.conclusion].label}</Tag> },
        { key: 'branch', title: '分支', dataIndex: 'branch', render: cell => cell.row.branch === null ? '无' : cell.row.branch === 'else' ? 'Else' : `分支 ${cell.row.branch + 1}` },
        { key: 'reason', title: '原因', dataIndex: 'reason', render: cell => cell.row.reason ? reasonLabels[cell.row.reason.code] ?? cell.row.reason.code : '无' },
        { key: 'labels', title: '标签', dataIndex: 'outputs', render: cell => cell.row.outputs?.labels.join('、') || '无' },
        { key: 'decision', title: '决策', dataIndex: 'outputs', render: cell => cell.row.outputs?.decision ?? '无' },
        { key: 'interrupt', title: '中断', dataIndex: 'outputs', render: cell => cell.row.outputs?.interrupt ? '是' : '否' },
      ] satisfies TableColumn<StrategyTrace>[]} />}
    </Card>
    <Card title={`策略原因、分支、条件树与插件（${result.strategies.length}）`}>
      {result.strategies.map(trace => {
        const index = orderedDefinitions.findIndex(strategy => strategy.code === trace.code);
        const earlier = orderedDefinitions.slice(0, index).map(strategy => strategy.code);
        const fields = conditionFields(engine, host, detail.variables, detail.eventCode, earlier);
        return <StrategyDetail key={trace.code} trace={trace} fields={fields} record={record} definition={detail.strategies.find(strategy => strategy.code === trace.code)} />;
      })}
    </Card>
    <Card title={`变量取值（${result.variables.length}）`}>
      {!result.variables.length ? <Empty description="没有变量轨迹" /> : <BaseTable rows={result.variables} rowKey="code" frameProps={{ className: 'axc-table-frame' }} empty="暂无变量轨迹" columns={[
        { key: 'variable', title: '变量', dataIndex: 'code', render: cell => <>{detail.variables.find(variable => variable.code === cell.row.code)?.name ?? cell.row.code} <code>{cell.row.code}</code></> },
        { key: 'kind', title: '类型', dataIndex: 'kind' },
        { key: 'state', title: '状态', dataIndex: 'state', render: cell => <Tag color={variableStates[cell.row.state].color}>{variableStates[cell.row.state].label}</Tag> },
        { key: 'reason', title: '失败原因', dataIndex: 'reason', render: cell => cell.row.reason ? failureLabels[cell.row.reason] ?? cell.row.reason : '无' },
        { key: 'value', title: '值', dataIndex: 'value', render: cell => <ReadonlyJson label="变量值" value={cell.row.value} /> },
        { key: 'watermark', title: 'watermark', dataIndex: 'watermark', render: cell => cell.row.watermark ?? '—' },
        { key: 'merged', title: '合并当前事件', dataIndex: 'merged', render: cell => cell.row.merged === null ? '—' : cell.row.merged ? '是' : '否' },
      ] satisfies TableColumn<VariableTrace>[]} />}
    </Card>
    <Card title={`频控（${result.frequencyMarks.length}）`}>
      {result.frequencyMarks.length ? <BaseTable rows={result.frequencyMarks} rowKey="strategy" frameProps={{ className: 'axc-table-frame' }} empty="暂无频控标记" columns={[
        { key: 'strategy', title: '策略', dataIndex: 'strategy', render: cell => <code>{cell.row.strategy}</code> },
        { key: 'status', title: '状态', dataIndex: 'status' },
        { key: 'field', title: '键字段', dataIndex: 'key', render: cell => cell.row.key.field },
        { key: 'value', title: '键值', dataIndex: 'key', render: cell => <ReadonlyJson label="频控键值" value={cell.row.key.value} /> },
        { key: 'window', title: '窗口', dataIndex: 'window', render: cell => formatDuration(cell.row.window) },
      ] satisfies TableColumn<TraceDetail['result']['frequencyMarks'][number]>[]} /> : <Empty description="没有频控标记" />}
    </Card>
    <Card title="完整事件 JSON"><ReadonlyJson label="事件记录 JSON" value={detail.eventRecord} /></Card>
    <Card title="完整决策 JSON"><ReadonlyJson label="决策结果 JSON" value={result} /></Card>
    <Card title="完整回溯 JSON"><ReadonlyJson label="完整回溯 JSON" value={detail} /></Card>
  </div>;
}


export default TraceViewer;
