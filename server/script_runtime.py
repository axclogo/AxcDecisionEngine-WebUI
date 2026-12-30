"""QuickJS implementation of the engine's synchronous script runtime protocol.
实现引擎同步脚本运行时协议的 QuickJS 适配层。"""
from __future__ import annotations

import contextvars
import json
import threading
import time
from contextlib import contextmanager
from typing import Any, Iterator

MAX_MEMORY_BYTES = 16 * 1024 * 1024
STOP_BUDGET_SECONDS = 2.0


class OperationCancelled(RuntimeError):
    """The client disappeared and the worker must stop cooperatively.
    客户端已断开，工作线程必须在协作检查点退出。"""


class _CancelEvent(threading.Event):
    def __init__(self, on_cancel) -> None:
        super().__init__()
        self._on_cancel = on_cancel

    def set(self) -> None:
        self._on_cancel()
        super().set()


class Deadline:
    """No normal expiry; only a stop instruction starts the 2s completion budget.
    正常执行不过期；仅停止指令启动 2 秒完成预算。"""

    def __init__(self, stop_budget_seconds: float = STOP_BUDGET_SECONDS) -> None:
        self.stop_budget_seconds = stop_budget_seconds
        self._stop_started: float | None = None
        self._lock = threading.Lock()
        self.cancel_event = _CancelEvent(self._mark_stop_started)

    def _mark_stop_started(self) -> None:
        with self._lock:
            if self._stop_started is None:
                self._stop_started = time.monotonic()

    @property
    def cancelled(self) -> bool:
        return self.cancel_event.is_set()

    def cancel(self) -> None:
        self.cancel_event.set()

    def stop_remaining(self) -> float | None:
        with self._lock:
            if self._stop_started is None:
                return None
            return self.stop_budget_seconds - (time.monotonic() - self._stop_started)

    def check(self) -> None:
        if self.cancelled:
            # Cooperative checkpoints stop immediately; the 2s budget only bounds
            # the controller's wait for in-flight native work to exit.
            # 协作检查点立即停止；2 秒预算仅约束控制器等待在途原生工作退出的时间。
            raise OperationCancelled("操作已取消")


_deadline: contextvars.ContextVar[Deadline | None] = contextvars.ContextVar("script_deadline", default=None)


class QuickJSRuntime:
    def __init__(self) -> None:
        try:
            import quickjs  # noqa: F401
        except ImportError as exc:
            raise RuntimeError(
                "未安装 QuickJS 脚本运行时。请执行 uv pip install --python .venv/bin/python -r server/requirements.txt。"
            ) from exc

    @contextmanager
    def operation(self, deadline: Deadline) -> Iterator[None]:
        """Scope cancellation to one worker thread and all engine script calls.
        将取消作用域限定到单个工作线程及其全部引擎脚本调用。"""
        token = _deadline.set(deadline)
        try:
            yield
        finally:
            _deadline.reset(token)

    def _check(self, deadline: Deadline | None) -> None:
        if deadline is not None:
            deadline.check()

    def __call__(self, code: str, inputs: dict[str, Any], timeout_ms: int) -> dict[str, Any]:
        import quickjs

        started = time.monotonic()
        deadline = _deadline.get()
        if deadline is not None and deadline.cancelled:
            # The engine may absorb runtime exceptions into failed test results;
            # a protocol timeout lets the service confirm cancellation afterwards.
            # 引擎可能把运行时异常吸收为测试失败；返回协议超时供服务随后确认取消。
            return {"status": "timeout", "elapsedMs": 0}
        ctx = quickjs.Context()
        ctx.set_memory_limit(MAX_MEMORY_BYTES)
        # Same sandbox as the engine: no clock, randomness or host-like I/O globals, so results are deterministic.
        # 与引擎沙箱一致：无时钟、随机数及宿主式 I/O 全局变量，结果可复现。
        ctx.eval(
            "(function () {"
            " const deny = function () { throw new Error('sandbox: clock, randomness and I/O are unavailable'); };"
            " const Clock = function () { throw new Error('sandbox: clock is unavailable'); };"
            " Clock.now = Clock.UTC = Clock.parse = deny;"
            " Object.defineProperty(globalThis, 'Date', { value: Clock, writable: false, configurable: false });"
            " Math.random = deny;"
            " for (const name of ['process','require','fetch','XMLHttpRequest','WebSocket','Worker','importScripts',"
            "'Deno','Bun','console','print','setTimeout','setInterval']) globalThis[name] = undefined;"
            "})();"
        )
        self._check(deadline)
        payload = json.dumps(inputs, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        self._check(deadline)
        # Normal execution keeps the full per-script cap; only an active stop may
        # shorten it by the remaining stop budget.
        # 正常执行保留完整单次上限；仅已发出的停止可按剩余停止预算缩短。
        stop_remaining = deadline.stop_remaining() if deadline is not None else None
        limit = min(timeout_ms, 1000) / 1000
        if stop_remaining is not None:
            limit = min(limit, stop_remaining)
        limit = max(0.001, limit)
        try:
            ctx.set_time_limit(limit)
            ctx.eval(f"const __input = JSON.parse({json.dumps(payload)});")
            self._check(deadline)
            ctx.set_time_limit(limit)
            source = json.dumps(code + "\n;return run(__input);")
            result = ctx.eval("(function() { return JSON.stringify(new Function(" + source + ")()); })()")
            self._check(deadline)
            elapsed = max(0, int((time.monotonic() - started) * 1000))
            # JSON null is a valid result, but undefined is not a JSON value.
            # JSON null 是合法结果，undefined 不是 JSON 值。
            if result is None:
                raise ValueError("脚本必须返回可 JSON 序列化的值，不能返回 undefined")
            try:
                value = json.loads(result)
            except (TypeError, ValueError) as exc:
                raise ValueError("脚本返回值不是可 JSON 序列化的值") from exc
            self._check(deadline)
            return {"status": "ok", "value": value, "elapsedMs": elapsed}
        except OperationCancelled:
            return {"status": "timeout", "elapsedMs": max(0, int((time.monotonic() - started) * 1000))}
        except Exception as exc:
            elapsed = max(0, int((time.monotonic() - started) * 1000))
            stop_remaining = deadline.stop_remaining() if deadline is not None else None
            if stop_remaining is not None and stop_remaining <= 0:
                return {"status": "timeout", "elapsedMs": elapsed}
            if "interrupt" in str(exc).lower():
                return {"status": "timeout", "elapsedMs": elapsed}
            return {"status": "error", "error": str(exc), "elapsedMs": elapsed}
