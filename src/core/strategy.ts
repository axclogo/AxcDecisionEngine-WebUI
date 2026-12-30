/** Strategy editing: defaults, labels and every edit the strategy editor makes, as one reducer. / 策略编辑。 */
import { emptyCondition } from './condition';
import { runOrder } from './engine-rules';
import type { Branch, Condition, Frequency, HostCatalog, JsonObject, Outputs, Strategy, StrategyRecord, StrategyStatus } from './protocol';

export const EMPTY_OUTPUTS: Outputs = { labels: [], decision: null, interrupt: false };
const emptyOutputs = (): Outputs => ({ ...EMPTY_OUTPUTS, labels: [] });
export function createStrategy(host: HostCatalog): Strategy {
  return { code: '', name: '', description: '', event: Object.keys(host.events)[0] ?? '', status: 'draft', priority: 1, mode: 'normal', condition: null, plugin: null, outputs: emptyOutputs(), branches: null, else: null, frequency: null, pluginCall: null };
}

/** Every edit the strategy editor makes. Field edits (`patch`) are plain; the others keep the strategy coherent. */
export type StrategyEdit =
  | { type: 'patch'; patch: Partial<Pick<Strategy, 'code' | 'name' | 'description' | 'priority' | 'pluginCall'>> }
  | { type: 'event'; event: string }
  | { type: 'mode'; mode: Strategy['mode'] }
  | { type: 'condition'; condition: Condition }
  | { type: 'usePlugin'; plugin: JsonObject }
  | { type: 'useCondition' }
  | { type: 'plugin'; plugin: JsonObject }
  | { type: 'outputs'; outputs: Outputs }
  | { type: 'branch'; index: number; branch: Branch }
  | { type: 'addBranch' }
  | { type: 'removeBranch'; index: number }
  | { type: 'else'; outputs: Outputs | null }
  | { type: 'frequency'; frequency: Frequency | null };

/** The result of an edit, with a notice when the edit dropped configuration the user had made. */
export type EditResult = { strategy: Strategy; notice?: string };

export function editStrategy(strategy: Strategy, edit: StrategyEdit, host: HostCatalog): EditResult {
  switch (edit.type) {
    case 'patch': return { strategy: { ...strategy, ...edit.patch } };
    case 'event': {
      // Conditions and plugins read the event's fields, so they start over; outputs are kept.
      const fields = host.events[edit.event]?.fields ?? [];
      const frequency = strategy.frequency && !fields.includes(strategy.frequency.key) ? (fields[0] ? { ...strategy.frequency, key: fields[0] } : null) : strategy.frequency;
      const branches = strategy.mode === 'branches' ? [{ condition: emptyCondition(), outputs: strategy.branches?.[0]?.outputs ?? emptyOutputs() }] : null;
      return { strategy: { ...strategy, event: edit.event, condition: null, plugin: null, pluginCall: null, branches, else: null, frequency } };
    }
    case 'mode': return changeMode(strategy, edit.mode);
    case 'condition': return { strategy: { ...strategy, condition: edit.condition } };
    case 'usePlugin': return { strategy: { ...strategy, condition: null, plugin: edit.plugin, pluginCall: 'lazy' } };
    case 'useCondition': return { strategy: { ...strategy, condition: null, plugin: null, pluginCall: null } };
    case 'plugin': return { strategy: { ...strategy, plugin: edit.plugin } };
    case 'outputs': return { strategy: { ...strategy, outputs: edit.outputs } };
    case 'branch': return { strategy: { ...strategy, branches: (strategy.branches ?? []).map((branch, index) => index === edit.index ? edit.branch : branch) } };
    case 'addBranch': return { strategy: { ...strategy, branches: [...(strategy.branches ?? []), { condition: emptyCondition(), outputs: emptyOutputs() }] } };
    case 'removeBranch': return { strategy: { ...strategy, branches: (strategy.branches ?? []).filter((_, index) => index !== edit.index) } };
    case 'else': return { strategy: { ...strategy, else: edit.outputs ? { outputs: edit.outputs } : null } };
    case 'frequency': return { strategy: { ...strategy, frequency: edit.frequency } };
  }
}

/** Switches between one condition and branches. Plugins only run in normal mode; extra branches are dropped. */
export function changeMode(strategy: Strategy, mode: Strategy['mode']): EditResult {
  if (strategy.mode === mode) return { strategy };
  if (mode === 'branches') {
    if (strategy.plugin) return { strategy, notice: '插件策略不支持分支模式。' };
    return { strategy: { ...strategy, mode, condition: null, plugin: null, outputs: null, pluginCall: null, branches: [{ condition: strategy.condition ?? emptyCondition(), outputs: strategy.outputs ?? emptyOutputs() }] } };
  }
  const count = strategy.branches?.length ?? 0;
  const first = strategy.branches?.[0];
  return {
    strategy: { ...strategy, mode: 'normal', branches: null, else: null, condition: first?.condition ?? null, outputs: first?.outputs ?? emptyOutputs(), plugin: null, pluginCall: null },
    notice: dropped(count - 1, Boolean(strategy.else)),
  };
}
function dropped(branches: number, otherwise: boolean): string | undefined {
  if (branches > 0) return `已清除不再可用的 ${branches} 个分支${otherwise ? '和 Else' : ''}。`;
  return otherwise ? '已清除不再可用的 Else。' : undefined;
}
/** A frequency control on the event's first field for one day, or `null` when the event has no fields. */
export function defaultFrequency(strategy: Strategy, host: HostCatalog): Frequency | null {
  const key = host.events[strategy.event]?.fields[0];
  return key ? { key, window: { count: 1, unit: 'day' } } : null;
}

/** Codes of the strategies of `draft`'s event that the engine runs before it. */
export function earlierStrategies(draft: Strategy, others: readonly Strategy[]): string[] {
  return others.filter(other => other.event === draft.event && other.code !== draft.code && runOrder(other, draft) < 0).sort(runOrder).map(strategy => strategy.code);
}

/** Labels of a strategy's conclusion in one decision. */
export const CONCLUSION_LABELS: Record<StrategyRecord['conclusion'], string> = { hit: '命中', trialHit: '试运行命中', miss: '未命中', error: '错误', skipped: '跳过' };
/** Which branch produced a strategy's outputs: 无, Else or 分支 N. */
export function branchText(branch: StrategyRecord['branch']): string { return branch === null ? '无' : branch === 'else' ? 'Else' : `分支 ${branch + 1}`; }
export const STRATEGY_STATUS_LABELS: Record<StrategyStatus, string> = { draft: '草稿', trial: '试运行', online: '运行中', offline: '已下线' };
/** The final decision of one event as shown to users: 未命中, 命中（无决策等级） or the decision level's label. */
export function decisionText(result: { hit: boolean; decision: string | null }, host: HostCatalog): string {
  if (!result.hit) return '未命中';
  if (result.decision === null) return '命中（无决策等级）';
  return decisionLevelLabel(result.decision, host);
}
/** The host's label for a decision level id, or the id itself when the host has no such level. */
export function decisionLevelLabel(decision: string, host: HostCatalog): string {
  return host.decisionLevels.find(level => level.id === decision)?.label ?? decision;
}
