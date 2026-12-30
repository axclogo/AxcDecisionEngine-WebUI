import { createRequire } from 'node:module';
import { afterEach, vi } from 'vitest';
import { cleanup } from './dom';

// Semi eagerly loads Lottie, whose module-level readiness timer can fire after jsdom teardown. No SDK component uses
// Lottie. Semi is loaded as CommonJS, which bypasses vi.mock, so its require cache entry is stubbed as well.
// Semi 会提前加载 Lottie，其模块级定时器可能在 jsdom 销毁后触发；SDK 不使用该动画。Semi 以 CommonJS 加载，
// 不经过 vi.mock，因此同时替换其 require 缓存。
const lottie = { default: { loadAnimation: () => ({ destroy() {} }) }, loadAnimation: () => ({ destroy() {} }) };
const require = createRequire(import.meta.url);
const lottiePath = require.resolve('lottie-web');
require.cache[lottiePath] = { id: lottiePath, filename: lottiePath, loaded: true, exports: lottie } as unknown as NodeJS.Module;
vi.mock('lottie-web', () => lottie);

Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) });
class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;
afterEach(() => cleanup());
