import { describe, expect, it } from 'vitest';
import { formatIssue, issueAt, longestPrefixLength, pathKey } from '../src/core/issues';

describe('core issues', () => {
  const issues = [
    { code: 'required', path: ['spec', 'code'], params: {} },
    { code: 'tooLong', path: ['spec', 'name'], params: { max: 32 } },
    { code: 'unknownEvent', path: ['spec', 'events', 0], params: { event: 'missing' } },
  ];
  it('formats localized messages and unknown codes', () => {
    expect(formatIssue(issues[0])).toBe('必填项');
    expect(formatIssue(issues[1])).toBe('超出长度上限 32');
    expect(formatIssue(issues[2])).toContain('missing');
    expect(formatIssue({ code: 'custom', path: [], params: { value: 3 } }, { custom: 'value={value}' })).toBe('value=3');
  });
  it('selects issues by path prefix without false prefix matches', () => {
    expect(issueAt(issues, ['spec'])).toHaveLength(3);
    expect(issueAt(issues, ['spec', 'code'])).toHaveLength(1);
    expect(issueAt(issues, ['spec', 'co'])).toHaveLength(0);
    expect(longestPrefixLength(['spec', 0, 'name'], ['spec', 0])).toBe(true);
    expect(longestPrefixLength(['spec'], ['spec', 0])).toBe(false);
    expect(pathKey(['spec', 0])).toBe('["spec",0]');
  });
});
