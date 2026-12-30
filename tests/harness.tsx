/** Renders SDK surfaces the way a host does: a real DecisionProvider, the real engine and the in-memory host. */
import './canvas';
import './setup';
import { act, type ReactElement } from 'react';
import { QueryClient } from '@tanstack/react-query';
import { DecisionProvider, type DecisionProviderProps } from '../src/provider';
import type { DecisionClientParts } from '../src/core';
import { render } from './dom';
import { engine } from './engine';
import { hostClient } from './host';

export function renderHost(ui: ReactElement, { client = hostClient(), ...props }: { client?: DecisionClientParts } & Partial<Omit<DecisionProviderProps, 'client' | 'children'>> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  const view = render(<DecisionProvider client={client} engine={engine} queryClient={queryClient} {...props}>{ui}</DecisionProvider>);
  return { ...view, client, queryClient };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
/** Lets pending promises and React Query notifications settle. */
export async function settle(ms = 20) { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); }); }
export function changeInput(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')!.set!;
  act(() => { setter.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
}
export const inputByLabel = (label: string) => {
  const found = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"],textarea[aria-label="${label}"]`);
  if (!found) throw new Error(`No input labelled ${label}`);
  return found;
};
export const buttonByText = (text: string, scope: ParentNode = document) => {
  const found = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(item => (item.textContent?.trim() || item.getAttribute('aria-label')) === text);
  if (!found) throw new Error(`No button ${text}`);
  return found;
};
export async function waitFor(check: () => boolean, what: string, timeout = 2000) {
  const start = Date.now();
  const passes = () => { try { return check(); } catch { return false; } };
  while (!passes()) {
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${what}`);
    await settle(10);
  }
}
