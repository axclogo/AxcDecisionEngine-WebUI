import asyncio
import importlib
import json
import os
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi.staticfiles import StaticFiles
from fastapi.testclient import TestClient

from server.engine import get_engine
from server.protocol import APIProblem, rfc3339
from server.service import DecisionService
from server.store import Store


def aggregate(code="http_count"):
    return {
        "version": 1, "code": code, "name": "HTTP 测试变量", "description": "", "kind": "aggregate",
        "spec": {"events": ["login"], "precondition": None, "groupBy": ["user"], "function": "count",
                 "window": {"type": "near", "count": 30, "unit": "day"}, "maxLag": {"count": 3, "unit": "day"}},
    }


def script(code="http_script", loops=1):
    return {
        "version": 1, "code": code, "name": "HTTP 脚本", "description": "", "kind": "script",
        "spec": {"inputs": [{"name": "amount", "ref": "amount"}], "code": "function run(input) { while (true) {} }",
                 "outputType": "number", "onError": {"mode": "fail"}, "timeoutMs": 1000,
                 "tests": [{"inputs": {"amount": 2}, "expected": 1} for _ in range(loops)]},
    }


def simulation(**changes):
    now = datetime.now(timezone.utc)
    data = {
        "eventCode": "order",
        "eventRecord": {"user": "u-http", "amount": 1680, "channel": "web", "region": "beijing",
                        "createdAt": rfc3339(now)},
        "includeDraft": False, "pluginMode": "asConfigured", "decidedAt": rfc3339(now),
    }
    data.update(changes)
    return data


class HTTPRouteTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        with patch.dict(os.environ, {"AXCDECISION_DB": os.path.join(cls.temp.name, "import.sqlite3")}):
            cls.app_module = importlib.import_module("server.app")

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def setUp(self):
        self.service = DecisionService(Store(":memory:"))
        self.service.initialize()
        self.addCleanup(self.service.store.close)
        self.service_patch = patch.object(self.app_module, "service", self.service)
        self.service_patch.start()
        self.client = TestClient(self.app_module.app, raise_server_exceptions=False)
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.service_patch.stop()

    def test_demo_and_api_share_one_port_without_shadowing_routes(self):
        mount = self.app_module.app.routes[-1]
        self.assertEqual(mount.name, "demo")
        self.assertIn(mount.path, {"", "/"})
        original = mount.app
        with tempfile.TemporaryDirectory() as directory:
            root = os.path.join(directory, "index.html")
            with open(root, "w", encoding="utf-8") as handle:
                handle.write("<title>single-port demo</title>")
            mount.app = StaticFiles(directory=directory, html=True)
            try:
                page = self.client.get("/")
                self.assertEqual(page.status_code, 200)
                self.assertIn("single-port demo", page.text)
                self.assertEqual(self.client.get("/api/catalog").status_code, 200)
                self.assertEqual(self.client.get("/missing.js").status_code, 404)
            finally:
                mount.app = original

    def test_success_404_409_and_422_envelopes(self):
        self.assertEqual(self.client.get("/api/catalog").status_code, 200)
        created = self.client.post("/api/variables", json=aggregate())
        self.assertEqual(created.status_code, 201, created.text)
        self.assertEqual(created.json()["definition"]["code"], "http_count")
        duplicate = self.client.post("/api/variables", json=aggregate())
        self.assertEqual(duplicate.status_code, 409)
        self.assertIn("error", duplicate.json())
        missing = self.client.get("/api/variables/not_here")
        self.assertEqual(missing.status_code, 404)
        invalid = self.client.post("/api/variables", json={})
        self.assertEqual(invalid.status_code, 422)
        self.assertTrue(invalid.json()["issues"])
        malformed = self.client.post("/api/variables", content=b"{", headers={"content-type": "application/json"})
        self.assertEqual(malformed.status_code, 422)
        self.assertTrue(malformed.json()["issues"])
        bad_query = self.client.get("/api/variables?page=0")
        self.assertEqual(bad_query.status_code, 422)
        self.assertTrue(bad_query.json()["issues"])

    def test_strategy_route_success_and_error_envelopes(self):
        strategy = {
            "code": "http_strategy", "name": "HTTP 策略", "description": "", "event": "order", "status": "online",
            "priority": 20, "mode": "normal", "condition": {"combinator": "and", "not": False, "rules": [
                {"field": "amount", "operator": ">=", "value": 0}]},
            "plugin": None, "outputs": {"labels": ["http"], "decision": "PASS", "interrupt": False},
            "branches": None, "else": None, "frequency": None, "pluginCall": None,
        }
        created = self.client.post("/api/strategies", json=strategy)
        self.assertEqual(created.status_code, 201, created.text)
        self.assertEqual(created.json()["strategy"]["status"], "draft")
        self.assertEqual(self.client.post("/api/strategies", json=strategy).status_code, 409)
        locked = self.client.put("/api/strategies/http_strategy", json={**strategy, "event": "login"})
        self.assertEqual(locked.status_code, 422)
        self.assertTrue(locked.json()["issues"])
        bad_priority = self.client.put("/api/strategies/http_strategy/priority", json={"priority": 0})
        self.assertEqual(bad_priority.status_code, 422)
        self.assertTrue(bad_priority.json()["issues"])
        self.assertEqual(self.client.put("/api/strategies/http_strategy/status", json={"status": "offline"}).status_code, 409)
        self.assertEqual(self.client.get("/api/strategies/not_here").status_code, 404)
        self.assertEqual(self.client.get("/api/strategies/http_strategy").status_code, 200)

    def test_simulation_success_and_dynamic_trace_range(self):
        response = self.client.post("/api/simulation", json=simulation())
        self.assertEqual(response.status_code, 200, response.text)
        detail = response.json()
        self.assertTrue(detail["result"]["hit"])
        decided = datetime.fromisoformat(detail["result"]["decidedAt"].replace("Z", "+00:00"))
        query = {"from": rfc3339(decided - timedelta(minutes=1)), "to": rfc3339(decided + timedelta(minutes=1))}
        events = self.client.get("/api/trace/events", params=query)
        self.assertEqual(events.status_code, 200, events.text)
        self.assertEqual(events.json()["total"], 1)
        self.assertEqual(self.client.get(f"/api/trace/events/{detail['eventId']}").status_code, 200)
        self.assertEqual(self.client.get("/api/trace/events/not_here").status_code, 404)
        bad_range = self.client.get("/api/trace/events", params={"from": query["to"], "to": query["from"]})
        self.assertEqual(bad_range.status_code, 422)
        self.assertTrue(bad_range.json()["issues"])

    def test_illegal_simulation_inputs_are_422_with_issues(self):
        cases = [
            simulation(eventCode=3), simulation(eventCode="unknown"), simulation(eventRecord=[]),
            simulation(includeDraft="false"), simulation(pluginMode="eager"),
            simulation(decidedAt="2026-12-23"), simulation(decidedAt="2026-12-23T00:00:00"),
            simulation(decidedAt="not-a-time"), simulation(decidedAt=None), simulation(snapshotVariables=[]),
            simulation(snapshotVariables=None),
        ]
        for data in cases:
            with self.subTest(data=data):
                response = self.client.post("/api/simulation", json=data)
                self.assertEqual(response.status_code, 422, response.text)
                self.assertTrue(response.json()["issues"])
        self.assertEqual(self.client.post("/api/simulation", json=[]).status_code, 422)
        with self.service.store.connection() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM events").fetchone()[0], 0)

    def test_simulation_size_limits_and_request_body_limit(self):
        response = self.client.post("/api/simulation", json=simulation(eventRecord={"blob": "x" * (64 * 1024)}))
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["issues"][0]["code"], "tooLarge")
        response = self.client.post("/api/simulation", json=simulation(snapshotVariables={"blob": "x" * (256 * 1024)}))
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["issues"][0]["path"], ["snapshotVariables"])
        response = self.client.post("/api/variables", content=b" " * (1024 * 1024 + 1),
                                    headers={"content-type": "application/json"})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["issues"][0]["code"], "tooLarge")
        streamed = self.client.post("/api/variables", content=(b" " * 32768 for _ in range(33)),
                                    headers={"content-type": "application/json"})
        self.assertEqual(streamed.status_code, 422)
        self.assertEqual(streamed.json()["issues"][0]["code"], "tooLarge")

    def test_422_without_explicit_issues_still_has_issues(self):
        with patch.object(self.service.catalog, "get", side_effect=APIProblem(422, "bad")):
            response = self.client.get("/api/catalog")
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["issues"], [{"code": "invalid", "path": [], "params": {}}])

    def test_unexpected_exception_is_logged_and_returns_generic_500(self):
        with patch.object(self.service.catalog, "get", side_effect=RuntimeError("secret database password")):
            with self.assertLogs(self.app_module.logger, level="ERROR") as logs:
                response = self.client.get("/api/catalog")
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json(), {"error": "服务器内部错误"})
        self.assertNotIn("secret", response.text)
        self.assertIn("secret database password", "\n".join(logs.output))

    def test_only_structured_engine_input_becomes_422(self):
        with patch.object(self.service.gate, "validate_variable", side_effect=RuntimeError("internal secret")):
            with self.assertLogs(self.app_module.logger, level="ERROR"):
                response = self.client.post("/api/variables", json=aggregate())
        self.assertEqual(response.status_code, 500)
        self.assertNotIn("secret", response.text)
        structured = ValueError(json.dumps({"kind": "engineInput", "code": "badInput", "detail": "bad field"}))
        engine = get_engine()

        class RejectingEngine:
            """The real engine, except that variable validation fails with a structured engineInput error."""
            def __getattr__(self, name):
                return getattr(engine, name)

            def validate_variable(self, *args):
                raise structured
        with patch("server.gate.get_engine", return_value=RejectingEngine()):
            response = self.client.post("/api/variables", json=aggregate())
        self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(response.json()["issues"][0]["code"], "engineInput")

    def test_ten_concurrent_simulations_overlap_with_reads(self):
        barrier = threading.Barrier(10)
        lock = threading.Lock()
        active = 0
        maximum = 0
        original = self.service.decisions.decide

        def overlapping(data, deadline=None):
            nonlocal active, maximum
            with lock:
                active += 1
                maximum = max(maximum, active)
            try:
                barrier.wait(timeout=3)
                return original(data, deadline)
            finally:
                with lock:
                    active -= 1

        def run(index):
            response = self.client.post("/api/simulation", json=simulation(eventRecord={
                "user": f"u-{index}", "amount": 1680, "channel": "web", "region": "beijing",
                "createdAt": simulation()["eventRecord"]["createdAt"],
            }))
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(self.client.get("/api/variables").status_code, 200)
            return response.json()["eventId"]

        with patch.object(self.service.decisions, "decide", side_effect=overlapping):
            with ThreadPoolExecutor(max_workers=10) as pool:
                event_ids = list(pool.map(run, range(10)))
        self.assertEqual(maximum, 10)
        self.assertEqual(len(set(event_ids)), 10)
        decided = datetime.now(timezone.utc)
        events = self.client.get("/api/trace/events", params={
            "from": rfc3339(decided - timedelta(minutes=1)), "to": rfc3339(decided + timedelta(minutes=1)),
        })
        self.assertEqual(events.json()["total"], 10)

    def test_ten_concurrent_script_tests_overlap_with_reads(self):
        barrier = threading.Barrier(10)
        lock = threading.Lock()
        active = maximum = 0
        original = self.service.gate.run_tests
        definition = script("parallel_script")
        definition["spec"]["code"] = "function run(input) { return input.amount; }"
        definition["spec"]["tests"] = [{"inputs": {"amount": 2}, "expected": 2} for _ in range(20)]

        def overlapping(*args, **kwargs):
            nonlocal active, maximum
            with lock:
                active += 1
                maximum = max(maximum, active)
            try:
                barrier.wait(timeout=3)
                return original(*args, **kwargs)
            finally:
                with lock:
                    active -= 1

        def run(_):
            response = self.client.post("/api/variables/_script-tests", json={"definition": definition})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertTrue(all(item["pass"] for item in response.json()))
            self.assertEqual(self.client.get("/api/variables").status_code, 200)

        with patch.object(self.service.gate, "run_tests", side_effect=overlapping):
            with ThreadPoolExecutor(max_workers=10) as pool:
                list(pool.map(run, range(10)))
        self.assertEqual(maximum, 10)

    def test_ten_concurrent_creates_enforce_unique_code(self):
        barrier = threading.Barrier(10)

        def create(_):
            barrier.wait(timeout=3)
            return self.client.post("/api/variables", json=aggregate("unique_http"))

        with ThreadPoolExecutor(max_workers=10) as pool:
            responses = list(pool.map(create, range(10)))
        self.assertEqual([item.status_code for item in responses].count(201), 1)
        self.assertEqual([item.status_code for item in responses].count(409), 9)
        with self.service.store.connection() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM variables WHERE code='unique_http'").fetchone()[0], 1)

    def _disconnect_request(self, path, body, started):
        async def invoke():
            disconnected = asyncio.Event()
            payload = json.dumps(body).encode()
            first = True

            async def receive():
                nonlocal first
                if first:
                    first = False
                    return {"type": "http.request", "body": payload, "more_body": False}
                await disconnected.wait()
                return {"type": "http.disconnect"}

            async def send(message):
                pass

            scope = {
                "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST",
                "scheme": "http", "path": path, "raw_path": path.encode(), "query_string": b"",
                "root_path": "", "headers": [(b"content-type", b"application/json"),
                                               (b"content-length", str(len(payload)).encode())],
                "client": ("127.0.0.1", 1234), "server": ("testserver", 80),
            }
            task = asyncio.create_task(self.app_module.app(scope, receive, send))
            self.assertTrue(await asyncio.to_thread(started.wait, 2))
            disconnected.set()
            before = time.monotonic()
            await asyncio.wait_for(task, timeout=2.2)
            return time.monotonic() - before

        return asyncio.run(invoke())

    def test_disconnect_cancels_script_save_and_releases_worker_without_write(self):
        started, finished = threading.Event(), threading.Event()
        original = self.service.gate.run_tests

        def observed(*args, **kwargs):
            started.set()
            try:
                return original(*args, **kwargs)
            finally:
                finished.set()

        with patch.object(self.service.gate, "run_tests", side_effect=observed):
            elapsed = self._disconnect_request("/api/variables", script(loops=20), started)
        # Allow scheduling margin around the unchanged 2s stop budget.
        # 为未改变的 2 秒停止预算预留调度余量。
        self.assertLessEqual(elapsed, 2.25)
        self.assertTrue(finished.is_set())
        self.assertIsNone(self.service.store.get_variable("http_script"))
        # The shared runtime remains usable after the cancelled worker returns.
        # 取消工作线程退出后，共享运行时仍应可用。
        self.assertEqual(self.client.get("/api/catalog").status_code, 200)

    def test_disconnect_cancels_standalone_script_tests(self):
        started, finished = threading.Event(), threading.Event()
        original = self.service.gate.run_tests

        def observed(*args, **kwargs):
            started.set()
            try:
                return original(*args, **kwargs)
            finally:
                finished.set()

        with patch.object(self.service.gate, "run_tests", side_effect=observed):
            elapsed = self._disconnect_request("/api/variables/_script-tests", {"definition": script(loops=20)}, started)
        self.assertLess(elapsed, 1.8)
        self.assertTrue(finished.is_set())

    def test_normal_twenty_script_save_is_not_killed_by_two_second_stop_budget(self):
        from server.script_runtime import QuickJSRuntime
        original = QuickJSRuntime.__call__
        passing = script(loops=20)
        passing["spec"]["code"] = "function run(input) { return input.amount; }"
        passing["spec"]["tests"] = [{"inputs": {"amount": 2}, "expected": 2} for _ in range(20)]

        def slower_runtime(runtime, code, inputs, timeout_ms):
            # Simulate per-case runtime overhead: twenty cases may exceed 2s when
            # no stop has been requested.
            # 模拟逐用例运行时开销：未请求停止时，20 个用例可以超过 2 秒。
            time.sleep(0.12)
            return original(runtime, code, inputs, timeout_ms)

        before = time.monotonic()
        with patch.object(QuickJSRuntime, "__call__", slower_runtime):
            response = self.client.post("/api/variables", json=passing)
        elapsed = time.monotonic() - before
        self.assertEqual(response.status_code, 201, response.text)
        self.assertGreater(elapsed, 2.2)
        self.assertIsNotNone(self.service.store.get_variable("http_script"))
        self.assertEqual(self.client.get("/api/catalog").status_code, 200)

    def test_simulation_disconnect_does_not_persist_event(self):
        from server.engine import get_engine
        engine = get_engine()
        started = threading.Event()
        # Patch the service's engine adapter, not the extension function, to exercise
        # the real plugin decide/resume loop.
        # 通过服务使用的引擎适配器注入延迟，仍走真实插件 decide/resume 循环。
        class EngineProxy:
            def __getattr__(self, name):
                return getattr(engine, name)

            def resume(self, *args):
                started.set()
                time.sleep(0.15)
                return engine.resume(*args)

        strategy = {
            "code": "http_plugin", "name": "插件", "description": "", "event": "order", "status": "online",
            "priority": 1, "mode": "normal", "condition": None,
            "plugin": {"version": 1, "plugin": "http", "config": {}, "inputs": {"item": "user"},
                       "outputs": [{"key": "score", "path": "$.score", "type": "number"}],
                       "precondition": None, "postcondition": {"combinator": "and", "not": False, "rules": [
                           {"field": "plugin.score", "operator": ">=", "value": 80}]}},
            "outputs": {"labels": ["plugin"], "decision": "PASS", "interrupt": False},
            "branches": None, "else": None, "frequency": None, "pluginCall": "eager",
        }
        self.service.strategies.create(strategy)
        self.service.strategies.set_status("http_plugin", "online")
        with patch("server.decisions.get_engine", return_value=EngineProxy()):
            elapsed = self._disconnect_request("/api/simulation", simulation(), started)
        self.assertLess(elapsed, 1.8)
        with self.service.store.connection() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM events").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
