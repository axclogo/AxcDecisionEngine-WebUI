import { DecisionProvider } from '@axclogo/decision-workbench/provider';
import { VariablesPage } from '@axclogo/decision-workbench/variables';
import { createHttpClient } from '@axclogo/decision-workbench/client';
import type { DecisionEngine } from '@axclogo/decision-workbench/core';
import '@axclogo/decision-workbench/styles.css';

/** The host owns WASM initialization, authentication, theme and routing. */
export function EmbedVariables({ engine }: { engine: DecisionEngine }) {
  const client = createHttpClient({ base: '/api/decision/studio', credentials: 'include' });
  return <DecisionProvider client={client} engine={engine}><VariablesPage /></DecisionProvider>;
}
