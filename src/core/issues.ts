import type { Issue, IssuePath } from './protocol';
import { TIME_UNIT_SECONDS } from './variable';

export const issueMessages: Record<string, string> = {
  type: '类型错误：应为 {expected}', required: '必填项', unknownKey: '协议之外的属性 {key}', tooLong: '超出长度上限 {max}',
  outOfRange: '超出范围 {min}–{max}', pattern: '格式不符合 {rule}', duplicate: '重复：{value}', unknownKind: '未知变量种类 {kind}',
  unknownEvent: '事件不存在：{event}', unknownField: '字段不存在：{field}', fieldNotShared: '不是所有所选事件都带字段 {field}',
  unknownAggregation: '统计方式不存在：{value}', targetNotAllowed: '该统计方式不需要累计对象', targetType: '累计对象类型不符合，应为 {expected}',
  windowNotAllowed: '该统计方式不支持此窗口', unknownUnit: '时间单位不存在：{value}', seriesPoints: '观察范围与点间隔算出的点数 {points} 越界（{min}–{max}）',
  periodOverlap: '往前偏移短于比较周期，本期与对比期重叠', trendNeedsNumber: '趋势只能基于输出数值的统计方式',
  maxLagTooLong: '最大可接受延迟必须短于 {limit}', maxLagNotAllowed: '上一周期窗口不配最大延迟', noChannel: '没有满足延迟要求的计算通道，最快通道为 {fastest}',
  unknownProvider: '取值方不存在：{value}', providerConfig: '取值方配置不合法：{key}', defaultValueType: '默认值类型与输出类型不符：应为 {expected}',
  expressionSyntax: '表达式无法解析：{detail}', unknownReference: '引用了不存在的字段或变量：{name}', scriptEntry: '脚本必须定义 function run(input)',
  testsRequired: '至少需要一条测试用例', testsFailed: '测试未全部通过', reservedWord: 'CEL 保留字不能用作编码', reservedPrefix: '字段名不能使用保留前缀',
  namePrefixConflict: '字段名与另一字段名前缀冲突', dependencyCycle: '变量依赖成环：{cycle}', duplicateStrategy: '策略编码重复：{value}',
  modeMismatch: '当前模式不允许 {key}', emptyOutputs: '至少需要标签或决策结果之一', labelInvalid: '标签不合法：{value}',
  unknownDecisionLevel: '决策等级不存在：{value}', frequencyKeyField: '频控字段不存在：{field}', variableNotOnEvent: '变量 {variable} 在当前事件上不可用（缺 {field}）',
  fallbackReason: 'AI 使用表达式或脚本时必须说明为什么更简单的种类不够用',
  conditionShape: '前置条件不是合法的条件协议', option: '选项不合法', outputName: '输出名不合法', inputField: '输入字段不合法',
  pluginFailed: '插件失败', evalError: '求值出错', runtimeError: '运行出错', timeout: '超时', mismatch: '结果不符', missingInput: '缺少输入',
};

export function formatIssue(issue: Issue, messages: Record<string, string> = issueMessages): string {
  const template = messages[issue.code] ?? `${issue.code} ${JSON.stringify(issue.params)}`;
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = issue.params[key];
    if ((issue.code === 'maxLagTooLong' && key === 'limit') || (issue.code === 'noChannel' && key === 'fastest')) {
      const units: Array<keyof typeof TIME_UNIT_SECONDS> = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second'];
      const unit = units.find(candidate => Number(value) % TIME_UNIT_SECONDS[candidate] === 0) ?? 'second';
      const names = { second: '秒', minute: '分钟', hour: '小时', day: '天', week: '周', month: '月', quarter: '季', year: '年' };
      return `${Number(value) / TIME_UNIT_SECONDS[unit]} ${names[unit]}`;
    }
    return value === undefined ? `{${key}}` : typeof value === 'string' ? value : JSON.stringify(value);
  });
}

export function longestPrefixLength(path: IssuePath, prefix: IssuePath): boolean {
  return prefix.length <= path.length && prefix.every((part, i) => path[i] === part);
}

export function issueAt(issues: Issue[], path: IssuePath): Issue[] {
  return issues.filter(issue => longestPrefixLength(issue.path, path));
}

export const pathKey = (path: IssuePath) => JSON.stringify(path);
