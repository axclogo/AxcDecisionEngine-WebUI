/** Tiny dependency-free DOM harness: @testing-library/dom is not installed. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ReactElement } from 'react';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let roots: Root[] = [];
export function render(element: ReactElement) {
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  act(() => root.render(element));
  return { container, unmount: () => { act(() => root.unmount()); container.remove(); } };
}
export function cleanup() { for (const root of roots) act(() => root.unmount()); roots = []; document.body.replaceChildren(); }
export function fireEvent(target: EventTarget, event: Event) { act(() => target.dispatchEvent(event)); }
export const click = (element: Element) => fireEvent(element, new MouseEvent('click', { bubbles: true }));
export function byRole(role: string, name?: string): HTMLElement {
  const elements = [...document.querySelectorAll<HTMLElement>('[role],button,select,textarea,input')];
  const found = elements.find(element => (element.getAttribute('role') ?? element.tagName.toLowerCase()) === role && (!name || element.textContent?.trim() === name || (!element.textContent?.trim() && element.getAttribute('aria-label') === name)));
  if (!found) throw new Error(`No ${role} named ${name ?? ''}`); return found;
}
export function byText(text: string | RegExp): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('body *')].find(element => element.children.length === 0 && (typeof text === 'string' ? element.textContent === text : text.test(element.textContent ?? '')));
  if (!found) throw new Error(`No text ${text}`); return found;
}
export async function findText(text: string | RegExp, timeout = 1000): Promise<HTMLElement> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { return byText(text); } catch { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); }); }
  }
  return byText(text);
}

/** Accessible name of a button: its text, or its aria-label for icon-only buttons. */
export const buttonName = (button: Element) => button.textContent?.trim() || button.getAttribute('aria-label') || '';
/** The text input of a DateTimeInput, found through its visually hidden label. */
export function dateInput(label: string, scope: ParentNode = document): HTMLInputElement {
  const name = [...scope.querySelectorAll('.axc-date-input > .axc-visually-hidden')].find(element => element.textContent === label);
  const input = name?.parentElement?.querySelector<HTMLInputElement>('input');
  if (!input) throw new Error(`No date input named ${label}`);
  return input;
}
