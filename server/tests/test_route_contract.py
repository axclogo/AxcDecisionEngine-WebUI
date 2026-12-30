import importlib
import json
import os
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from contextlib import ExitStack, contextmanager
from unittest.mock import patch

from fastapi.testclient import TestClient

from server import catalog, decisions, protocol, strategies, variables
from server.protocol import issue, rfc3339
from server.service import DecisionService
from server.store import Store

ROOT = Path(__file__).resolve().parents[2]
ROUTES = json.loads((ROOT / "contract" / "routes.json").read_text(encoding="utf-8"))
DEMO_ROUTES = json.loads((ROOT / "contract" / "demo-routes.json").read_text(encoding="utf-8"))
DEMO = json.loads((ROOT / "server" / "fixtures" / "demo.json").read_text(encoding="utf-8"))


def variable(code):
    definition = dict(DEMO["variables"][0])
    definition["code"] = code
    definition["name"] = f"契约变量 {code}"
    return definition


def strategy(code):
    value = dict(DEMO["strategies"][0])
    value["code"] = code
    value["name"] = f"契约策略 {code}"
    value["status"] = "draft"
    return value



@contextmanager
def writes_through(side_effect):
    """Runs `side_effect` where every resource asks for its write timeout, i.e. right before it writes."""
    with ExitStack() as stack:
        for module in (catalog, decisions, strategies, variables):
            stack.enter_context(patch.object(module, "write_timeout", side_effect=side_effect))
        yield

class RouteContractTest(unittest.TestCase):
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
        self.addCleanup(self.service_patch.stop)
        self.addCleanup(self.client.__exit__, None, None, None)
        self.variable = variable("contract_variable")
        self.strategy = strategy("contract_strategy")
        self.assertEqual(self.client.post("/api/variables", json=self.variable).status_code, 201)
        self.assertEqual(self.client.post("/api/strategies", json=self.strategy).status_code, 201)
        self.disposable_variable = variable("contract_disposable")
        self.disposable_strategy = strategy("contract_disposable_strategy")
        self.assertEqual(self.client.post("/api/variables", json=self.disposable_variable).status_code, 201)
        self.assertEqual(self.client.post("/api/strategies", json=self.disposable_strategy).status_code, 201)
        self.simulation = self.client.post("/api/simulation", json={
            "eventCode": "order", "eventRecord": {"user": "contract", "amount": 1680, "channel": "web",
                                                    "region": "beijing", "createdAt": rfc3339(datetime.now().astimezone())},
            "includeDraft": False, "pluginMode": "asConfigured",
        })
        self.assertEqual(self.simulation.status_code, 200, self.simulation.text)
        detail = self.simulation.json()
        decided = datetime.fromisoformat(detail["result"]["decidedAt"].replace("Z", "+00:00"))
        self.trace_query = {"from": rfc3339(decided - timedelta(minutes=1)),
                            "to": rfc3339(decided + timedelta(minutes=1))}
        self.script = {
            "version": 1, "code": "contract_script", "name": "契约脚本", "description": "", "kind": "script",
            "spec": {"inputs": [{"name": "amount", "ref": "amount"}],
                     "code": "function run(input) { return input.amount; }", "outputType": "number",
                     "onError": {"mode": "fail"}, "timeoutMs": 50,
                     "tests": [{"inputs": {"amount": 2}, "expected": 2}]},
        }

    def request_for(self, route, success=True):
        name = route["name"]
        code = "contract_variable" if name.startswith("variables.") else "contract_strategy"
        path = route["path"].replace("{code}", code).replace("{eventId}", self.simulation.json()["eventId"])
        requests = {
            "catalog": ("GET", None, None),
            "variables.list": ("GET", None, None),
            "variables.definitions": ("GET", None, None),
            "variables.create": ("POST", variable("contract_created"), None),
            "variables.get": ("GET", None, None),
            "variables.update": ("PUT", self.variable, None),
            "variables.delete": ("DELETE", None, None),
            "variables.scriptTests": ("POST", {"definition": self.script}, None),
            "variables.log": ("GET", None, None),
            "strategies.list": ("GET", None, None),
            "strategies.create": ("POST", strategy("contract_created_strategy"), None),
            "strategies.definitions": ("GET", None, {"event": "order"}),
            "strategies.get": ("GET", None, None),
            "strategies.update": ("PUT", self.strategy, None),
            "strategies.status": ("PUT", {"status": "online"}, None),
            "strategies.priority": ("PUT", {"priority": 11}, None),
            "strategies.delete": ("DELETE", None, None),
            "strategies.log": ("GET", None, None),
            "simulation": ("POST", json.loads(self.simulation.request.content), None),
            "trace.events": ("GET", None, self.trace_query),
            "trace.detail": ("GET", None, None),
        }
        method, body, params = requests[name]
        if name == "variables.delete":
            path = path.replace(code, "contract_disposable")
        if name == "strategies.delete":
            path = path.replace(code, "contract_disposable_strategy")
        kwargs = {"params": params} if params else {}
        if body is not None:
            kwargs["json"] = body
        return self.client.request(method, "/api" + path, **kwargs)

    def test_every_contract_route_exists_and_returns_its_success_status(self):
        self.assertEqual(len(ROUTES), 21)
        actual = {(method, route.path) for route in self.app_module.app.routes
                  for method in getattr(route, "methods", ())}
        for route in ROUTES:
            with self.subTest(route=route["name"]):
                self.assertIn((route["method"], "/api" + route["path"]), actual)
                response = self.request_for(route)
                self.assertEqual(response.status_code, route["success"], response.text)

    def test_strategy_definitions_return_complete_strategies_for_one_event(self):
        everything = self.client.get("/api/strategies/_definitions").json()
        orders = self.client.get("/api/strategies/_definitions", params={"event": "order"}).json()
        self.assertTrue(orders and all(item["event"] == "order" for item in orders))
        self.assertEqual(orders, [item for item in everything if item["event"] == "order"])
        self.assertIn("condition", orders[0])
        self.assertEqual(self.client.get("/api/strategies/_definitions", params={"event": "login"}).json(),
                         [item for item in everything if item["event"] == "login"])

    def test_contract_error_statuses_have_real_error_envelopes(self):
        def call(method, path, expected, **kwargs):
            response = self.client.request(method, path, **kwargs)
            self.assertEqual(response.status_code, expected, response.text)
            self.assertIn("error", response.json())
            if expected == 422:
                self.assertTrue(response.json()["issues"])

        # 404: resource lookup, update, delete and log families.
        # 404：资源查询、更新、删除与日志路由。
        for method, path in [
            ("GET", "/api/variables/missing"), ("PUT", "/api/variables/missing"),
            ("DELETE", "/api/variables/missing"), ("GET", "/api/variables/missing/log"),
            ("GET", "/api/strategies/missing"), ("PUT", "/api/strategies/missing"),
            ("DELETE", "/api/strategies/missing"), ("PUT", "/api/strategies/missing/status"),
            ("PUT", "/api/strategies/missing/priority"), ("GET", "/api/strategies/missing/log"),
            ("GET", "/api/trace/events/missing"),
        ]:
            call(method, path, 404, json={} if method in {"PUT", "DELETE"} else None)

        # 409: duplicate codes, referenced/online deletion and invalid transitions.
        # 409：编码重复、引用或在线状态删除、非法状态流转。
        call("POST", "/api/variables", 409, json=self.variable)
        reference = {
            "version": 1, "code": "contract_reference", "name": "引用契约变量", "description": "", "kind": "expression",
            "spec": {"event": "order", "expression": "order_count_30d.value * 1.0", "outputType": "number",
                     "onError": {"mode": "fail"},
                     "tests": [{"inputs": {"order_count_30d.value": 2}, "expected": 2}]},
        }
        self.assertEqual(self.client.post("/api/variables", json=reference).status_code, 201)
        call("DELETE", "/api/variables/order_count_30d", 409)
        call("POST", "/api/strategies", 409, json=self.strategy)
        call("DELETE", "/api/strategies/high_value_order", 409)
        call("PUT", "/api/strategies/contract_strategy/status", 409, json={"status": "offline"})

        # 422: request-shape and business validation on applicable routes.
        # 422：适用路由的请求形状与业务校验。
        call("GET", "/api/variables", 422, params={"page": 0})
        call("GET", "/api/variables/contract_variable/log", 422, params={"page": 0})
        call("GET", "/api/strategies/contract_strategy/log", 422, params={"pageSize": 0})
        call("POST", "/api/variables", 422, json={})
        call("PUT", "/api/variables/contract_variable", 422, json={})
        call("POST", "/api/variables/_script-tests", 422, json={"definition": {}})
        call("GET", "/api/strategies", 422, params={"page": 0})
        call("POST", "/api/strategies", 422, json={})
        call("PUT", "/api/strategies/contract_strategy", 422, json={})
        call("PUT", "/api/strategies/contract_strategy/priority", 422, json={"priority": 0})
        call("POST", "/api/simulation", 422, json={"eventCode": "unknown", "eventRecord": {}})
        call("GET", "/api/trace/events", 422, params={"from": "bad", "to": "bad"})

        # Status validation and engine unavailability are explicit contract errors.
        # 状态校验与引擎不可用是契约声明的错误分支。
        with patch.object(self.service.gate, "validate_set", return_value=[issue("type", ["strategies", 0, "condition"], expected="object")]):
            call("PUT", "/api/strategies/contract_strategy/status", 422, json={"status": "online"})

    def test_every_demo_route_exists_and_returns_its_success_status(self):
        # Demo host routes have an independent contract and request fixtures;
        # they must not inflate the SDK's 21-route DecisionClient contract.
        # Demo 宿主路由使用独立契约与请求样例，不扩充 SDK 的 21 条客户端契约。
        self.assertEqual(len(ROUTES), 21)
        self.assertEqual(len(DEMO_ROUTES), 12)
        actual = {(method, route.path) for route in self.app_module.app.routes
                  for method in getattr(route, "methods", ())}
        field = {"code": "contract_field", "label": "契约字段", "dataType": "string"}
        event = {"code": "contract_event", "label": "契约事件", "fields": ["user"]}
        requests = {
            "host.fields.list": ("GET", None, None),
            "host.fields.create": ("POST", field, None),
            "host.fields.get": ("GET", None, None),
            "host.fields.update": ("PUT", {**field, "label": "更新字段"}, None),
            "host.fields.delete": ("DELETE", None, None),
            "host.events.list": ("GET", None, None),
            "host.events.create": ("POST", event, None),
            "host.events.get": ("GET", None, None),
            "host.events.update": ("PUT", {**event, "label": "更新事件"}, None),
            "host.events.delete": ("DELETE", None, None),
            "demo.ingest": ("POST", {"eventCode": "order", "eventRecord": {"user": "contract", "amount": 10,
                "channel": "web", "region": "beijing", "createdAt": "2026-12-22T10:00:00Z"},
                "decidedAt": "2026-12-22T10:00:00Z"}, None),
            "strategies.hits": ("GET", None, None),
        }
        for route in DEMO_ROUTES:
            with self.subTest(route=route["name"]):
                name = route["name"]
                code = "contract_strategy" if name == "strategies.hits" else (
                    "contract_field" if name.startswith("host.fields.") else "contract_event")
                path = "/api" + route["path"].replace("{code}", code)
                self.assertIn((route["method"], "/api" + route["path"]), actual)
                method, body, params = requests[name]
                kwargs = {"json": body} if body is not None else {}
                response = self.client.request(method, path, **kwargs)
                self.assertEqual(response.status_code, route["success"], response.text)
                if name == "host.fields.create":
                    self.assertEqual(response.json(), field)
                if name == "host.events.list":
                    self.assertEqual(response.json()["total"], 2)
                    self.assertEqual(set(response.json()["items"][0]), {"code", "label", "fields"})
                if name == "demo.ingest":
                    self.assertEqual(response.json()["result"]["decidedAt"], "2026-12-22T10:00:00.000Z")
                if name == "strategies.hits":
                    self.assertEqual(set(response.json()), {"items", "total", "page", "pageSize"})

    def test_demo_contract_errors_have_real_error_envelopes(self):
        cases = [
            ("GET", "/api/host/fields/missing", 404, None),
            ("DELETE", "/api/host/fields/missing", 404, None),
            ("DELETE", "/api/host/fields/amount", 409, None),
            ("POST", "/api/host/fields", 422, {}),
            ("PUT", "/api/host/fields/amount", 422, {"code": "amount", "label": "金额", "dataType": "string"}),
            ("GET", "/api/host/events/missing", 404, None),
            ("DELETE", "/api/host/events/missing", 404, None),
            ("DELETE", "/api/host/events/order", 409, None),
            ("POST", "/api/host/events", 422, {}),
            ("PUT", "/api/host/events/order", 422, {"code": "order", "label": "下单", "fields": ["user"]}),
            ("POST", "/api/demo/ingest", 422, {"eventCode": "order", "eventRecord": {}, "snapshotVariables": {}}),
            ("GET", "/api/strategies/missing/hits", 404, None),
            ("GET", "/api/strategies/contract_strategy/hits?page=0", 422, None),
        ]
        for method, path, status, body in cases:
            with self.subTest(method=method, path=path):
                response = self.client.request(method, path, json=body) if body is not None else self.client.request(method, path)
                self.assertEqual(response.status_code, status, response.text)
                self.assertIn("error", response.json())
                if status == 422:
                    self.assertTrue(response.json()["issues"])
        # 409: a variable definition changes while ingest computes its snapshots.
        # 409：实时接入计算快照期间变量定义被修改。
        original = protocol.write_timeout
        def concurrent_write_then(deadline):
            changed = {**self.disposable_variable, "name": "接入期间改名"}
            with self.service.store.write() as conn:
                conn.execute("UPDATE variables SET definition=? WHERE code=?",
                             (json.dumps(changed, ensure_ascii=False), changed["code"]))
            return original(deadline)
        record = {"user": "contract", "amount": 10, "channel": "web", "region": "beijing", "createdAt": "2026-12-22T10:00:00Z"}
        with writes_through(concurrent_write_then):
            response = self.client.post("/api/demo/ingest", json={"eventCode": "order", "eventRecord": record})
        self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(response.json()["issues"][0]["code"], "staleData")
        declared = {(route["name"], status) for route in DEMO_ROUTES for status in route["errors"]}
        represented = {
            "host.fields.list": {422}, "host.fields.create": {409, 422}, "host.fields.get": {404},
            "host.fields.update": {404, 409, 422}, "host.fields.delete": {404, 409},
            "host.events.list": {422}, "host.events.create": {409, 422}, "host.events.get": {404},
            "host.events.update": {404, 409, 422}, "host.events.delete": {404, 409},
            "demo.ingest": {409, 422}, "strategies.hits": {404, 422},
        }
        self.assertEqual(declared, {(name, status) for name, statuses in represented.items() for status in statuses})

    def test_writes_return_409_stale_data_when_data_changes_during_validation(self):
        # One real concurrent write lands between the validated snapshot and the write transaction.
        # 在已校验的快照与写事务之间插入一次真实并发写入。
        original = protocol.write_timeout
        writes = iter(range(1, 100))
        def concurrent_write_then(deadline):
            changed = {**self.disposable_variable, "name": f"并发改名 {next(writes)}"}
            with self.service.store.write() as conn:
                conn.execute("UPDATE variables SET definition=? WHERE code=?",
                             (json.dumps(changed, ensure_ascii=False), changed["code"]))
            return original(deadline)
        cases = [
            ("PUT", "/api/variables/contract_variable", {**self.variable, "name": "改名"}),
            ("PUT", "/api/strategies/contract_strategy", {**self.strategy, "name": "改名"}),
            ("PUT", "/api/strategies/contract_strategy/priority", {"priority": 77}),
            ("PUT", "/api/host/fields/region", {"code": "region", "label": "地区（改）", "dataType": "string"}),
            ("PUT", "/api/host/events/login", {"code": "login", "label": "登录（改）",
                                               "fields": ["user", "channel", "region", "active", "createdAt"]}),
        ]
        for method, path, body in cases:
            with self.subTest(path=path), writes_through(concurrent_write_then):
                response = self.client.request(method, path, json=body)
                self.assertEqual(response.status_code, 409, response.text)
                self.assertEqual(response.json()["issues"][0]["code"], "staleData")
    def test_strategy_issues_are_relative_to_the_written_strategy(self):
        # Write routes report issues relative to the body; other strategies' issues would be ['affected', code, ...].
        # 写接口的问题路径相对请求体；其他策略的问题为 ['affected', 编码, ...]。
        others = [item for item in self.client.get("/api/strategies/_definitions", params={"event": "order"}).json()
                  if item["code"] != "contract_strategy"]
        self.assertTrue(others)
        broken = {**self.strategy, "outputs": {**self.strategy["outputs"], "decision": "NOT_A_LEVEL"}}
        for method, path, body in [("PUT", "/api/strategies/contract_strategy", broken),
                                   ("POST", "/api/strategies", {**broken, "code": "contract_broken"})]:
            with self.subTest(method=method):
                response = self.client.request(method, path, json=body)
                self.assertEqual(response.status_code, 422, response.text)
                decision_issues = [item for item in response.json()["issues"] if item["path"][-1:] == ["decision"]]
                self.assertTrue(decision_issues, response.text)
                self.assertEqual([item["path"] for item in decision_issues], [["outputs", "decision"]], response.text)
    def test_all_contract_error_lists_are_represented_by_error_cases(self):
        # Guard against silently omitting a newly declared contract status.
        # 防止测试集悄悄遗漏新声明的契约状态。
        declared = {(route["name"], status) for route in ROUTES for status in route["errors"]}
        represented = {
            "catalog": set(), "variables.list": {422}, "variables.definitions": set(),
            "variables.create": {409, 422}, "variables.get": {404}, "variables.update": {404, 409, 422},
            "variables.delete": {404, 409}, "variables.scriptTests": {422}, "variables.log": {404, 422},
            "strategies.list": {422}, "strategies.create": {409, 422}, "strategies.get": {404}, "strategies.definitions": set(),
            "strategies.update": {404, 409, 422}, "strategies.status": {404, 409, 422},
            "strategies.priority": {404, 409, 422}, "strategies.delete": {404, 409}, "strategies.log": {404, 422}, "simulation": {422},
            "trace.events": {422}, "trace.detail": {404},
        }
        self.assertEqual(declared, {(name, status) for name, statuses in represented.items() for status in statuses})


if __name__ == "__main__":
    unittest.main()
