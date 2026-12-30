import { useMemo, useState } from 'react';
import { Button, Descriptions, Input, Typography } from '@douyinfe/semi-ui';
import { seriesPointCount, trendUsesSeries } from '../core/engine-rules';
import { formatIssue } from '../core/issues';
import type { TrendResult, TrendSpec } from '../core/protocol';
import type { EngineSession } from '../core/session';
import { useIssueMessages } from '../provider';
import { FieldRow, Notice, ReadonlyJson } from './common';

const parseNumbers = (text: string) => text.split(/[,，\s]+/).filter(Boolean).map(Number);
const ramp = (length: number, at: (index: number) => number) => Array.from({ length }, (_, index) => at(index)).join(', ');

/**
 * Runs the engine's trend function on numbers the user types, for the spec being edited. The result belongs to the
 * spec it was computed for and disappears when the spec changes.
 * 用用户输入的数字对当前定义运行引擎的趋势函数；定义一变，结果即失效。
 */
export function TrendTrial({ spec, session, disabled }: { spec: TrendSpec; session: EngineSession; disabled?: boolean }) {
  const messages = useIssueMessages();
  const [series, setSeries] = useState('10, 20, 30, 40, 60, 80, 100, 120');
  const [periods, setPeriods] = useState({ current: '130', previous: '100' });
  const [run, setRun] = useState<{ spec: TrendSpec; result: TrendResult } | null>(null);
  const [error, setError] = useState('');
  const sequence = trendUsesSeries(spec.algorithm);
  const points = seriesPointCount(spec);
  const sampleLength = Math.max(2, Math.min(session.constants.seriesPoints.max, Number.isFinite(points) ? points : 2));
  const result = run?.spec === spec ? run.result : null;
  const reset = () => { setRun(null); setError(''); };
  const trial = () => {
    if (sequence) {
      const values = parseNumbers(series).slice(0, Number.isFinite(points) ? Math.max(0, points) : undefined);
      if (!values.length || values.some(value => !Number.isFinite(value))) { setRun(null); setError('请输入至少一个有效数字，多个数字用逗号分隔。'); return; }
      finish(session.trendFromSeries(spec, values));
    } else {
      const current = Number(periods.current); const previous = Number(periods.previous);
      if (!periods.current.trim() || !periods.previous.trim() || !Number.isFinite(current) || !Number.isFinite(previous)) { setRun(null); setError('本期和对比期都必须填写有效数字。'); return; }
      finish(session.trendFromPeriods(spec, current, previous));
    }
  };
  const finish = (outcome: ReturnType<EngineSession['trendFromSeries']>) => {
    if (outcome.ok) { setRun({ spec, result: outcome.value }); setError(''); } else { setRun(null); setError(formatIssue(outcome.issue, messages)); }
  };
  const chart = useMemo(() => {
    const values = parseNumbers(series).filter(Number.isFinite).slice(0, Number.isFinite(points) ? Math.max(0, points) : 0);
    if (values.length < 2) return null;
    const min = Math.min(...values); const max = Math.max(...values); const span = max - min || 1;
    return { min, max, points: values.map((value, index) => ({ x: 20 + index * 560 / (values.length - 1), y: 100 - (value - min) * 80 / span, value })) };
  }, [series, points]);
  return <section aria-label="趋势试算">
    <Typography.Title heading={5}>试算</Typography.Title>
    {sequence ? <>
      <FieldRow label="数字序列" invalid={Boolean(error)} hint={`按当前 N 取点（当前 ${Number.isFinite(points) ? points : '—'} 个）。`}><Input size="small" aria-label="数字序列" value={series} disabled={disabled} onChange={value => { setSeries(value); reset(); }} /></FieldRow>
      <div className="axc-inline">
        <Button size="small" disabled={disabled} onClick={() => { setSeries(ramp(sampleLength, index => index + 1)); reset(); }}>上升样例</Button>
        <Button size="small" disabled={disabled} onClick={() => { setSeries(ramp(sampleLength, index => 100 - index)); reset(); }}>下降样例</Button>
        <Button size="small" disabled={disabled} onClick={() => { setSeries('1'); reset(); }}>少样本</Button>
      </div>
      {chart && <figure className="axc-trend-chart">
        <figcaption className="axc-trend-chart-caption"><span>序列走势（{chart.points.length} 个点）</span><span>最小 {chart.min} · 最大 {chart.max}</span></figcaption>
        <svg viewBox="0 0 600 120" role="img" aria-label="试算折线图">
          {[20, 60, 100].map(y => <line key={y} x1="20" x2="580" y1={y} y2={y} className="axc-trend-chart-grid" />)}
          <polyline points={chart.points.map(point => `${point.x},${point.y}`).join(' ')} fill="none" stroke="var(--semi-color-primary)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          {chart.points.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r="3" fill="var(--semi-color-primary)"><title>{`第 ${index + 1} 个点：${point.value}`}</title></circle>)}
        </svg>
      </figure>}
    </> : <div className="axc-inline">
      <FieldRow label="本期" invalid={Boolean(error)}><Input size="small" aria-label="本期" value={periods.current} disabled={disabled} onChange={current => { setPeriods({ ...periods, current }); reset(); }} /></FieldRow>
      <FieldRow label="对比期" invalid={Boolean(error)}><Input size="small" aria-label="对比期" value={periods.previous} disabled={disabled} onChange={previous => { setPeriods({ ...periods, previous }); reset(); }} /></FieldRow>
    </div>}
    <Button size="small" disabled={disabled} onClick={trial}>运行试算</Button>
    {error && <Notice type="danger">试算失败：{error}</Notice>}
    <div role="status" aria-live="polite">{result && <><Descriptions column={2} data={[{ key: '值', value: String(result.value) }, { key: '趋势类别', value: `category: ${result.category}` }]} /><ReadonlyJson value={result.detail} label="趋势试算明细" /></>}</div>
  </section>;
}
