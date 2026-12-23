import { createContext, useContext } from 'react';

export type DecisionNav = { variable(code?: string): void; strategy(code?: string): void; simulation(eventCode?: string): void; trace(eventId?: string): void };
export const NavContext = createContext<DecisionNav | null>(null);
export function useDecisionNav(): DecisionNav | null { return useContext(NavContext); }
