/**
 * The variable editor's state: the shared fields, one spec per kind (so switching kinds and back keeps the user's
 * work) and the selected kind. All changes go through `reduceDraft`.
 * 变量编辑器状态：公共字段、每种类各一份配置（切换种类再切回不丢失）以及当前种类；所有修改都经过 `reduceDraft`。
 */
import type { VariableDefinition, VariableKind } from '../core/protocol';
import { createVariableDrafts, withKind, type VariableSpecs } from '../core/variable';
import type { EngineSession } from '../core/session';

type Base = Pick<VariableDefinition, 'version' | 'code' | 'name' | 'description'>;
export type VariableDraft = { base: Base; specs: VariableSpecs; kind: VariableKind };
export type DraftEdit =
  | { type: 'base'; patch: Partial<Pick<Base, 'code' | 'name' | 'description'>> }
  | { type: 'spec'; spec: VariableDefinition['spec'] }
  | { type: 'kind'; kind: VariableKind }
  | { type: 'replace'; value: VariableDefinition };

function withSpec(specs: VariableSpecs, value: VariableDefinition): VariableSpecs {
  return { ...specs, [value.kind]: value.spec };
}
const baseOf = ({ version, code, name, description }: VariableDefinition): Base => ({ version, code, name, description });

export function initialDraft(value: VariableDefinition, session: EngineSession): VariableDraft {
  return { base: baseOf(value), specs: withSpec(createVariableDrafts(session.host, def => session.defaultMaxLag(def)), value), kind: value.kind };
}
export function draftDefinition(draft: VariableDraft): VariableDefinition {
  return withKind(draft.base, draft.kind, draft.specs[draft.kind]);
}
export function reduceDraft(draft: VariableDraft, edit: DraftEdit): VariableDraft {
  switch (edit.type) {
    case 'base': return { ...draft, base: { ...draft.base, ...edit.patch } };
    case 'spec': return { ...draft, specs: { ...draft.specs, [draft.kind]: edit.spec } };
    case 'kind': return { ...draft, kind: edit.kind };
    case 'replace': return { base: baseOf(edit.value), specs: withSpec(draft.specs, edit.value), kind: edit.value.kind };
  }
}
