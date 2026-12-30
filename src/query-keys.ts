/**
 * React Query keys owned by the SDK, for hosts that share their cache. Everything starts with `all`, so
 * invalidating `all` refreshes every SDK query. / SDK 使用的查询键，均以 `all` 开头。
 */
export const queryKeys = {
  all: ['axc-decision'] as const,
  catalog: ['axc-decision', 'catalog'] as const,
  definitions: ['axc-decision', 'definitions'] as const,
  variables: ['axc-decision', 'variables'] as const,
  variableList: (query: object) => ['axc-decision', 'variables', 'list', query] as const,
  variable: (code: string) => ['axc-decision', 'variables', 'record', code] as const,
  /** The copy an editor starts from: fetched fresh on open and dropped on close (`gcTime: 0`). */
  variableEdit: (code: string) => ['axc-decision', 'variables', 'record', code, 'edit'] as const,
  variableLog: (code: string) => ['axc-decision', 'variables', 'log', code] as const,
  variableTests: (draft: string, run: number) => ['axc-decision', 'variables', 'tests', draft, run] as const,
  strategies: ['axc-decision', 'strategies'] as const,
  strategyList: (query: object) => ['axc-decision', 'strategies', 'list', query] as const,
  strategy: (code: string) => ['axc-decision', 'strategies', 'record', code] as const,
  strategyEdit: (code: string) => ['axc-decision', 'strategies', 'record', code, 'edit'] as const,
  strategyLog: (code: string) => ['axc-decision', 'strategies', 'log', code] as const,
  eventStrategies: (event: string) => ['axc-decision', 'strategies', 'definitions', event] as const,
  traceEvents: (query: object) => ['axc-decision', 'trace', 'events', query] as const,
  traceDetail: (eventId: string) => ['axc-decision', 'trace', 'detail', eventId] as const,
};

/** Keys of the saves the SDK runs, for `useIsMutating` (a page keeps its dialog open while one is in flight). */
export const mutationKeys = {
  saveVariable: ['axc-decision', 'save', 'variable'] as const,
  saveStrategy: ['axc-decision', 'save', 'strategy'] as const,
};
