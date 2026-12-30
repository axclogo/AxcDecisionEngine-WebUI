import type { ConditionReport as EvalConditionReport, HostBranchOutcome, HostDecision, HostExecutionReport, HostReportBranch, HostReportStrategy } from '@axclogo/uikit/report';
import { decisionLevelLabel, decisionText, STRATEGY_STATUS_LABELS } from './strategy';
import type { ConditionReport, HostCatalog, Outputs, Strategy, StrategyRecord, TraceDetail } from './protocol';

const MODE_LABELS: Record<'normal' | 'branches' | 'plugin', string> = { normal: '普通', branches: '分支', plugin: '插件' };

/** Host label of a decision level id; `null` means the outputs only add labels. */
function decisionLabel(decision: string | null, host: HostCatalog): string {
  return decision === null ? '无决策等级' : decisionLevelLabel(decision, host);
}

function configured(outputs: Outputs | null | undefined, host: HostCatalog): Pick<HostReportBranch, 'configuredDecision' | 'description'> {
  if (!outputs) return { configuredDecision: { label: '无输出' } };
  const parts = [outputs.labels.length ? `标签 ${outputs.labels.join('、')}` : '', outputs.interrupt ? '命中后中断' : ''].filter(Boolean);
  return { configuredDecision: { label: decisionLabel(outputs.decision, host) }, ...(parts.length ? { description: parts.join('；') } : {}) };
}

/** The engine error of a failed strategy, as the host recorded it. */
function failure(trace: StrategyRecord): HostBranchOutcome {
  return { status: 'failed', error: trace.reason ? JSON.parse(JSON.stringify(trace.reason)) : '执行失败' };
}

/** Outcome for a branch the engine never reached: a failure, or a strategy skipped before evaluation. */
function notReached(trace: StrategyRecord): HostBranchOutcome {
  return trace.conclusion === 'error' ? failure(trace) : { status: 'skipped', reason: 'notSelected' };
}

/**
 * The engine embeds Eval's condition reports unchanged but declares them loosely (`matched?: boolean`); Eval's own
 * type is the exact union UIKit renders. This is the one place the two declarations meet.
 * 引擎原样嵌入 Eval 条件报告但类型声明较宽，UIKit 使用 Eval 的精确类型；两者只在此处对接。
 */
function evaluated(report: ConditionReport): HostBranchOutcome {
  return { status: 'evaluated', report: report as EvalConditionReport };
}

function normalBranches(trace: StrategyRecord, definition: Strategy | undefined, host: HostCatalog): { branches: HostReportBranch[]; selected?: string } {
  const report = trace.trace?.type === 'condition' ? trace.trace.report : null;
  const branch: HostReportBranch = { branchId: 'if', label: 'If', ...configured(definition?.outputs ?? trace.outputs, host), outcome: report ? evaluated(report) : notReached(trace) };
  return { branches: [branch], selected: trace.conclusion === 'hit' || trace.conclusion === 'trialHit' ? 'if' : undefined };
}

function branchModeBranches(trace: StrategyRecord, definition: Strategy | undefined, host: HostCatalog): { branches: HostReportBranch[]; selected?: string } {
  const reports = trace.trace?.type === 'branches' ? trace.trace.reports : [];
  const configuredBranches = definition?.branches ?? reports.map(() => null);
  const hitIndex = typeof trace.branch === 'number' ? trace.branch : undefined;
  const branches: HostReportBranch[] = configuredBranches.map((item, index) => {
    const report = reports[index];
    const outcome: HostBranchOutcome = report ? evaluated(report)
      : hitIndex !== undefined && index > hitIndex ? { status: 'skipped', reason: 'earlierBranchMatched' }
        : notReached(trace);
    return { branchId: `branch-${index}`, label: index === 0 ? 'If' : `Else if ${index}`, ...configured(item?.outputs, host), outcome };
  });
  if (definition?.else) {
    const outcome: HostBranchOutcome = trace.branch === 'else' ? { status: 'selectedElse' }
      : hitIndex !== undefined ? { status: 'skipped', reason: 'earlierBranchMatched' }
        : notReached(trace);
    branches.push({ branchId: 'else', label: 'Else', ...configured(definition.else.outputs, host), outcome });
  }
  const selected = trace.branch === 'else' ? 'else' : hitIndex !== undefined ? `branch-${hitIndex}` : undefined;
  return { branches, selected };
}

/** A plugin strategy reads as its precondition (when configured) followed by its postcondition. */
function pluginBranches(trace: StrategyRecord, definition: Strategy | undefined, host: HostCatalog): { branches: HostReportBranch[]; selected?: string } {
  const pre = trace.trace?.type === 'plugin' ? trace.trace.pre : null;
  const post = trace.trace?.type === 'plugin' ? trace.trace.post : null;
  const outputs = configured(definition?.outputs ?? trace.outputs, host);
  const branches: HostReportBranch[] = [];
  if (pre) branches.push({ branchId: 'pre', label: '前置条件', ...outputs, outcome: evaluated(pre) });
  const postOutcome: HostBranchOutcome = post ? evaluated(post)
    : pre && pre.matched === false ? { status: 'skipped', reason: 'preconditionFailed' }
      : notReached(trace);
  branches.push({ branchId: 'post', label: '后置条件', ...outputs, outcome: postOutcome });
  return { branches, selected: trace.conclusion === 'hit' || trace.conclusion === 'trialHit' ? 'post' : undefined };
}

function modeOf(trace: StrategyRecord, definition: Strategy | undefined): 'normal' | 'branches' | 'plugin' {
  if (trace.trace?.type === 'plugin' || definition?.plugin) return 'plugin';
  if (trace.trace?.type === 'branches' || definition?.mode === 'branches') return 'branches';
  return 'normal';
}

/**
 * Builds the UIKit execution-report envelope from a stored trace. Every outcome comes from the engine's
 * reports, conclusion and selected branch; nothing is evaluated here.
 * 从已存回溯构建 UIKit 执行报告信封；所有结果都来自引擎报告、结论与命中分支，此处不做任何求值。
 */
export function executionReport(detail: TraceDetail, host: HostCatalog): HostExecutionReport {
  const result = detail.result;
  const strategies: HostReportStrategy[] = result.strategies.map((trace, index) => {
    const definition = detail.strategies.find(strategy => strategy.code === trace.code);
    const mode = modeOf(trace, definition);
    const { branches, selected } = mode === 'plugin' ? pluginBranches(trace, definition, host)
      : mode === 'branches' ? branchModeBranches(trace, definition, host)
        : normalBranches(trace, definition, host);
    return {
      strategyId: trace.code,
      version: result.setVersion,
      name: definition?.name ?? trace.code,
      executionOrder: index + 1,
      mode: `${MODE_LABELS[mode]} · ${STRATEGY_STATUS_LABELS[trace.status]}`,
      ...(selected ? { selectedBranchId: selected } : {}),
      branches,
    };
  });
  const finalDecision: HostDecision = { label: decisionText(result, host) };
  return { schemaVersion: 1, executionId: result.eventId, status: 'completed', finalDecision, strategies };
}
