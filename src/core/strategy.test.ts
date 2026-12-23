import { describe, expect, it } from 'vitest';
import { changeMode, createStrategy, sortStrategies } from './strategy';
import type { HostCatalog } from './protocol';

const host = { events: { publish: { label: 'Publish', fields: ['id'] } } } as unknown as HostCatalog;

describe('strategy protocol helpers', () => {
  it('moves normal outputs into If and reports discarded branches', () => {
    const original = createStrategy(host);
    original.condition = { combinator: 'and', not: false, rules: [{ field: 'id', operator: '=', value: '1' }] };
    const branches = changeMode(original, 'branches').strategy;
    expect(branches.condition).toBeNull();
    expect(branches.branches?.[0].condition).toEqual(original.condition);
    branches.branches!.push({ condition: original.condition, outputs: branches.outputs! });
    const result = changeMode(branches, 'normal');
    expect(result.strategy.branches).toBeNull();
    expect(result.notice).toContain('1 个分支');
  });
  it('refuses branch mode for plugin strategies', () => {
    const original = createStrategy(host);
    original.plugin = { version: 1 };
    expect(changeMode(original, 'branches').strategy).toBe(original);
  });
  it('sorts by event, priority and code', () => {
    const rows = [{ event: 'b', priority: 1, code: 'a' }, { event: 'a', priority: 2, code: 'b' }, { event: 'a', priority: 1, code: 'z' }, { event: 'a', priority: 1, code: 'a' }];
    expect(sortStrategies(rows).map(row => row.code)).toEqual(['a', 'z', 'b', 'a']);
  });
});
