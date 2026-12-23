import { useEffect, useRef, useState } from 'react';
import { Button, Select, Tag, TextArea, Typography } from '@douyinfe/semi-ui';
import type { AssistRequest, AssistTransport } from '@axclogo/uikit/condition';
import type { DecisionEngine, VariableDefinition } from '../core/protocol';
import { buildVariableAssistRequest, parseVariableAssistResponse, type VariableAssistResponse } from '../core/assist';
import { KIND_LABELS } from '../core/variable';
import { FieldRow, IssueList, Notice, ReadonlyJson } from './common';

type VariableAssistProps = {
  transport: AssistTransport; current: VariableDefinition; host: Parameters<typeof buildVariableAssistRequest>[0]['host'];
  definitions: VariableDefinition[]; engine: DecisionEngine; locked?: Pick<VariableDefinition, 'code' | 'kind'>;
  onApply: (value: VariableDefinition) => void;
};

type Candidate = { response: VariableAssistResponse; issues: ReturnType<typeof parseVariableAssistResponse>['issues'] };

/** 内联请求与候选面板；以序号而非完成时序识别并废弃过期请求。 / Inline request/candidate panel; sequence numbers, not completion timing, identify stale work. */
export function VariableAssist({ transport, current, host, definitions, engine, locked, onApply }: VariableAssistProps) {
  const [model, setModel] = useState(transport.models[0]?.id ?? '');
  const [requirement, setRequirement] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [request, setRequest] = useState<AssistRequest | null>(null);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const sequence = useRef(0);
  const active = useRef<AbortController | null>(null);
  const currentText = JSON.stringify(current);
  const currentTextRef = useRef(currentText);
  const previousTextRef = useRef(currentText);
  useEffect(() => { currentTextRef.current = currentText; }, [currentText]);

  const abandon = (message: string) => {
    sequence.current += 1;
    active.current?.abort();
    active.current = null;
    setBusy(false);
    setNotice(message);
  };
  useEffect(() => () => { sequence.current += 1; active.current?.abort(); }, []);
  useEffect(() => {
    // 仅外部编辑使结果失效，面板自身状态变化不触发取消。 / Only external edits invalidate work; panel state changes do not.
    if (previousTextRef.current === currentText) return;
    previousTextRef.current = currentText;
    if (active.current || candidate) {
      sequence.current += 1;
      active.current?.abort();
      active.current = null;
      setBusy(false);
      setCandidate(null);
      setNotice('编辑内容已变化，已放弃等待中的 AI 结果');
    }
  }, [currentText, candidate]);

  const generate = async () => {
    if (!requirement.trim() || !transport.models.some(item => item.id === model)) return;
    const replaced = Boolean(active.current);
    sequence.current += 1;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const id = sequence.current;
    const built = buildVariableAssistRequest({ model, requirement, current, host, definitions, engine });
    setRequest(built); setBusy(true); setCandidate(null); setNotice(replaced ? '已被新请求替换' : '');
    try {
      const raw = await transport.generate(built, controller.signal);
      if (controller.signal.aborted || id !== sequence.current) return;
      if (currentTextRef.current !== currentText) { setNotice('编辑内容已变化，已放弃等待中的 AI 结果'); return; }
      const parsed = parseVariableAssistResponse(raw, host, definitions, engine, locked);
      const object = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {};
      setCandidate({
        issues: parsed.issues,
        response: {
          explanation: typeof object.explanation === 'string' ? object.explanation : '',
          kind: parsed.value?.kind ?? (typeof object.kind === 'string' ? object.kind as VariableDefinition['kind'] : current.kind),
          ...(typeof object.fallbackReason === 'string' ? { fallbackReason: object.fallbackReason } : {}),
          value: parsed.value ?? current,
        },
      });
    } catch (error) {
      if (!controller.signal.aborted && id === sequence.current) setNotice(currentTextRef.current === currentText ? `AI 生成失败：${error instanceof Error ? error.message : String(error)}` : '编辑内容已变化，已放弃等待中的 AI 结果');
    } finally {
      if (id === sequence.current) { active.current = null; setBusy(false); }
    }
  };

  return <section aria-label="AI 辅助" className="axc-variable-assist">
    <Typography.Title heading={4}>AI 辅助</Typography.Title>
    <div className="axc-inline"><FieldRow label="一句话需求" required><TextArea aria-label="一句话需求" value={requirement} disabled={busy} rows={2} placeholder="描述想计算的变量" onChange={setRequirement} /></FieldRow><FieldRow label="模型" required><Select aria-label="AI 模型" value={model} disabled={busy} optionList={transport.models.map(item => ({ value: item.id, label: item.label }))} onChange={value => setModel(String(value))} /></FieldRow><Button disabled={!requirement.trim() || !transport.models.length} onClick={() => void generate()}>生成</Button>{busy && <Button onClick={() => abandon('已取消')}>取消等待</Button>}</div>
    <p role="status" aria-live="polite">{busy ? '生成中…' : ''}</p>
    {notice && <Notice type={notice.startsWith('AI 生成失败') ? 'danger' : 'info'}>{notice}</Notice>}
    {request && <details><summary>本次发出的请求</summary><ReadonlyJson value={request} label="AI 请求 JSON" /></details>}
    {candidate && <section aria-label="AI 候选预览">
      <Typography.Title heading={5}>候选定义</Typography.Title>
      <p>种类：{KIND_LABELS[candidate.response.kind]?.label ?? candidate.response.kind}（优先级 {KIND_LABELS[candidate.response.kind]?.priority ?? '—'}）</p>
      <p>{candidate.response.explanation}</p>
      {candidate.response.fallbackReason && <Notice type="warning">降级原因：{candidate.response.fallbackReason}</Notice>}
      <ReadonlyJson value={candidate.response.value} label="AI 候选定义 JSON" />
      <IssueList issues={candidate.issues} title="候选问题" />
      <div className="axc-inline"><Button type="primary" disabled={candidate.issues.length > 0} onClick={() => { if (!candidate.issues.length) { onApply(candidate.response.value); setCandidate(null); setNotice(''); } }}>应用</Button><Button onClick={() => setCandidate(null)}>放弃</Button>{candidate.issues.length > 0 && <Tag type="light">还有 {candidate.issues.length} 个问题</Tag>}</div>
    </section>}
  </section>;
}
