"""FastAPI entry point: uvicorn server.app:app --port 8766.
FastAPI 入口：uvicorn server.app:app --port 8766。"""
from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any, Callable, Optional, TypeVar

from fastapi import FastAPI, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from .engine import EngineUnavailable
from .script_runtime import Deadline, OperationCancelled
from .service import APIProblem, DecisionService

logger = logging.getLogger(__name__)
T = TypeVar("T")
MAX_BODY_BYTES = 1024 * 1024
DEMO_DIR = Path(__file__).resolve().parent.parent / "dist-app"

service = DecisionService()

Page = Annotated[int, Query(ge=1)]
PageSize = Annotated[int, Query(ge=1, le=100)]


@asynccontextmanager
async def lifespan(app: FastAPI):
    service.initialize()
    yield


app = FastAPI(title="决策引擎参考宿主", version="0.1.0", lifespan=lifespan)


class ClientDisconnected(Exception):
    pass


async def run_cancellable(request: Request, operation: Callable[[Deadline], T]) -> T:
    """Run CPU work off-loop; only disconnection starts the 2s stop budget.
    在事件循环外执行 CPU 工作；仅客户端断开启动 2 秒停止预算。"""
    deadline = Deadline()
    if service.runtime is None:
        raise RuntimeError("脚本运行时尚未初始化")
    with service.runtime.operation(deadline):
        worker = asyncio.create_task(asyncio.to_thread(operation, deadline))
        try:
            while not worker.done():
                if await request.is_disconnected():
                    deadline.cancel()
                    break
                await asyncio.sleep(0.01)
            if deadline.cancelled:
                await _finish_cancelled_worker(worker, deadline)
                raise ClientDisconnected()
            return await worker
        except asyncio.CancelledError:
            deadline.cancel()
            await _finish_cancelled_worker(worker, deadline)
            raise


async def _finish_cancelled_worker(worker: asyncio.Task, deadline: Deadline) -> None:
    remaining = deadline.stop_remaining()
    if remaining is None:
        raise RuntimeError("停止预算尚未开始")
    try:
        await asyncio.wait_for(asyncio.shield(worker), timeout=max(0.01, remaining))
    except asyncio.TimeoutError as exc:
        logger.critical("Cancelled worker did not exit before the deadline; stop is unconfirmed")
        # Never confirm a stop while an uncooperative worker may still be running.
        # 不协作工作线程仍可能运行时，不得确认停止成功。
        raise APIProblem(500, "服务器内部错误") from exc


@app.exception_handler(APIProblem)
async def api_problem_handler(request: Request, exc: APIProblem) -> JSONResponse:
    body: dict[str, Any] = {"error": exc.error}
    if exc.status == 422 or exc.issues is not None:
        body["issues"] = exc.response_issues
    return JSONResponse(status_code=exc.status, content=body)


@app.exception_handler(OperationCancelled)
async def operation_cancelled_handler(request: Request, exc: OperationCancelled) -> JSONResponse:
    return JSONResponse(status_code=408, content={"error": "操作已取消", "issues": [
        {"code": "operationCancelled", "path": [], "params": {}}
    ]})


@app.exception_handler(ClientDisconnected)
async def client_disconnected_handler(request: Request, exc: ClientDisconnected) -> Response:
    return Response(status_code=499)


@app.exception_handler(EngineUnavailable)
async def engine_unavailable_handler(request: Request, exc: EngineUnavailable) -> JSONResponse:
    return JSONResponse(status_code=503, content={"error": str(exc)})


@app.exception_handler(RequestValidationError)
async def request_validation_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    issues = []
    for error in exc.errors():
        path = [part for part in error.get("loc", ()) if part not in {"body", "query", "path"}]
        code = "required" if error["type"] == "missing" else "type"
        issues.append({"code": code, "path": path, "params": {}})
    return JSONResponse(status_code=422, content={"error": "请求形状不合法", "issues": issues})


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.error("Unhandled server error at %s %s", request.method, request.url.path,
                 exc_info=(type(exc), exc, exc.__traceback__))
    return JSONResponse(status_code=500, content={"error": "服务器内部错误"})


class BodyLimitMiddleware:
    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers", []))
        length = headers.get(b"content-length")
        if length is not None:
            try:
                too_large = int(length) > MAX_BODY_BYTES
            except ValueError:
                too_large = True
            if too_large:
                await _too_large()(scope, receive, send)
                return
        body = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body.extend(message.get("body", b""))
            if len(body) > MAX_BODY_BYTES:
                await _too_large()(scope, receive, send)
                return
            if not message.get("more_body", False):
                break
        payload = bytes(body)

        first = True

        async def replay_receive():
            nonlocal first
            if first:
                first = False
                return {"type": "http.request", "body": payload, "more_body": False}
            # Preserve transport disconnects for long-running request monitoring.
            # 为长请求监控保留传输层断开通知。
            return await receive()

        await self.app(scope, replay_receive, send)


def _too_large() -> JSONResponse:
    return JSONResponse(status_code=422, content={"error": "请求体超过上限", "issues": [
        {"code": "tooLarge", "path": [], "params": {"maxBytes": MAX_BODY_BYTES}}
    ]})


app.add_middleware(BodyLimitMiddleware)


@app.get("/api/catalog")
def catalog() -> dict:
    return service.catalog()


@app.get("/api/host/fields")
def list_host_fields() -> dict:
    return service.list_host_fields()


@app.post("/api/host/fields", status_code=201)
async def create_host_field(request: Request, body: dict) -> dict:
    return await run_cancellable(request, lambda deadline: service.create_host_field(body, deadline))


@app.get("/api/host/fields/{code}")
def get_host_field(code: str) -> dict:
    return service.get_host_field(code)


@app.put("/api/host/fields/{code}")
async def update_host_field(code: str, request: Request, body: dict) -> dict:
    return await run_cancellable(request, lambda deadline: service.update_host_field(code, body, deadline))


@app.delete("/api/host/fields/{code}", status_code=204)
async def delete_host_field(code: str, request: Request) -> Response:
    await run_cancellable(request, lambda deadline: service.delete_host_field(code, deadline))
    return Response(status_code=204)


@app.get("/api/host/events")
def list_host_events() -> dict:
    return service.list_host_events()


@app.post("/api/host/events", status_code=201)
async def create_host_event(request: Request, body: dict) -> dict:
    return await run_cancellable(request, lambda deadline: service.create_host_event(body, deadline))


@app.get("/api/host/events/{code}")
def get_host_event(code: str) -> dict:
    return service.get_host_event(code)


@app.put("/api/host/events/{code}")
async def update_host_event(code: str, request: Request, body: dict) -> dict:
    return await run_cancellable(request, lambda deadline: service.update_host_event(code, body, deadline))


@app.delete("/api/host/events/{code}", status_code=204)
async def delete_host_event(code: str, request: Request) -> Response:
    await run_cancellable(request, lambda deadline: service.delete_host_event(code, deadline))
    return Response(status_code=204)


@app.get("/api/variables")
def list_variables(page: Page = 1, pageSize: PageSize = 20, q: Optional[str] = None, kind: Optional[str] = None) -> dict:
    return service.list_variables(page, pageSize, q, kind)


@app.get("/api/variables/_definitions")
def variable_definitions() -> list[dict]:
    service.initialize()
    return service.store.variable_definitions()


@app.post("/api/variables", status_code=201)
async def create_variable(request: Request, body: dict) -> dict:
    return await run_cancellable(request, lambda deadline: service.create_variable(body, deadline))


@app.post("/api/variables/_script-tests")
async def script_tests(request: Request, body: dict) -> list[dict]:
    return await run_cancellable(request, lambda deadline: service.script_tests(body.get("definition"), deadline))


@app.get("/api/variables/{code}/log")
def variable_log(code: str, page: Page = 1, pageSize: PageSize = 20) -> dict:
    return service.variable_log(code, page, pageSize)


@app.get("/api/variables/{code}")
def get_variable(code: str) -> dict:
    return service.get_variable(code)


@app.put("/api/variables/{code}")
async def update_variable(code: str, request: Request, body: dict) -> dict:
    return await run_cancellable(request, lambda deadline: service.update_variable(code, body, deadline))


@app.delete("/api/variables/{code}", status_code=204)
def delete_variable(code: str) -> Response:
    service.delete_variable(code)
    return Response(status_code=204)


@app.get("/api/strategies")
def list_strategies(page: Page = 1, pageSize: PageSize = 20, q: Optional[str] = None,
                    event: Optional[str] = None, status: Optional[str] = None) -> dict:
    return service.list_strategies(page, pageSize, q, event, status)


@app.post("/api/strategies", status_code=201)
async def create_strategy(request: Request, body: dict) -> dict:
    return await run_cancellable(request, lambda deadline: service.create_strategy(body, deadline))


@app.get("/api/strategies/{code}/log")
def strategy_log(code: str, page: Page = 1, pageSize: PageSize = 20) -> dict:
    return service.strategy_log(code, page, pageSize)


@app.get("/api/strategies/{code}/hits")
def strategy_hits(code: str, page: Page = 1, pageSize: PageSize = 20) -> dict:
    return service.strategy_hits(code, page, pageSize)


@app.get("/api/strategies/{code}")
def get_strategy(code: str) -> dict:
    return service.get_strategy(code)


@app.put("/api/strategies/{code}")
async def update_strategy(code: str, request: Request, body: dict) -> dict:
    return await run_cancellable(request, lambda deadline: service.update_strategy(code, body, deadline))


@app.put("/api/strategies/{code}/status")
async def set_status(code: str, request: Request, body: dict) -> dict:
    return await run_cancellable(request, lambda deadline: service.set_status(code, body.get("status"), deadline))


@app.put("/api/strategies/{code}/priority")
async def set_priority(code: str, request: Request, body: dict) -> dict:
    return await run_cancellable(request, lambda deadline: service.set_priority(code, body.get("priority"), deadline))


@app.delete("/api/strategies/{code}", status_code=204)
def delete_strategy(code: str) -> Response:
    service.delete_strategy(code)
    return Response(status_code=204)


@app.post("/api/simulation")
async def simulation(request: Request, body: dict) -> dict:
    return await run_cancellable(request, lambda deadline: service.run_simulation(body, deadline))


@app.post("/api/demo/ingest")
async def demo_ingest(request: Request, body: dict) -> dict:
    # Reuse the disconnect monitor and its unchanged 2s cooperative stop budget.
    # 复用断开监控及其未改变的 2 秒协作式停止预算。
    return await run_cancellable(request, lambda deadline: service.ingest_demo(body, deadline))


@app.get("/api/trace/events")
def trace_events(
    page: Page = 1, pageSize: PageSize = 20, eventCode: Optional[str] = None,
    hit: Optional[bool] = None, decision: Optional[str] = None, incomplete: Optional[bool] = None,
    from_: Annotated[str, Query(alias="from")] = "", to: str = "", eventId: Optional[str] = None,
) -> dict:
    return service.trace_events(page, pageSize, {
        "eventCode": eventCode, "hit": hit, "decision": decision, "incomplete": incomplete,
        "from": from_, "to": to, "eventId": eventId,
    })


@app.get("/api/trace/events/{eventId}")
def trace_detail(eventId: str) -> dict:
    return service.trace_detail(eventId)


# Mount last so API routes keep precedence; one origin serves both the Demo and /api.
# 最后挂载静态目录，确保 API 路由优先；同一端口同时提供 Demo 页面与 /api。
app.mount("/", StaticFiles(directory=DEMO_DIR, html=True, check_dir=False), name="demo")
