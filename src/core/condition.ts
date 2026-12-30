/**
 * The one boundary between stored conditions and the UIKit condition editor. The engine stores a condition as the
 * Eval condition JSON (`Condition`, a `JsonObject`); the UIKit editor edits the same JSON as `ConditionValue`.
 * 存储的条件（Eval 条件 JSON）与 UIKit 条件编辑器之间的唯一转换处。
 */
import type { ConditionCatalog, ConditionField, ConditionValue } from '@axclogo/uikit/condition';
import type { Condition, HostCatalog, JsonObject } from './protocol';

/** A condition group with no rules. */
export function emptyCondition(): Condition { return { combinator: 'and', not: false, rules: [] }; }

/** The editor value of a stored condition; anything that is not a group yet (`null`, a partial draft) starts empty. */
export function toEditorCondition(value: Condition | null | undefined): ConditionValue {
  const group = value ?? null;
  if (group && (group.combinator === 'and' || group.combinator === 'or') && typeof group.not === 'boolean' && Array.isArray(group.rules)) {
    return group as unknown as ConditionValue;
  }
  return { combinator: 'and', not: false, rules: [] };
}
/** The stored form of an editor value. The editor emits plain JSON (rule values are JSON values). */
export function fromEditorCondition(value: ConditionValue): Condition { return value as unknown as Condition; }
/** An optional condition (variable preconditions): an empty group is stored as `null`. */
export function fromOptionalEditorCondition(value: ConditionValue): Condition | null { return value.rules.length ? fromEditorCondition(value) : null; }

/** Editor fields for host fields, by name; unknown names are skipped. */
export function hostConditionFields(host: HostCatalog, names: readonly string[]): ConditionField[] {
  return names.flatMap((name): ConditionField[] => {
    const field = host.fields[name];
    if (!field) return [];
    if (field.dataType === 'enum' || field.dataType === 'array') return [{ name, label: field.label, dataType: field.dataType, options: (field.options ?? []).map(value => ({ value, label: value })) }];
    return [{ name, label: field.label, dataType: field.dataType }];
  });
}

type EngineCatalogField = { name: string; label: string; dataType?: string; values?: Array<{ value: string; label: string }> };
/** The editor catalog for the engine's `buildCatalog` output (event fields, variables and earlier strategies). */
export function toConditionCatalog(catalog: JsonObject): ConditionCatalog {
  const fields = (Array.isArray(catalog.fields) ? catalog.fields : []) as unknown as EngineCatalogField[];
  return {
    fields: fields.map((field): ConditionField => {
      const dataType = field.dataType as ConditionField['dataType'];
      if (dataType === undefined || dataType === 'string' || dataType === 'enum' || dataType === 'array') return { name: field.name, label: field.label, dataType: dataType ?? 'string', options: field.values };
      return { name: field.name, label: field.label, dataType };
    }),
  };
}
