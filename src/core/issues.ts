import type { Issue, IssuePath } from './protocol';
import { formatSeconds } from './variable';

export const issueMessages: Record<string, string> = {
  type: '类型错误：应为 {expected}', required: '必填项', unknownKey: '协议之外的属性 {key}', tooLong: '超出长度上限 {max}',
  outOfRange: '超出范围 {min}–{max}', pattern: '格式不符合 {rule}', duplicate: '重复：{value}', unknownKind: '未知变量种类 {kind}',
  unknownEvent: '事件不存在：{event}', unknownField: '字段不存在：{field}', fieldNotShared: '不是所有所选事件都带字段 {field}',
  unknownAggregation: '统计方式不存在：{value}', targetNotAllowed: '该统计方式不需要累计对象', targetType: '累计对象类型不符合，应为 {expected}',
  windowNotAllowed: '该统计方式不支持此窗口', unknownUnit: '时间单位不存在：{value}', seriesPoints: '观察范围与点间隔算出的点数 {points} 越界（{min}–{max}）',
  periodOverlap: '往前偏移短于比较周期，本期与对比期重叠', trendNeedsNumber: '趋势只能基于次数、求和或去重个数',
  maxLagTooLong: '最大可接受延迟必须短于 {limit}', maxLagNotAllowed: '上一周期窗口不配最大延迟', noChannel: '没有满足延迟要求的计算通道，最快通道为 {fastest}',
  unknownProvider: '取值方不存在：{value}', providerConfig: '取值方配置不合法：{key}', defaultValueType: '默认值类型与输出类型不符：应为 {expected}',
  expressionSyntax: '表达式无法解析：{detail}', engineFailure: '引擎无法处理当前输入，请继续完成或检查语法（{detail}）', unknownReference: '引用了不存在的字段或变量：{name}', scriptEntry: '脚本必须定义 function run(input)',
  testsRequired: '至少需要一条测试用例', testsFailed: '测试未全部通过', lockedField: '保存后不能修改：{key}', staleData: '数据已被其他操作修改，请刷新后重试',
  engineInput: '引擎无法处理该输入：{detail}', tooLarge: '内容过大，最多 {maxBytes} 字节', operationCancelled: '操作已取消或超时', invalid: '请求不合法', rangeOrder: '结束时间必须晚于开始时间', rangeTooLong: '时间范围最长 {maxSeconds}', reservedWord: 'CEL 保留字不能用作编码', reservedPrefix: '字段名不能使用保留前缀',
  namePrefixConflict: '字段名与另一字段名前缀冲突', dependencyCycle: '变量依赖成环：{cycle}', duplicateStrategy: '策略编码重复：{value}',
  modeMismatch: '当前模式不允许 {key}', emptyOutputs: '至少需要标签或决策结果之一', labelInvalid: '标签不合法：{value}',
  unknownDecisionLevel: '决策等级不存在：{value}', frequencyKeyField: '频控字段不存在：{field}', variableNotOnEvent: '变量 {variable} 在当前事件上不可用（缺 {field}）',
  fallbackReason: 'AI 使用表达式或脚本时必须说明为什么更简单的种类不够用',
  option: '选项不合法', outputName: '输出名不合法', inputField: '输入字段不合法',
  pluginFailed: '插件失败', evalError: '求值出错', runtimeError: '运行出错', timeout: '超时', mismatch: '结果不符', missingInput: '缺少输入',
};

export function formatIssue(issue: Issue, messages: Record<string, string> = issueMessages): string {
  const template = messages[issue.code] ?? `${issue.code} ${JSON.stringify(issue.params)}`;
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = issue.params[key];
    if ((issue.code === 'maxLagTooLong' && key === 'limit') || (issue.code === 'noChannel' && key === 'fastest') || key === 'maxSeconds') return formatSeconds(Number(value));
    return value === undefined ? `{${key}}` : typeof value === 'string' ? value : JSON.stringify(value);
  });
}

// Issue paths. Every place that moves an issue between coordinate systems goes through these functions.
// 问题路径：问题在不同坐标系之间的移动只经过以下函数。

export function isPathPrefix(path: IssuePath, prefix: IssuePath): boolean {
  return prefix.length <= path.length && prefix.every((part, i) => path[i] === part);
}
/** Issues at or below `path`, unchanged. */
export function issueAt(issues: readonly Issue[], path: IssuePath): Issue[] {
  return issues.filter(issue => isPathPrefix(issue.path, path));
}
/** Issues at or below `prefix`, with paths relative to it (for nested editors such as one condition). */
export function relativeIssues(issues: readonly Issue[], prefix: IssuePath): Issue[] {
  return issueAt(issues, prefix).map(issue => ({ ...issue, path: issue.path.slice(prefix.length) }));
}
/** Issues of a nested value, with paths under `prefix` (for issues a nested check reported). */
export function prefixIssues(issues: readonly Issue[], prefix: IssuePath): Issue[] {
  return issues.map(issue => ({ ...issue, path: [...prefix, ...issue.path] }));
}
/** The draft's issues from a decision-set validation in which the draft is strategy `index`, relative to the draft. */
export function draftIssues(setIssues: readonly Issue[], index: number): Issue[] {
  return relativeIssues(setIssues, ['strategies', index]);
}
/**
 * Host write routes report issues relative to the written body, and issues of other definitions the write would break
 * as `['affected', <code>, ...path in that definition]`. These keep their prefix and are listed, not placed on fields.
 * 宿主写接口的问题路径相对于请求体；被波及的其他定义的问题为 ['affected', 编码, ...]，只在问题列表展示。
 */
export function isAffectedIssue(issue: Issue): boolean { return issue.path[0] === 'affected'; }
/** Local issues followed by host issues the local check did not already report. */
export function mergeIssues(local: readonly Issue[], host: readonly Issue[]): Issue[] {
  const key = (issue: Issue) => `${issue.code}\u0000${JSON.stringify(issue.path)}`;
  const seen = new Set(local.map(key));
  return [...local, ...host.filter(issue => !seen.has(key(issue)))];
}
/** The issues an error carries, when it is a host validation failure (`HttpError` with `issues`). */
export function errorIssues(error: unknown): Issue[] {
  const issues = error !== null && typeof error === 'object' ? (error as { issues?: unknown }).issues : undefined;
  return Array.isArray(issues) ? issues as Issue[] : [];
}
