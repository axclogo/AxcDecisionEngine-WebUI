/** AI assistance for variables: the request the model gets and the check of its answer. / 变量 AI 辅助。 */
import type { AssistRequest } from '@axclogo/uikit/condition';
import { prefixIssues } from './issues';
import type { Issue, VariableDefinition } from './protocol';
import type { DraftContext, EngineSession, Outcome } from './session';
import { MAX_LAG_RULE_TEXT, trendOutputNames } from './engine-rules';
import { isVariableKind, VARIABLE_KINDS } from './variable';

export type VariableAssistAnswer = { explanation: string; kind: VariableDefinition['kind']; fallbackReason?: string; value: VariableDefinition };
const EXPLANATION_MAX = 500;

/** The model request, or the issue when the engine cannot describe variables (its JSON schema) for this host. */
export function buildVariableAssistRequest({ model, requirement, current, session, draft }: { model: string; requirement: string; current: VariableDefinition; session: EngineSession; draft: DraftContext }): Outcome<AssistRequest> {
  const schema = session.variableJsonSchema();
  if (!schema.ok) return schema;
  const { host, constants } = session;
  const { limits } = constants;
  const prompt = [
    '根据需求生成一个变量定义。',
    '种类优先级：累计/趋势/静态 > 表达式 > 脚本；必须优先用高优先级种类，用表达式或脚本时在 fallbackReason 说明原因。',
    `宿主目录：${JSON.stringify(host)}`,
    `已有变量编码：${JSON.stringify(session.contextFor(draft).flatMap(def => def.kind === 'trend' ? trendOutputNames(def.code) : [def.code]))}`,
    `时间单位只能用 ${constants.timeUnits.join(' ')}。`,
    MAX_LAG_RULE_TEXT,
    '表达式用 CEL：直接写名字引用，只能用宿主目录 expression 里的函数和方法，除法常量写成小数。',
    `表达式和脚本必须带 ${limits.testCount[0]}–${limits.testCount[1]} 条 tests；脚本必须含 function run(input)，timeoutMs 为 ${limits.timeoutMs[0]}–${limits.timeoutMs[1]}。`,
    `当前定义：${JSON.stringify(current)}`,
    `用户需求原文：${requirement}`,
  ].join('\n');
  return {
    ok: true,
    value: { model, prompt, response_schema: { type: 'object', additionalProperties: false, required: ['explanation', 'kind', 'value'], properties: { explanation: { type: 'string', maxLength: EXPLANATION_MAX }, kind: { enum: VARIABLE_KINDS }, fallbackReason: { type: 'string' }, value: schema.value } } },
  };
}

/**
 * Checks a model answer: its own envelope here, the definition by the engine. `locked` is the code and kind an
 * edited variable must keep. Returns the issues and the answer as far as it could be read.
 */
export function parseVariableAssistResponse(response: unknown, session: EngineSession, draft: DraftContext, locked?: Pick<VariableDefinition, 'code' | 'kind'>): { issues: Issue[]; answer?: VariableAssistAnswer } {
  const issues: Issue[] = [];
  const object = response !== null && typeof response === 'object' && !Array.isArray(response) ? response as Record<string, unknown> : {};
  for (const key of Object.keys(object)) if (!['explanation', 'kind', 'fallbackReason', 'value'].includes(key)) issues.push({ code: 'unknownKey', path: [key], params: { key } });
  const { explanation, kind, fallbackReason, value } = object;
  if (typeof explanation !== 'string' || !explanation.trim()) issues.push({ code: 'required', path: ['explanation'], params: {} });
  else if ([...explanation].length > EXPLANATION_MAX) issues.push({ code: 'tooLong', path: ['explanation'], params: { max: EXPLANATION_MAX } });
  if (!isVariableKind(kind)) issues.push({ code: 'unknownKind', path: ['kind'], params: { kind: String(kind) } });
  if (fallbackReason !== undefined && typeof fallbackReason !== 'string') issues.push({ code: 'type', path: ['fallbackReason'], params: { expected: 'string' } });
  else if ((kind === 'expression' || kind === 'script') && !fallbackReason?.trim()) issues.push({ code: 'fallbackReason', path: ['fallbackReason'], params: {} });
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    issues.push({ code: 'required', path: ['value'], params: {} });
    return { issues };
  }
  const definition = value as VariableDefinition;
  if (definition.kind !== kind) issues.push({ code: 'type', path: ['value', 'kind'], params: { expected: String(kind) } });
  if (locked && (definition.code !== locked.code || definition.kind !== locked.kind)) issues.push({ code: 'lockedField', path: ['value'], params: { key: '编码或种类' } });
  issues.push(...prefixIssues(session.validateVariable(definition, draft), ['value']));
  return {
    issues,
    answer: {
      explanation: typeof explanation === 'string' ? explanation : '',
      kind: isVariableKind(kind) ? kind : definition.kind,
      ...(typeof fallbackReason === 'string' ? { fallbackReason } : {}),
      value: definition,
    },
  };
}
