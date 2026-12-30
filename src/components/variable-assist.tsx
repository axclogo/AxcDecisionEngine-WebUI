import { useEffect, useMemo, useState } from 'react';
import { Button, Select, Tag, TextArea, Typography } from '@douyinfe/semi-ui';
import type { AssistRequest, AssistTransport } from '@axclogo/uikit/condition';
import type { VariableDefinition } from '../core/protocol';
import { buildVariableAssistRequest, parseVariableAssistResponse } from '../core/assist';
import { formatIssue } from '../core/issues';
import type { DraftContext, EngineSession } from '../core/session';
import { KIND_LABELS, isVariableKind } from '../core/variable';
import { useIssueMessages } from '../provider';
import { useRun } from './requests';
import { FieldRow, IssueList, Notice, ReadonlyJson } from './common';

type VariableAssistProps = {
  transport: AssistTransport; current: VariableDefinition; session: EngineSession; draft: DraftContext;
  locked?: Pick<VariableDefinition, 'code' | 'kind'>; disabled?: boolean; onApply: (value: VariableDefinition) => void;
};

/**
 * Inline AI request and candidate panel. Each click sends one request (it is never repeated by a cache refresh).
 * A request belongs to the definition it was built from: once the user edits the definition, the request is
 * abandoned (its HTTP call cancelled) and its answer is never shown.
 * 内联 AI 请求与候选面板：每次点击只发一次请求；请求属于构建时的定义，用户一改定义即放弃并取消 HTTP。
 */
export function VariableAssist({ transport, current, session, draft, locked, disabled = false, onApply }: VariableAssistProps) {
  const messages = useIssueMessages();
  const [model, setModel] = useState(transport.models[0]?.id ?? '');
  const [requirement, setRequirement] = useState('');
  const [sent, setSent] = useState<{ request: AssistRequest; basis: string } | null>(null);
  const [notice, setNotice] = useState('');
  const generation = useRun((request: AssistRequest, signal: AbortSignal) => transport.generate(request, signal));
  const { abandon } = generation;
  const currentText = JSON.stringify(current);
  useEffect(() => {
    if (!sent || sent.basis === currentText) return;
    abandon(); setSent(null); setNotice('编辑内容已变化，已放弃 AI 结果');
  }, [currentText, sent, abandon]);
  const candidate = useMemo(() => sent && generation.isSuccess ? parseVariableAssistResponse(generation.data, session, draft, locked) : null, [sent, generation.isSuccess, generation.data, session, draft, locked]);
  const generate = () => {
    if (generation.running() || !requirement.trim() || !transport.models.some(item => item.id === model)) return;
    const built = buildVariableAssistRequest({ model, requirement, current, session, draft });
    if (!built.ok) { setNotice(`AI 生成失败：${formatIssue(built.issue, messages)}`); return; }
    setNotice(''); setSent({ request: built.value, basis: currentText });
    generation.mutate(built.value);
  };
  const close = () => { abandon(); setSent(null); };
  const busy = generation.isPending;
  const failure = sent && generation.isError ? `AI 生成失败：${generation.error instanceof Error ? generation.error.message : String(generation.error)}` : '';
  const shown = candidate?.answer;
  const message = failure || notice;

  return <section aria-label="AI 辅助" className="axc-variable-assist">
    <Typography.Title heading={4}>AI 辅助</Typography.Title>
    <div className="axc-inline">
      <FieldRow label="一句话需求" required><TextArea aria-label="一句话需求" value={requirement} disabled={busy || disabled} rows={2} placeholder="描述想计算的变量" onChange={setRequirement} /></FieldRow>
      <FieldRow label="模型" required><Select size="small" aria-label="AI 模型" value={model} disabled={busy || disabled} optionList={transport.models.map(item => ({ value: item.id, label: item.label }))} onChange={value => setModel(String(value))} /></FieldRow>
      <Button size="small" disabled={busy || disabled || !requirement.trim() || !transport.models.length} onClick={generate}>生成</Button>
      {busy && <Button size="small" onClick={() => { close(); setNotice('已取消'); }}>取消等待</Button>}
    </div>
    <p role="status" aria-live="polite">{busy ? '生成中…' : ''}</p>
    {message && <Notice type={message.startsWith('AI 生成失败') ? 'danger' : 'info'}>{message}</Notice>}
    {sent && <details><summary>本次发出的请求</summary><ReadonlyJson value={sent.request} label="AI 请求 JSON" /></details>}
    {candidate && <section aria-label="AI 候选预览">
      <Typography.Title heading={5}>候选定义</Typography.Title>
      {shown && <>
        <p>种类：{isVariableKind(shown.kind) ? `${KIND_LABELS[shown.kind].label}（优先级 ${KIND_LABELS[shown.kind].priority}）` : shown.kind}</p>
        <p>{shown.explanation}</p>
        {shown.fallbackReason && <Notice type="warning">降级原因：{shown.fallbackReason}</Notice>}
        <ReadonlyJson value={shown.value} label="AI 候选定义 JSON" />
      </>}
      <IssueList issues={candidate.issues} title="候选问题" />
      <div className="axc-inline">
        <Button size="small" type="primary" disabled={disabled || candidate.issues.length > 0 || !shown} onClick={() => { if (shown && !candidate.issues.length) { close(); onApply(shown.value); } }}>应用</Button>
        <Button size="small" onClick={close}>放弃</Button>
        {candidate.issues.length > 0 && <Tag type="light">还有 {candidate.issues.length} 个问题</Tag>}
      </div>
    </section>}
  </section>;
}
