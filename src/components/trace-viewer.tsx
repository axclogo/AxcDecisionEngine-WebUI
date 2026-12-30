import type { ComponentProps } from 'react';
import { branchText, CONCLUSION_LABELS, decisionLevelLabel, decisionText, STRATEGY_STATUS_LABELS } from '../core/strategy';
import { Button, Card, Descriptions, Empty, Tag, Typography } from '@douyinfe/semi-ui';
import { useDecisionNav } from '../nav';
import { BaseTable, type TableColumn } from '@axclogo/uikit/table';
import { StrategyExecutionReport } from '@axclogo/uikit/report';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/report/styles.css';
import { formatHostDateTime } from '../core/time';
import { Notice, ReadonlyJson } from './common';
import type { StrategyRecord, TraceDetail, VariableRecord } from '../core/protocol';
import { executionReport } from '../core/report';
import { formatDuration, kindLabel } from '../core/variable';
import { useDecision } from '../provider';
type TagColor = NonNullable<ComponentProps<typeof Tag>['color']>;
const CONCLUSION_COLORS: Record<StrategyRecord['conclusion'], TagColor> = { hit: 'green', trialHit: 'blue', miss: 'grey', error: 'red', skipped: 'orange' };
const variableStates: Record<VariableRecord['state'], { label: string; color: TagColor }> = {
  ok: { label: '正常', color: 'green' }, null: { label: '空值', color: 'grey' }, defaulted: { label: '已默认', color: 'orange' },
  failed: { label: '失败', color: 'red' }, notNeeded: { label: '未需要', color: 'grey' },
};
const reasonLabels: Record<string, string> = { interrupted: '被中断', frequency: '频控跳过', frequencyKeyMissing: '缺频控字段', dependencyFailed: '依赖变量失败', fieldMissing: '缺字段', evalError: '求值出错', pluginFailed: '插件失败' };
const failureLabels: Record<string, string> = { unavailable: '取不到', typeMismatch: '类型不符', runtimeError: '运行出错', timeout: '超时', budgetExceeded: '脚本预算用完', noScriptRuntime: '没有脚本运行时', dependencyFailed: '依赖失败', stale: '数据延迟超限', incompletePeriod: '上一周期未统计完', definitionMismatch: '按旧定义计算', keyMissing: '缺分组字段或查询键' };
/**
 * One-line JSON value for table cells: strings stay unquoted unless they would read as another value, and
 * long values are truncated with the full text in a tooltip.
 * 表格单元格里的单行 JSON 值：普通字符串不加引号，长值截断并在 Tooltip 中显示全文。
 */
function InlineValue({ value }: { value: unknown }) {
  if (value === undefined) return <>—</>;
  const plain = typeof value === 'string' && value !== '' && !/^(null|true|false|-?\d.*)$/.test(value);
  const text = plain ? value : JSON.stringify(value);
  return <Typography.Text className="axc-inline-value" ellipsis={{ showTooltip: { opts: { content: <code className="axc-inline-value-full">{JSON.stringify(value, null, 2)}</code> } } }}>{text}</Typography.Text>;
}
function pluginText(plugin: StrategyRecord['plugin']): string {
  if (!plugin) return '—';
  const call = plugin.called ? plugin.used ? '已调用 · 已采用' : '已调用 · 未采用' : '未调用';
  return plugin.degraded === 'dependsOnEarlierHits' ? `${call} · 依赖先前命中` : call;
}
/** One stored decision: the summary, each strategy's conclusion and condition report, variable values and frequency marks. */
export function TraceViewer({ detail }: { detail: TraceDetail }) {
  const { host } = useDecision().session;
  const nav = useDecisionNav();
  const result = detail.result;
  const finalDecision = decisionText(result, host);
  return <div className="axc-trace-viewer">
    <Card title="决策概要">
      <Descriptions row size="small" data={[
        { key: '事件', value: `${host.events[detail.eventCode]?.label ?? detail.eventCode}（${result.eventCode}）` },
        { key: '事件 ID', value: result.eventId },
        { key: '来源', value: detail.source === 'live' ? '实时' : '模拟' },
        { key: '决策时间', value: formatHostDateTime(result.decidedAt, host.timezone) },
        { key: '命中', value: result.hit ? '是' : '否' },
        { key: '最终决策', value: finalDecision },
        { key: '标签', value: result.labels.join('、') || '无' },
        { key: '不完整', value: result.incomplete ? '是' : '否' },
        { key: '策略集版本', value: result.setVersion },
        { key: '协议版本', value: result.protocolVersion },
      ]} />
    </Card>
    {result.incomplete && <Notice type="danger">有策略报错，结果不完整</Notice>}
    <Card title="策略结论">
      {!result.strategies.length ? <Empty description="没有策略执行轨迹" /> : <BaseTable rows={result.strategies} rowKey="code" empty="暂无策略轨迹" columns={[
        { key: 'strategy', title: '策略', dataIndex: 'code', render: cell => <>{nav ? <Button size="small" theme="borderless" type="primary" onClick={() => nav.strategy(cell.row.code)}>{detail.strategies.find(strategy => strategy.code === cell.row.code)?.name ?? cell.row.code}</Button> : detail.strategies.find(strategy => strategy.code === cell.row.code)?.name ?? cell.row.code} <code>{cell.row.code}</code></> },
        { key: 'conclusion', title: '结论', dataIndex: 'conclusion', render: cell => <Tag size="small" color={CONCLUSION_COLORS[cell.row.conclusion]}>{CONCLUSION_LABELS[cell.row.conclusion]}</Tag> },
        { key: 'branch', title: '分支', dataIndex: 'branch', render: cell => branchText(cell.row.branch) },
        { key: 'reason', title: '原因', dataIndex: 'reason', render: cell => cell.row.reason ? reasonLabels[cell.row.reason.code] ?? cell.row.reason.code : '无' },
        { key: 'labels', title: '标签', dataIndex: 'outputs', render: cell => cell.row.outputs?.labels.join('、') || '无' },
        { key: 'decision', title: '决策', dataIndex: 'outputs', render: cell => cell.row.outputs?.decision ? decisionLevelLabel(cell.row.outputs.decision, host) : '无' },
        { key: 'interrupt', title: '中断', dataIndex: 'outputs', render: cell => cell.row.outputs?.interrupt ? '是' : '否' },
        { key: 'plugin', title: '插件', dataIndex: 'plugin', render: cell => pluginText(cell.row.plugin) },
      ] satisfies TableColumn<StrategyRecord>[]} />}
    </Card>
    {result.strategies.length > 0 && <section aria-label="执行报告"><StrategyExecutionReport report={executionReport(detail, host)} /></section>}
    <Card title={`变量取值（${result.variables.length}）`}>
      {!result.variables.length ? <Empty description="没有变量轨迹" /> : <BaseTable rows={result.variables} rowKey="code" empty="暂无变量轨迹" columns={[
        { key: 'variable', title: '变量', dataIndex: 'code', render: cell => <>{detail.variables.find(variable => variable.code === cell.row.code)?.name ?? cell.row.code} <code>{cell.row.code}</code></> },
        { key: 'kind', title: '类型', dataIndex: 'kind', render: cell => kindLabel(cell.row.kind) },
        { key: 'state', title: '状态', dataIndex: 'state', render: cell => <Tag size="small" color={variableStates[cell.row.state].color}>{variableStates[cell.row.state].label}</Tag> },
        { key: 'reason', title: '失败原因', dataIndex: 'reason', render: cell => cell.row.reason ? failureLabels[cell.row.reason] ?? cell.row.reason : '无' },
        { key: 'value', title: '值', dataIndex: 'value', render: cell => <InlineValue value={cell.row.value} /> },
        { key: 'watermark', title: '数据截至', dataIndex: 'watermark', width: 180, render: cell => cell.row.watermark ? formatHostDateTime(cell.row.watermark, host.timezone) : '—' },
        { key: 'merged', title: '合并当前事件', dataIndex: 'merged', render: cell => cell.row.merged === null ? '—' : cell.row.merged ? '是' : '否' },
      ] satisfies TableColumn<VariableRecord>[]} />}
    </Card>
    <Card title={`频控（${result.frequencyMarks.length}）`}>
      {result.frequencyMarks.length ? <BaseTable rows={result.frequencyMarks} rowKey="strategy" empty="暂无频控标记" columns={[
        { key: 'strategy', title: '策略', dataIndex: 'strategy', render: cell => <code>{cell.row.strategy}</code> },
        { key: 'status', title: '状态', dataIndex: 'status', render: cell => STRATEGY_STATUS_LABELS[cell.row.status] },
        { key: 'field', title: '键字段', dataIndex: 'key', render: cell => cell.row.key.field },
        { key: 'value', title: '键值', dataIndex: 'key', render: cell => <InlineValue value={cell.row.key.value} /> },
        { key: 'window', title: '窗口', dataIndex: 'window', render: cell => formatDuration(cell.row.window) },
      ] satisfies TableColumn<TraceDetail['result']['frequencyMarks'][number]>[]} /> : <Empty description="没有频控标记" />}
    </Card>
    <Card title="完整事件 JSON"><ReadonlyJson label="事件记录 JSON" value={detail.eventRecord} /></Card>
    <Card title="完整决策 JSON"><ReadonlyJson label="决策结果 JSON" value={result} /></Card>
    <Card title="完整回溯 JSON"><ReadonlyJson label="完整回溯 JSON" value={detail} /></Card>
  </div>;
}
