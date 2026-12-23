import { describe, expect, it } from 'vitest';
import { formatIssue, longestPrefixLength } from './issues';

describe('issue presentation', () => {
  it('formats engine seconds as human-readable durations', () => {
    expect(formatIssue({ code: 'maxLagTooLong', path: ['spec', 'maxLag'], params: { limit: 600 } })).toContain('10 分钟');
    expect(formatIssue({ code: 'noChannel', path: [], params: { fastest: 2 } })).toContain('2 秒');
  });
  it('retains unknown codes and parameters', () => {
    expect(formatIssue({ code: 'newCode', path: [], params: { value: 1 } })).toBe('newCode {"value":1}');
  });
  it('matches the longest registered prefix', () => {
    expect(longestPrefixLength(['spec', 'window', 'count'], ['spec', 'window'])).toBe(true);
    expect(longestPrefixLength(['spec'], ['spec', 'window'])).toBe(false);
    expect(longestPrefixLength(['spec', 'windowType'], ['spec', 'window'])).toBe(false);
  });
});
