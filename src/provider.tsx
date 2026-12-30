import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banner, Button } from '@douyinfe/semi-ui';
import type { AssistTransport } from '@axclogo/uikit/condition';
import type { PluginEvaluator, ResourceService } from '@axclogo/uikit/decision-plugins';
import { requireClient, type ClientSurface, type DecisionClientParts, type SurfaceClient } from './core/client';
import type { DecisionEngine } from './core/protocol';
import { checkHostCatalog } from './core/engine';
import { createEngineSession, type EngineSession } from './core/session';
import { issueMessages } from './core/issues';
import { queryKeys } from './query-keys';
export { NavProvider } from './nav';
export { mutationKeys, queryKeys } from './query-keys';

/** Host services the built-in plugins call: AI, model loading and stored scripts. */
export type ResourceServices = { ai?: ResourceService; model?: ResourceService; script?: ResourceService };

/** Everything the SDK pages read from the Provider. `session` is the pages' only access to the engine. */
export type DecisionContextValue = {
  client: DecisionClientParts; session: EngineSession;
  pluginServices?: ResourceServices; assistTransport?: AssistTransport; pluginEvaluator?: PluginEvaluator;
};

/**
 * Props of `DecisionProvider`. The host owns engine and plugin-evaluator initialization, networking, routing
 * (`NavProvider`), Semi locale/theme (`LocaleProvider`/`ConfigProvider`, `body[theme-mode]`) and persistence.
 * 宿主负责引擎与插件求值器的初始化、网络、路由、Semi 语言与主题以及持久化。
 */
export type DecisionProviderProps = {
  /**
   * Host API client, usually `createHttpClient(...)`; create it once, not on every render. A custom client needs only
   * `catalog.get`, `variables.definitions` and the methods of the pages it renders (see `clientRequirements`).
   */
  client: DecisionClientParts;
  /** Initialized engine, usually `adaptDecisionEngine(initializedModule)`. */
  engine: DecisionEngine;
  /** Share the host's React Query cache; a private client is created when omitted. */
  queryClient?: QueryClient;
  /** Override issue messages by issue code. */
  messages?: Record<string, string>;
  /** AI assistance for the variable editor; the feature is hidden when omitted. */
  assistTransport?: AssistTransport;
  /** Services for the AI, model and script plugins; plugins without a service are unavailable. */
  pluginServices?: ResourceServices;
  /**
   * Plugin evaluator over an initialized `@axclogo/eval` module, e.g. `createPluginEvaluator(evalModule)` from
   * `@axclogo/uikit/decision-plugins`. Without it, strategies can only use conditions, not plugins.
   */
  pluginEvaluator?: PluginEvaluator;
  children: ReactNode;
};

const DecisionContext = createContext<DecisionContextValue | null>(null);
const MessageContext = createContext<Record<string, string>>(issueMessages);

/**
 * Loads the host catalog and variable definitions, checks the catalog against the engine and provides one engine
 * session to the SDK pages. Failures render inline with a retry button; a failed refresh keeps the last good data.
 * 加载宿主目录与变量定义、用引擎校验目录，并向页面提供引擎会话；失败时内联显示并可重试，刷新失败保留上次数据。
 */
export function DecisionProvider({ queryClient, messages, children, ...rest }: DecisionProviderProps) {
  const [localClient] = useState(() => queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }));
  const mergedMessages = useMemo(() => ({ ...issueMessages, ...messages }), [messages]);
  return <QueryClientProvider client={localClient}>
    <MessageContext.Provider value={mergedMessages}>
      <div className="axc-decision-root"><SessionLoader {...rest}>{children}</SessionLoader></div>
    </MessageContext.Provider>
  </QueryClientProvider>;
}

function LoadFailure({ kept, what, error, retry }: { kept: boolean; what: string; error: Error; retry: () => void }) {
  return <Banner type="danger" fullMode={false} bordered closeIcon={null} description={<div>{kept ? `${what}刷新失败，已保留上次结果：` : `${what}加载失败：`}{error.message} <Button size="small" onClick={retry}>重试</Button></div>} />;
}

function SessionLoader({ client, engine, assistTransport, pluginServices, pluginEvaluator, children }: Omit<DecisionProviderProps, 'queryClient' | 'messages'>) {
  const catalog = useQuery({ queryKey: queryKeys.catalog, queryFn: ({ signal }) => client.catalog.get(signal) });
  const definitions = useQuery({ queryKey: queryKeys.definitions, queryFn: ({ signal }) => client.variables.definitions(signal) });
  const host = useMemo(() => {
    if (!catalog.data) return null;
    try { return { value: checkHostCatalog(engine, catalog.data) }; } catch (error) { return { error: error instanceof Error ? error : new Error(String(error)) }; }
  }, [engine, catalog.data]);
  const session = useMemo(() => host?.value && definitions.data ? createEngineSession(engine, host.value, definitions.data) : null, [engine, host, definitions.data]);
  const value = useMemo(() => session ? { client, session, assistTransport, pluginServices, pluginEvaluator } : null, [client, session, assistTransport, pluginServices, pluginEvaluator]);
  const failed = catalog.isError || definitions.isError || Boolean(host?.error);
  return <>
    {catalog.isError && <LoadFailure kept={catalog.data !== undefined} what="宿主目录" error={catalog.error} retry={() => void catalog.refetch()} />}
    {host?.error && <LoadFailure kept={false} what="宿主目录" error={host.error} retry={() => void catalog.refetch()} />}
    {definitions.isError && <LoadFailure kept={definitions.data !== undefined} what="变量定义" error={definitions.error} retry={() => void definitions.refetch()} />}
    {value ? <DecisionContext.Provider value={value}>{children}</DecisionContext.Provider>
      : !failed && <p role="status" aria-live="polite" className="axc-muted">正在加载宿主目录与变量定义…</p>}
  </>;
}

/** The Provider's client, engine session and host services; throws outside `DecisionProvider`. */
export function useDecision(): DecisionContextValue {
  const value = useContext(DecisionContext);
  if (!value) throw new Error('useDecision 必须在 DecisionProvider 内使用 / useDecision must be used inside DecisionProvider');
  return value;
}
/** The Provider's client narrowed to what `surface` calls; throws naming every method the host client lacks. */
export function useDecisionClient<S extends ClientSurface>(surface: S): SurfaceClient<S> {
  const { client } = useDecision();
  return useMemo(() => requireClient(client, surface), [client, surface]);
}
/** Issue messages merged with the Provider's `messages` overrides. */
export function useIssueMessages() { return useContext(MessageContext); }
/**
 * Reloads and revalidates the host catalog and every SDK query, e.g. after the host edited fields or events.
 * 重新加载并校验宿主目录与全部 SDK 查询，例如宿主修改了字段或事件之后。
 */
export function useRefreshCatalog(): () => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(() => queryClient.invalidateQueries({ queryKey: queryKeys.all }), [queryClient]);
}
