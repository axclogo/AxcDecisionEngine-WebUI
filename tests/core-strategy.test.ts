import { describe, expect, it } from 'vitest';
import { changeMode, createStrategy, defaultOutput, isEditableStatus, sortStrategies } from '../src/core/strategy';
import type { Strategy } from '../src/core';
import { demoHost } from './host-seed';

const host = demoHost();
const strategy = (code: string, priority: number, event = 'order'): Strategy => ({ ...createStrategy(host), code, name: code, priority, event, outputs: { labels: [code.toUpperCase()], decision: 'PASS', interrupt: false } });

describe('core strategy helpers', () => {
  it('creates an editable draft from the first host event', () => {
    expect(createStrategy(host)).toMatchObject({ code: '', status: 'draft', priority: 1, event: 'order', mode: 'normal', plugin: null });
  });
  it('sorts by event, priority, then code without mutating input', () => {
    const input = [strategy('z', 2), strategy('b', 1, 'login'), strategy('a', 2), strategy('a', 1)];
    expect(sortStrategies(input).map(item => `${item.event}:${item.priority}:${item.code}`)).toEqual(['login:1:b', 'order:1:a', 'order:2:a', 'order:2:z']);
    expect(input[0].code).toBe('z');
  });
  it('switches normal/branches modes and preserves outputs', () => {
    const normal = strategy('one', 1);
    const branched = changeMode(normal, 'branches').strategy;
    const empty = { combinator: 'and', not: false, rules: [] };
    expect(branched).toMatchObject({ mode: 'branches', condition: null, outputs: null, branches: [{ condition: empty, outputs: normal.outputs }] });
    expect(changeMode(branched, 'normal').strategy).toMatchObject({ mode: 'normal', condition: empty, outputs: normal.outputs, branches: null });
    expect(changeMode({ ...normal, plugin: { name: 'p' } }, 'branches').notice).toContain('插件');
  });
  it('reports editable statuses and zero defaults', () => {
    expect(isEditableStatus('trial')).toBe(true); expect(isEditableStatus('online')).toBe(true);
    expect(isEditableStatus('draft')).toBe(false); expect(isEditableStatus('offline')).toBe(false);
    expect(defaultOutput('number')).toBe(0); expect(defaultOutput('boolean')).toBe(false); expect(defaultOutput('array')).toEqual([]);
  });
});
