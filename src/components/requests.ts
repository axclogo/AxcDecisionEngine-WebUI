/**
 * Requests the user triggers. Reads go through React Query queries; these are the other kind: writes and runs that
 * must happen once per click (a save, a simulation that stores a decision, a paid AI call). They are React Query
 * mutations, so a cache refresh never repeats them. This is the only module that holds an AbortController.
 * 用户触发的请求：读取走查询；保存、会写入决策的模拟、计费的 AI 调用等每次点击只能执行一次，用 mutation 表达，
 * 刷新缓存不会重放。本模块是唯一持有 AbortController 的地方。
 */
import { useCallback, useEffect, useRef } from 'react';
import { useMutation, type MutationKey } from '@tanstack/react-query';

/**
 * A save. A synchronous lock makes repeated clicks within one render submit once, since the pending state only
 * shows after the next render. `mutationKey` lets the page see that a save is in flight (`useIsMutating`).
 * 保存：同步锁保证同一渲染内的重复点击只提交一次；页面可通过 `mutationKey` 得知保存进行中。
 */
export function useSubmit<T>(write: (value: T) => Promise<void>, mutationKey?: MutationKey) {
  const inFlight = useRef(false);
  const mutation = useMutation({ mutationKey, mutationFn: write, onSettled: () => { inFlight.current = false; } });
  const submit = (value: T) => {
    if (inFlight.current) return;
    inFlight.current = true;
    mutation.mutate(value);
  };
  return { ...mutation, submit };
}

/**
 * A run whose result belongs to the input it was started with. `abandon()` cancels the HTTP request and drops the
 * outcome; the run is also abandoned when the component unmounts. Starting a new run abandons the previous one.
 * 结果属于其输入的一次运行：`abandon()` 取消 HTTP 并丢弃结果；卸载或开始新运行时自动放弃上一次。
 */
export function useRun<I, O>(run: (input: I, signal: AbortSignal) => Promise<O>) {
  const controller = useRef<AbortController | null>(null);
  const mutation = useMutation({
    mutationFn: (input: I) => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      return run(input, current.signal).finally(() => { if (controller.current === current) controller.current = null; });
    },
  });
  const { reset } = mutation;
  useEffect(() => () => controller.current?.abort(), []);
  const abandon = useCallback(() => { controller.current?.abort(); controller.current = null; reset(); }, [reset]);
  /** Whether a run is in flight right now, before the pending state renders (repeated clicks start one run). */
  const running = useCallback(() => controller.current !== null, []);
  return { ...mutation, abandon, running };
}
