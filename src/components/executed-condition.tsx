import { ConditionSimulationResult, type ConditionField, type ConditionSimulation, type ConditionValue } from '@axclogo/uikit/condition';
import '@axclogo/uikit/condition/styles.css';

/** Read-only view of a completed engine/AxcEval condition trace. UIKit only presents the supplied result. / 已完成条件轨迹的只读视图；UIKit 仅展示宿主提供的结果。 */
export function ExecutedCondition({ condition, fields, result, record, label }: { condition: ConditionValue; fields: ConditionField[]; result: ConditionSimulation; record: Record<string, unknown>; label: string }) {
  return <ConditionSimulationResult aria-label={label} fields={fields} value={condition} result={result} record={record} />;
}
