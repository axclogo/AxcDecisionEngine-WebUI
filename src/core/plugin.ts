/**
 * The one boundary between a stored plugin plan (`Strategy.plugin`, a `JsonObject` to the engine) and the UIKit
 * plugin editor's `PluginPlan`. Both are the same JSON; UIKit's editor validates the plan it emits.
 * 存储的插件方案与 UIKit 插件编辑器 `PluginPlan` 之间的唯一转换处。
 */
import type { PluginPlan } from '@axclogo/uikit/decision-plugins';
import type { JsonObject } from './protocol';

export function toPluginPlan(value: JsonObject): PluginPlan { return value as unknown as PluginPlan; }
export function fromPluginPlan(plan: PluginPlan): JsonObject { return plan as unknown as JsonObject; }
