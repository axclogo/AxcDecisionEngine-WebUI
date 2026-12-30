/**
 * The reference host started by tests/global-setup.ts, reached over HTTP like any host. Tests share one host, so
 * data they create uses unique codes. / 全局启动的参考宿主，经 HTTP 访问；测试共享同一宿主，新建数据使用唯一编码。
 */
import { inject } from 'vitest';
import { createHttpClient } from '../src/client';
import type { DecisionClient } from '../src/core';
import { createHttpDemoApi } from '../app/demo-api';

/**
 * Node's fetch accepts only Node's AbortSignal, while code under jsdom creates jsdom's. The request is sent without
 * the signal and an abort rejects it on the client side, as a browser does; the host's own cancellation is tested
 * by the server tests and the browser tests.
 * Node 的 fetch 只接受 Node 的 AbortSignal；jsdom 下创建的是 jsdom 的。请求不带 signal 发出，中止时在客户端拒绝。
 */
export const hostFetch: typeof fetch = (input, init = {}) => {
  const { signal, ...rest } = init;
  const request = fetch(input, rest);
  if (!signal) return request;
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    request.then(resolve, reject);
  });
};

export const hostBase = () => inject('hostApi');
export function hostClient(): DecisionClient { return createHttpClient({ base: hostBase(), fetch: hostFetch }); }
export function hostDemoApi() { return createHttpDemoApi(hostBase(), hostFetch); }

let sequence = 0;
/** A code no other test uses, e.g. `variable_t3_k8f2`. */
export function unique(prefix: string): string { sequence += 1; return `${prefix}_t${sequence}_${Math.random().toString(36).slice(2, 6)}`; }
