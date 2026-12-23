import type { AssistRequest, AssistTransport } from '@axclogo/uikit/condition';
import type { DecisionEngine, HostCatalog, Issue, VariableDefinition } from './protocol';
import { KIND_LABELS } from './variable';

export type VariableAssistInput = { model: string; requirement: string; current: VariableDefinition; host: HostCatalog; definitions: VariableDefinition[] };
export type VariableAssistResponse = { explanation: string; kind: VariableDefinition['kind']; fallbackReason?: string; value: VariableDefinition };

export function buildVariableAssistRequest({ model, requirement, current, host, definitions, engine }: VariableAssistInput & { engine: DecisionEngine }): AssistRequest {
  const prompt = [
    '根据需求生成一个变量定义。',
    '种类优先级：累计/趋势/静态 > 表达式 > 脚本；必须优先用高优先级种类，用表达式或脚本时在 fallbackReason 说明原因。',
    `宿主目录：${JSON.stringify(host)}`,
    `已有变量编码：${JSON.stringify(definitions.map(def => def.kind === 'trend' ? [`${def.code}.value`, `${def.code}.category`] : [def.code]))}`,
    '时间单位只能用 second minute hour day week month quarter year。',
    '累计和趋势必须给 maxLag（null 表示不限），须短于窗口（趋势短于比较周期或点间隔）；上一窗口填 null。',
    '表达式用 CEL：直接写名字引用，只能用宿主目录 expression 里的函数和方法，除法常量写成小数。',
    '表达式和脚本必须带 1–20 条 tests；脚本必须含 function run(input)，timeoutMs 为 1–1000。',
    `当前定义：${JSON.stringify(current)}`,
    `用户需求原文：${requirement}`,
  ].join('\n');
  return { model, prompt, response_schema: { type: 'object', additionalProperties: false, required: ['explanation', 'kind', 'value'], properties: { explanation: { type: 'string' }, kind: { enum: Object.keys(KIND_LABELS) }, fallbackReason: { type: 'string' }, value: engine.variableJsonSchema(host) } } };
}

export function parseVariableAssistResponse(response: unknown, host: HostCatalog, definitions: VariableDefinition[], engine: DecisionEngine, locked?: Pick<VariableDefinition, 'code' | 'kind'>): { issues: Issue[]; value?: VariableDefinition } {
  const issues: Issue[] = [];
  const object = response !== null && typeof response === 'object' ? response as Record<string, unknown> : {};
  const allowed = ['explanation', 'kind', 'fallbackReason', 'value'];
  for (const key of Object.keys(object)) if (!allowed.includes(key)) issues.push({ code: 'unknownKey', path: [key], params: { key } });
  if (typeof object.explanation !== 'string' || !object.explanation.trim()) issues.push({ code: 'required', path: ['explanation'], params: {} });
  else if ([...object.explanation].length > 500) issues.push({ code: 'tooLong', path: ['explanation'], params: { max: 500 } });
  const kind = object.kind;
  if (!Object.hasOwn(KIND_LABELS, String(kind))) issues.push({ code: 'unknownKind', path: ['kind'], params: { kind } });
  if ((kind === 'expression' || kind === 'script') && !(typeof object.fallbackReason === 'string' && object.fallbackReason.trim())) issues.push({ code: 'fallbackReason', path: ['fallbackReason'], params: {} });
  if (object.fallbackReason !== undefined && typeof object.fallbackReason !== 'string') issues.push({ code: 'type', path: ['fallbackReason'], params: { expected: 'string' } });
  const value = object.value as VariableDefinition | undefined;
  if (!value || typeof value !== 'object') issues.push({ code: 'required', path: ['value'], params: {} });
  else {
    if (value.kind !== kind) issues.push({ code: 'type', path: ['value', 'kind'], params: { expected: String(kind) } });
    if (locked && (value.code !== locked.code || value.kind !== locked.kind)) issues.push({ code: 'unknownKey', path: ['value'], params: { key: '编码或种类不可修改' } });
    issues.push(...engine.validateVariable(value, host, definitions).map(issue => ({ ...issue, path: ['value', ...issue.path] })));
  }
  return { issues, value: value && typeof value === 'object' ? value : undefined };
}

export type { AssistTransport };
