import type { HostCatalog } from '../src/core';

/** UI guide §6.4 reference host. Demo data only; not a production host catalog. */
const DEMO_HOST: HostCatalog = {
  protocolVersion: 1,
  timezone: 'Asia/Shanghai',
  fields: {
    user: { label: '用户', dataType: 'string' },
    amount: { label: '金额', dataType: 'number' },
    channel: { label: '渠道', dataType: 'enum', options: ['app', 'web', 'store'] },
    region: { label: '地区', dataType: 'string' },
    tags: { label: '标签', dataType: 'array' },
    active: { label: '是否活跃', dataType: 'boolean' },
    createdAt: { label: '创建时间', dataType: 'datetime' },
  },
  events: {
    order: { label: '下单', fields: ['user', 'amount', 'channel', 'region', 'createdAt'] },
    login: { label: '登录', fields: ['user', 'channel', 'region', 'active', 'createdAt'] },
  },
  aggregations: {
    count: { label: '计数', targetTypes: null, unbounded: true, output: 'number' },
    sum: { label: '求和', targetTypes: ['number'], unbounded: true, output: 'number' },
    distinct: { label: '去重计数', targetTypes: ['string', 'enum'], unbounded: true, output: 'number' },
    last: { label: '最后值', targetTypes: ['string', 'number', 'boolean', 'date', 'datetime', 'enum'], unbounded: false, output: 'target' },
    top_n: { label: 'Top N', targetTypes: ['string', 'enum'], unbounded: true, output: 'array', topN: { min: 1, max: 20 } },
  },
  providers: {
    risk: {
      label: '风险评分',
      config: [{ key: 'model', label: '模型', options: ['rules', 'ml-v1'] }],
      outputType: { type: 'number' },
    },
    membership: {
      label: '会员等级',
      config: [{ key: 'source', label: '数据源', options: ['crm', 'legacy'] }],
      outputType: {
        byConfigKey: 'source',
        map: { crm: { type: 'enum', options: ['bronze', 'silver', 'gold'] }, legacy: { type: 'string' } },
        default: { type: 'string' },
      },
    },
  },
  expression: { functions: ['size', 'has'], methods: ['startsWith', 'contains'] },
  channels: [
    { id: 'realtime', label: '实时', lag: { count: 1, unit: 'minute' } },
    { id: 'hourly', label: '小时', lag: { count: 1, unit: 'hour' } },
    { id: 'daily', label: '天', lag: { count: 1, unit: 'day' } },
  ],
  decisionLevels: [
    { id: 'PASS', label: '通过' },
    { id: 'REVIEW', label: '人工审核' },
    { id: 'REJECT', label: '拒绝' },
  ],
  labelRule: { pattern: '^[A-Za-z][A-Za-z0-9_-]{0,31}$', maxLength: 32, maxCount: 8 },
};

export function demoHost(): HostCatalog { return structuredClone(DEMO_HOST); }
