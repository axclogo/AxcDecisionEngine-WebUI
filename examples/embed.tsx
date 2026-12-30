import { LocaleProvider } from '@douyinfe/semi-ui';
import zhCN from '@douyinfe/semi-ui/lib/es/locale/source/zh_CN';
import initEngine, * as engineModule from '@axclogo/decision-engine/web';
import { createHttpClient } from '@axclogo/decision-workbench/client';
import { adaptDecisionEngine } from '@axclogo/decision-workbench/core';
import { DecisionProvider } from '@axclogo/decision-workbench/provider';
import { VariablesPage } from '@axclogo/decision-workbench/variables';
import '@douyinfe/semi-ui/dist/css/semi.min.css';
import '@axclogo/decision-workbench/styles.css';

// The host owns engine initialization, its API, authentication, locale, theme and routing.
// Create the client and engine once, outside render. Gateways wrapping payloads pass `decode` (docs §9).
// 宿主负责引擎初始化、API、鉴权、语言、主题与路由；client 与引擎在渲染之外创建一次。
await initEngine();
const engine = adaptDecisionEngine(engineModule);
const client = createHttpClient({ base: '/api/decision/studio', credentials: 'include' });

export function EmbedVariables() {
  return <LocaleProvider locale={zhCN}>
    <DecisionProvider client={client} engine={engine}>
      <VariablesPage />
    </DecisionProvider>
  </LocaleProvider>;
}
