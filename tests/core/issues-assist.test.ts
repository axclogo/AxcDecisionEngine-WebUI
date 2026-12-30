import { describe, expect, it } from 'vitest';
import { adaptDecisionEngine, SUPPORTED_PROTOCOL_VERSION, type Issue, type VariableDefinition } from '../../src/core';
import { buildVariableAssistRequest, parseVariableAssistResponse } from '../../src/core/assist';
import { checkHostCatalog } from '../../src/core/engine';
import { draftIssues, errorIssues, formatIssue, isAffectedIssue, issueAt, isPathPrefix, mergeIssues, prefixIssues, relativeIssues } from '../../src/core/issues';
import { HttpError } from '../../src/client';
import { engine, rawEngine, seedDefinitions, seedHost, seedSession } from '../engine';

describe('issue paths', () => {
  const issues: Issue[] = [
    { code: 'required', path: ['spec', 'code'], params: {} },
    { code: 'tooLong', path: ['spec', 'name'], params: { max: 32 } },
    { code: 'unknownEvent', path: ['strategies', 1, 'event'], params: { event: 'missing' } },
    { code: 'type', path: ['affected', 'other', 'spec'], params: { expected: 'number' } },
  ];
  it('selects by whole path segments', () => {
    expect(issueAt(issues, ['spec'])).toHaveLength(2);
    expect(issueAt(issues, ['spec', 'co'])).toHaveLength(0);
    expect(isPathPrefix(['spec', 0, 'name'], ['spec', 0])).toBe(true);
    expect(isPathPrefix(['spec'], ['spec', 0])).toBe(false);
  });
  it('moves issues between a parent and a nested value', () => {
    expect(relativeIssues(issues, ['spec'])).toEqual([{ ...issues[0], path: ['code'] }, { ...issues[1], path: ['name'] }]);
    expect(prefixIssues([issues[0]], ['value'])[0].path).toEqual(['value', 'spec', 'code']);
    expect(draftIssues(issues, 1)).toEqual([{ ...issues[2], path: ['event'] }]);
  });
  it('keeps other definitions’ issues apart and merges host issues without repeats', () => {
    expect(issues.filter(isAffectedIssue)).toEqual([issues[3]]);
    expect(mergeIssues([issues[0]], [issues[0], issues[1]])).toEqual([issues[0], issues[1]]);
    expect(errorIssues(new HttpError(422, 'bad', [issues[0]]))).toEqual([issues[0]]);
    expect(errorIssues(new Error('x'))).toEqual([]);
    expect(errorIssues(null)).toEqual([]);
  });
  it('formats messages, durations in seconds and unknown codes', () => {
    expect(formatIssue(issues[1])).toBe('超出长度上限 32');
    expect(formatIssue({ code: 'maxLagTooLong', path: [], params: { limit: 600 } })).toContain('10 分钟');
    expect(formatIssue({ code: 'noChannel', path: [], params: { fastest: 2 } })).toContain('2 秒');
    expect(formatIssue({ code: 'newCode', path: [], params: { value: 1 } })).toBe('newCode {"value":1}');
    expect(formatIssue({ code: 'custom', path: [], params: { value: 3 } }, { custom: 'value={value} {missing}' })).toBe('value=3 {missing}');
  });
});

describe('engine adapter', () => {
  it('accepts the published engine and checks the host catalog with it', () => {
    expect(adaptDecisionEngine(rawEngine).PROTOCOL_VERSION).toBe(SUPPORTED_PROTOCOL_VERSION);
    expect(checkHostCatalog(engine, { protocolVersion: 1, host: seedHost() })).toEqual(seedHost());
    expect(() => checkHostCatalog(engine, { protocolVersion: 2, host: seedHost() })).toThrow('协议版本不一致');
    expect(() => checkHostCatalog(engine, { protocolVersion: 1, host: { ...seedHost(), timezone: '' } })).toThrow('宿主目录校验失败');
  });
  it('names what an engine module lacks', () => {
    expect(() => adaptDecisionEngine(null)).toThrow(TypeError);
    expect(() => adaptDecisionEngine({ ...rawEngine, validateHost: undefined })).toThrow('validateHost');
    expect(() => adaptDecisionEngine({ ...rawEngine, PROTOCOL_VERSION: 2 })).toThrow('不支持的引擎协议版本 2');
    expect(() => adaptDecisionEngine({ ...rawEngine, PROTOCOL_CONSTANTS: null })).toThrow('PROTOCOL_CONSTANTS');
    expect(() => adaptDecisionEngine({ ...rawEngine, PROTOCOL_CONSTANTS: { ...rawEngine.PROTOCOL_CONSTANTS, timeUnits: null } })).toThrow('timeUnits');
    expect(() => adaptDecisionEngine({ ...rawEngine, PROTOCOL_CONSTANTS: { ...rawEngine.PROTOCOL_CONSTANTS, seriesPoints: { min: 3, max: 1 } } })).toThrow('seriesPoints');
    expect(() => adaptDecisionEngine({ ...rawEngine, PROTOCOL_CONSTANTS: { ...rawEngine.PROTOCOL_CONSTANTS, limits: [] } })).toThrow('limits');
  });
});

describe('variable AI assist', () => {
  const current: VariableDefinition = { version: 1, code: 'payable', name: '应付', description: '', kind: 'expression', spec: { event: 'order', expression: 'amount + 1.0', outputType: 'number', onError: { mode: 'fail' }, tests: [{ inputs: { amount: 1 }, expected: 2 }] } };
  it('asks with the engine schema, host limits and existing codes', () => {
    const session = seedSession();
    const built = buildVariableAssistRequest({ model: 'm', requirement: '算应付', current, session, draft: {} });
    if (!built.ok) throw new Error('the engine describes variables for the seeded host');
    const request = built.value;
    const schema = session.variableJsonSchema();
    expect((request.response_schema as { properties: Record<string, unknown> }).properties.value).toEqual(schema.ok && schema.value);
    expect(request.prompt).toContain('算应付');
    expect(request.prompt).toContain(`${session.constants.limits.testCount[0]}–${session.constants.limits.testCount[1]} 条 tests`);
    expect(request.prompt).toContain('order_amount_half.category');
  });
  it('checks the envelope itself and the definition with the engine', () => {
    const session = seedSession();
    const broken = parseVariableAssistResponse({ explanation: '', kind: 'expression', value: { ...current, code: '' }, extra: 1 }, session, {});
    expect(broken.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['unknownKey', 'required', 'fallbackReason']));
    expect(broken.issues.some(issue => issue.path[0] === 'value' && issue.path[1] === 'code')).toBe(true);
    expect(parseVariableAssistResponse('x', session, {}).issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['required', 'unknownKind']));
    expect(parseVariableAssistResponse({ explanation: 'x'.repeat(501), kind: 'lookup', fallbackReason: 1, value: current }, session, {}).issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['tooLong', 'type']));
    const good = parseVariableAssistResponse({ explanation: '加一', kind: 'expression', fallbackReason: '需要计算', value: current }, session, {});
    expect(good).toEqual({ issues: [], answer: { explanation: '加一', kind: 'expression', fallbackReason: '需要计算', value: current } });
  });
  it('keeps the code and kind of an edited variable', () => {
    const session = seedSession();
    const stored = seedDefinitions()[0];
    const result = parseVariableAssistResponse({ explanation: 'ok', kind: 'expression', fallbackReason: 'needed', value: current }, session, { replaces: stored.code }, stored);
    expect(result.issues).toContainEqual({ code: 'lockedField', path: ['value'], params: { key: '编码或种类' } });
  });
});
