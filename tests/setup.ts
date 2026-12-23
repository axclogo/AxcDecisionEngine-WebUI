import { afterEach, vi } from 'vitest';
import { cleanup } from './dom';

// Semi eagerly imports Lottie, whose module-level readiness timer survives jsdom teardown.
// No application component uses Lottie; keep unit tests free of that third-party timer.
// Semi 会提前导入 Lottie，其模块级就绪定时器会在 jsdom 销毁后继续执行；应用未使用该动画。
vi.mock('lottie-web', () => ({ default: { loadAnimation: () => ({ destroy() {} }) } }));

Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) });
class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;
afterEach(() => cleanup());
