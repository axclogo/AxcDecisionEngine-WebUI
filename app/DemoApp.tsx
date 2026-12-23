import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Banner, Radio, RadioGroup, Tag, Typography } from '@douyinfe/semi-ui';
import { IconBranch, IconComponent, IconDesktop, IconHistory, IconLayers, IconList, IconMoon, IconPlay, IconRefresh, IconSearch, IconSun } from '@douyinfe/semi-icons';
import { DecisionProvider, NavProvider, useDecision } from '../src/provider';
import type { DecisionClient } from '../src/core/client';
import type { DecisionEngine } from '../src/core/protocol';
import type { DecisionNav } from '../src/nav';
import { VariablesPage } from '../src/variables';
import { StrategiesPage } from '../src/strategies';
import { SimulationPage } from '../src/simulation';
import { TraceEventsPage } from '../src/trace';
import { createFixtureClient } from '../tests/fixture-client';
import { demoHost } from '../tests/host-seed';
import { mockEngine } from '../tests/mock-engine';
import { createFixtureDemoApi } from '../tests/fixture-demo-api';
import { createHttpDemoApi, type DemoApi } from './demo-api';
import { EventsPage, FieldsPage, RealtimePage, StrategyHitsPage } from './demo-pages';
import { setThemePreference, useResolvedTheme, useThemePreference, type ThemePreference } from './theme';

type Page = 'fields' | 'events' | 'variables' | 'strategies' | 'hits' | 'realtime' | 'simulation' | 'trace';
const pages: Page[] = ['fields', 'events', 'variables', 'strategies', 'hits', 'realtime', 'simulation', 'trace'];
const pageMeta: Record<Page, { label: string; title: string; description: string; icon: ReactNode }> = {
  fields: { label: '字段管理', title: '字段管理', description: '维护事件字段与类型，字段目录由 SQLite 持久化并供变量、策略和实时接入共同使用。', icon: <IconComponent /> },
  events: { label: '事件管理', title: '事件管理', description: '维护事件编码与字段集合，删除或修改前会检查变量和策略引用。', icon: <IconList /> },
  variables: { label: '变量管理', title: '变量管理', description: '配置累计、趋势、静态、表达式和脚本变量，检查依赖、协议与测试。', icon: <IconLayers /> },
  strategies: { label: '策略管理', title: '策略管理', description: '按事件与优先级组织条件、插件和分支，控制策略状态与执行顺序。', icon: <IconBranch /> },
  hits: { label: '命中日志', title: '策略命中日志', description: '按策略查询真实事件执行记录，直接进入完整决策回溯。', icon: <IconSearch /> },
  realtime: { label: '实时接入', title: '实时接入', description: '发送一条事件，演示轻量计算模拟、策略执行与事件落库的完整链路。', icon: <IconRefresh /> },
  simulation: { title: '事件模拟', label: '模拟', description: '准备事件与变量快照，通过宿主执行策略并查看完整决策轨迹。', icon: <IconPlay /> },
  trace: { label: '回溯', title: '事件回溯', description: '查询历史事件，检查策略结论、条件执行、变量取值与插件调用。', icon: <IconHistory /> },
};
const themeChoices: Array<{ value: ThemePreference; label: string; icon: ReactNode }> = [
  { value: 'light', label: '浅色', icon: <IconSun aria-hidden /> },
  { value: 'system', label: '跟随系统', icon: <IconDesktop aria-hidden /> },
  { value: 'dark', label: '深色', icon: <IconMoon aria-hidden /> },
];
const liveDemoApi = createHttpDemoApi();
const fixtureHost = demoHost();
const fixtureClient = createFixtureClient({ host: fixtureHost });
const fixtureDemoApi = createFixtureDemoApi(fixtureHost, fixtureClient);

function pageFromHash(): Page {
  const hash = window.location.hash.slice(1);
  return pages.find(page => page === hash) ?? 'variables';
}

export function DemoWorkbench({ client, engine }: { client: DecisionClient; engine: DecisionEngine }) {
  const theme = useResolvedTheme();
  const [catalogRevision, setCatalogRevision] = useState(0);
  return <DecisionProvider key={catalogRevision} client={client} engine={engine} theme={theme}><DemoApp mode="live" api={liveDemoApi} onCatalogChanged={() => setCatalogRevision(value => value + 1)} /></DecisionProvider>;
}

export function FixtureDemoRoot() {
  const theme = useResolvedTheme();
  const [catalogRevision, setCatalogRevision] = useState(0);
  return <DecisionProvider key={catalogRevision} client={fixtureClient} engine={mockEngine} theme={theme}><DemoApp mode="fixture" api={fixtureDemoApi} onCatalogChanged={() => setCatalogRevision(value => value + 1)} /></DecisionProvider>;
}

function ThemeSwitch() {
  const current = useThemePreference();
  return <RadioGroup type="button" aria-label="颜色主题" value={current} onChange={event => setThemePreference(event.target.value as ThemePreference)}>
    {themeChoices.map(({ value, label, icon }) => <Radio key={value} value={value}>{icon}<span className="theme-label">{label}</span></Radio>)}
  </RadioGroup>;
}

function DemoApp({ mode, api, onCatalogChanged }: { mode: 'live' | 'fixture'; api: DemoApi; onCatalogChanged: () => void }) {
  const { host } = useDecision();
  const [page, setPage] = useState<Page>(pageFromHash);
  const [variableCode, setVariableCode] = useState<string>();
  const [strategyCode, setStrategyCode] = useState<string>();
  const [eventCode, setEventCode] = useState<string>();
  const [eventId, setEventId] = useState<string>();
  const go = (next: Page) => {
    setPage(next);
    if (window.location.hash !== `#${next}`) window.location.hash = next;
  };
  useEffect(() => {
    const navigate = () => setPage(pageFromHash());
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  const navigation: DecisionNav = useMemo(() => ({
    variable: code => { setVariableCode(code); go('variables'); },
    strategy: code => { setStrategyCode(code); go('strategies'); },
    simulation: code => { setEventCode(code); go('simulation'); },
    trace: id => { setEventId(id); go('trace'); },
  }), []);
  const meta = pageMeta[page];
  useEffect(() => { document.title = `${meta.label} · Decision Workbench`; }, [meta.label]);
  return <NavProvider value={navigation}>
    <div className="gallery">
      <aside className="gallery-sidebar">
        <div className="gallery-brand">
          <svg width="31" height="31" viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect width="32" height="32" rx="9" fill="url(#brand)" /><defs><linearGradient id="brand" x1="0" y1="0" x2="32" y2="32"><stop stopColor="#818cf8" /><stop offset="1" stopColor="#6366f1" /></linearGradient></defs><path d="m6 23 8-15h4l8 15h-5l-5-10-5 10z" fill="#fff" /></svg>
          AxcDecisionEngine
        </div>
        <nav aria-label="主导航">{pages.map(key => <a key={key} href={`#${key}`} aria-current={page === key ? 'page' : undefined}><span className="gallery-nav-icon" aria-hidden="true">{pageMeta[key].icon}</span>{pageMeta[key].label}</a>)}</nav>
        <div className="gallery-meta">Protocol v{host.protocolVersion}<br />{host.timezone}</div>
      </aside>
      <main className="gallery-main">
        <header className="gallery-intro">
          <div className="gallery-intro-top"><Tag color="indigo">@axclogo/decision-workbench/{page}</Tag><ThemeSwitch /></div>
          <Typography.Title heading={2}>{meta.title}</Typography.Title>
          <Typography.Paragraph type="tertiary">{meta.description}</Typography.Paragraph>
          <div className="gallery-intro-notice"><Banner type="warning" fullMode={false} bordered closeIcon={null} description={<><strong>仅用于 Demo：</strong>{mode === 'live' ? '已连接本地 FastAPI 参考宿主与真实决策引擎 WASM，数据保存在 SQLite；脚本测试和模拟试跑由宿主执行。' : '使用内存数据与显式 mock 引擎，仅用于组件测试；刷新页面后重置。'}</>} /></div>
        </header>
        <div className="gallery-preview" key={page}>
          {page === 'fields' && <FieldsPage api={api} onCatalogChanged={onCatalogChanged} />}
          {page === 'events' && <EventsPage api={api} onCatalogChanged={onCatalogChanged} />}
          {page === 'variables' && <VariablesPage code={variableCode} presentation="overlay" />}
          {page === 'strategies' && <StrategiesPage code={strategyCode} presentation="overlay" />}
          {page === 'hits' && <StrategyHitsPage api={api} />}
          {page === 'realtime' && <RealtimePage api={api} />}
          {page === 'simulation' && <SimulationPage eventCode={eventCode} />}
          {page === 'trace' && <TraceEventsPage initialEventId={eventId} presentation="overlay" />}
        </div>
        <footer className="demo-footer">Providers: {Object.keys(host.providers).join(', ')} · 决策等级：{host.decisionLevels.map(level => level.id).join(' / ')}</footer>
      </main>
    </div>
  </NavProvider>;
}
