import type { HostCatalog, Strategy } from './protocol';
import { NATURAL_UNITS, zeroValue } from './variable';

export const EMPTY_OUTPUTS = { labels: [], decision: null, interrupt: false };
export function createStrategy(host: HostCatalog): Strategy {
  return { code: '', name: '', description: '', event: Object.keys(host.events)[0], status: 'draft', priority: 1, mode: 'normal', condition: null, plugin: null, outputs: { ...EMPTY_OUTPUTS }, branches: null, else: null, frequency: null, pluginCall: null };
}

export function changeMode(strategy: Strategy, mode: Strategy['mode']): { strategy: Strategy; notice?: string } {
  if (strategy.mode === mode) return { strategy };
  if (mode === 'branches') {
    if (strategy.plugin) return { strategy, notice: '插件策略不支持分支模式。' };
    return { strategy: { ...strategy, mode, condition: null, plugin: null, outputs: null, pluginCall: null, branches: [{ condition: strategy.condition ?? { combinator: 'and', not: false, rules: [] }, outputs: strategy.outputs ?? { ...EMPTY_OUTPUTS } }] } };
  }
  const count = strategy.branches?.length ?? 0;
  return { strategy: { ...strategy, mode: 'normal', branches: null, else: null, condition: strategy.branches?.[0]?.condition ?? null, outputs: strategy.branches?.[0]?.outputs ?? { ...EMPTY_OUTPUTS }, plugin: null, pluginCall: null }, notice: count > 1 ? `已清除不再可用的 ${count - 1} 个分支。` : undefined };
}

export function sortStrategies<T extends { event: string; priority: number; code: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.event.localeCompare(b.event) || a.priority - b.priority || a.code.localeCompare(b.code));
}

export function isEditableStatus(status: Strategy['status']): boolean { return status === 'trial' || status === 'online'; }
export const FREQUENCY_UNITS = NATURAL_UNITS.filter(unit => ['minute', 'hour', 'day'].includes(unit));
export const defaultOutput = (type: 'string' | 'number' | 'boolean' | 'array') => zeroValue(type);
