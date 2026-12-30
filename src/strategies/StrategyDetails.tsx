import { useQuery } from '@tanstack/react-query';
import { Button, Descriptions, Tag, Typography } from '@douyinfe/semi-ui';
import { STRATEGY_STATUS_LABELS } from '../core/strategy';
import { formatHostDateTime } from '../core/time';
import { useDecision, useDecisionClient } from '../provider';
import { queryKeys } from '../query-keys';
import { ChangeLog, ErrorMessage, ReadonlyJson } from '../components/common';

/** Read-only view of one stored strategy: its fields, what it depends on, its JSON and change log. */
export function StrategyDetails({ code }: { code: string }) {
  const { session } = useDecision();
  const { host } = session;
  const client = useDecisionClient('StrategiesPage');
  const query = useQuery({ queryKey: queryKeys.strategy(code), queryFn: ({ signal }) => client.strategies.get(code, signal) });
  const log = useQuery({ queryKey: queryKeys.strategyLog(code), queryFn: ({ signal }) => client.strategies.log(code, { page: 1, pageSize: 50 }, signal) });
  if (query.isError) return <><ErrorMessage error={query.error} /><Button size="small" onClick={() => void query.refetch()}>重试策略加载</Button></>;
  if (!query.data) return <p role="status">正在加载策略…</p>;
  const strategy = query.data.strategy;
  const dependencies = session.strategyDependencies(strategy);
  const dependencyText = (key: 'fields' | 'variables') => dependencies.ok ? dependencies.value[key].join('、') || '无' : '暂无法计算，请刷新后重试';
  return <section className="axc-editor">
    <Descriptions column={2} data={[
      { key: '名称', value: strategy.name },
      { key: '编码', value: strategy.code },
      { key: '状态', value: <Tag>{STRATEGY_STATUS_LABELS[strategy.status]}</Tag> },
      { key: '事件', value: `${host.events[strategy.event]?.label ?? strategy.event}（${strategy.event}）` },
      { key: '优先级', value: strategy.priority },
      { key: '更新时间', value: formatHostDateTime(query.data.updatedAt, host.timezone) },
    ]} />
    <Typography.Title heading={5}>依赖</Typography.Title>
    <p>字段：{dependencyText('fields')}</p>
    <p>变量：{dependencyText('variables')}</p>
    <Typography.Title heading={5}>策略 JSON</Typography.Title>
    <ReadonlyJson value={strategy} label="策略 JSON" />
    <Typography.Title heading={5}>变更记录</Typography.Title>
    <ChangeLog log={log} timezone={host.timezone} />
  </section>;
}
