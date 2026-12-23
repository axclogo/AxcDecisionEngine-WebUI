import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banner, Button, ConfigProvider } from '@douyinfe/semi-ui';
import zhCN from '@douyinfe/semi-ui/lib/cjs/locale/source/zh_CN';
import type { Locale } from '@douyinfe/semi-ui/lib/cjs/locale/interface';
import type { DecisionClient } from './core/client';
import type { DecisionEngine, HostCatalog, Issue, VariableDefinition } from './core/protocol';
import { prepareEngine } from './core/engine';
import { issueMessages } from './core/issues';
import { NavContext } from './nav';

import type { ResourceService } from '@axclogo/uikit/decision-plugins';
export type ResourceServices = { ai?: ResourceService; model?: ResourceService; script?: ResourceService };
export type DecisionContextValue = { client: DecisionClient; engine: DecisionEngine; host: HostCatalog; definitions: VariableDefinition[]; pluginServices?: ResourceServices; assistTransport?: import('@axclogo/uikit/condition').AssistTransport };
const DecisionContext = createContext<DecisionContextValue | null>(null);
const ServicesContext = createContext<ResourceServices | undefined>(undefined);
const MessageContext = createContext<Record<string, string>>(issueMessages);
export const NavProvider = NavContext.Provider;
export const queryKeys = { all: ['axc-decision'] as const, definitions: ['axc-decision', 'definitions'] as const };

export function DecisionProvider({ client, engine, queryClient, messages, locale, theme, assistTransport, pluginServices, children }: {
  client: DecisionClient; engine: DecisionEngine; queryClient?: QueryClient; messages?: Record<string, string>;
  locale?: Locale; theme?: 'light' | 'dark'; assistTransport?: import('@axclogo/uikit/condition').AssistTransport; pluginServices?: ResourceServices; children: ReactNode;
}) {
  const [localClient] = useState(() => queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }));
  const [state, setState] = useState<{ host?: HostCatalog; error?: string; loading: boolean; attempt: number }>({ loading: true, attempt: 0 });
  useEffect(() => {
    const controller = new AbortController();
    setState(previous => ({ ...previous, loading: true, error: undefined }));
    prepareEngine(engine, () => client.catalog.get(controller.signal)).then(host => {
      if (!controller.signal.aborted) setState({ host, loading: false, attempt: state.attempt });
    }).catch(error => {
      if (!controller.signal.aborted) setState({ loading: false, error: error instanceof Error ? error.message : String(error), attempt: state.attempt });
    });
    return () => controller.abort();
  }, [client, engine, state.attempt]);
  const mergedMessages = useMemo(() => ({ ...issueMessages, ...messages }), [messages]);
  return (
    <QueryClientProvider client={localClient}>
      <ConfigProvider locale={locale ?? zhCN}>
      <MessageContext.Provider value={mergedMessages}>
        <ServicesContext.Provider value={pluginServices}>
        <div data-theme={theme} className="axc-decision-root">
          <p role="status" aria-live="polite" className={state.loading ? 'axc-muted' : 'axc-visually-hidden'}>{state.loading ? '正在校验引擎与宿主目录…' : ''}</p>
          {state.error && <Banner type="danger" fullMode={false} bordered closeIcon={null} description={<div>{state.error} <Button size="small" onClick={() => setState(previous => ({ ...previous, attempt: previous.attempt + 1 }))}>重试</Button></div>} />}
          {state.host && !state.error && <DefinitionsLoader client={client} host={state.host} engine={engine} assistTransport={assistTransport} pluginServices={pluginServices}>{children}</DefinitionsLoader>}
        </div>
        </ServicesContext.Provider>
      </MessageContext.Provider>
      </ConfigProvider>
    </QueryClientProvider>
  );
}

function DefinitionsLoader({ client, host, engine, assistTransport, pluginServices, children }: { client: DecisionClient; host: HostCatalog; engine: DecisionEngine; assistTransport?: import('@axclogo/uikit/condition').AssistTransport; pluginServices?: ResourceServices; children: ReactNode }) {
  const definitions = useQuery({ queryKey: queryKeys.definitions, queryFn: ({ signal }) => client.variables.definitions(signal) });
  if (definitions.isError) return <Banner type="danger" fullMode={false} bordered closeIcon={null} description={<div>变量定义加载失败：{definitions.error.message} <Button size="small" onClick={() => void definitions.refetch()}>重试</Button></div>} />;
  if (!definitions.data) return <p role="status" aria-live="polite">正在加载变量定义…</p>;
  return <DecisionContext.Provider value={{ client, engine, host, definitions: definitions.data, assistTransport, pluginServices }}>{children}</DecisionContext.Provider>;
}

export function useDecision(): DecisionContextValue {
  const value = useContext(DecisionContext);
  if (!value) throw new Error('useDecision 必须在 DecisionProvider 内使用 / useDecision must be used inside DecisionProvider');
  return value;
}
export function useIssueMessages() { return useContext(MessageContext); }
export function useInvalidateDefinitions() {
  const queryClient = useQueryClient();
  return async () => { await queryClient.invalidateQueries({ queryKey: queryKeys.definitions }); };
}
export function usePluginServices() { return useContext(ServicesContext); }
export type { Issue };
