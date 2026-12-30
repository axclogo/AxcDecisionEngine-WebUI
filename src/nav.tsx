import { createContext, useContext } from 'react';
/**
 * Host routes the SDK pages link to. `variable()` / `strategy()` without a code mean "back to the list".
 * Without a `NavProvider`, pages open records in place and hide cross-page links.
 * 页面跳转到宿主路由；不带编码表示回到列表。未提供时页面在原地打开记录并隐藏跨页链接。
 */
export type DecisionNav = { variable(code?: string): void; strategy(code?: string): void };
const NavContext = createContext<DecisionNav | null>(null);
/** Supplies host navigation to the SDK pages. */
export const NavProvider = NavContext.Provider;
export function useDecisionNav(): DecisionNav | null { return useContext(NavContext); }
