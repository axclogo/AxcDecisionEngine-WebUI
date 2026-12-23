import { describe, expect, it } from 'vitest';
import { buildVariableAssistRequest, parseVariableAssistResponse } from './assist';
import type { DecisionEngine, HostCatalog, VariableDefinition } from './protocol';

const def: VariableDefinition = { version: 1, code: 'ratio', name: 'Ratio', description: '', kind: 'expression', spec: { event: null, expression: 'a / b', outputType: 'number', onError: { mode: 'fail' }, tests: [{ inputs: { a: 2, b: 1 }, expected: 2 }] } };
const host = { events: {}, providers: {}, expression: { functions: [], methods: [] } } as unknown as HostCatalog;
const engine = { variableJsonSchema: () => ({ type: 'object' }), validateVariable: (value: VariableDefinition) => value.code ? [] : [{ code: 'pattern', path: ['code'], params: { rule: 'code' } }] } as unknown as DecisionEngine;

describe('variable AI assist', () => {
  it('includes engine schema, host and requirement in the request', () => {
    const request = buildVariableAssistRequest({ model: 'm', requirement: 'compute ratio', current: def, host, definitions: [def], engine });
    expect((request.response_schema as { properties: Record<string, unknown> }).properties.value).toEqual({ type: 'object' });
    expect(request.prompt).toContain('compute ratio');
    expect(request.prompt).toContain('fallbackReason');
  });
  it('reports all response issues and requires fallback reason', () => {
    const result = parseVariableAssistResponse({ explanation: '', kind: 'expression', value: { ...def, code: '' } }, host, [def], engine);
    expect(result.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['required', 'fallbackReason', 'pattern']));
    expect(result.issues.find(issue => issue.code === 'pattern')?.path).toEqual(['value', 'code']);
  });
  it('rejects code and kind changes while editing', () => {
    const result = parseVariableAssistResponse({ explanation: 'ok', kind: 'expression', fallbackReason: 'needed', value: def }, host, [def], engine, { code: 'other', kind: 'expression' });
    expect(result.issues.some(issue => issue.path[0] === 'value')).toBe(true);
  });
});
