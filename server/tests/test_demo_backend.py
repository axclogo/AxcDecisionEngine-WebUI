import asyncio
import copy
import importlib
import json
import os
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from fastapi.testclient import TestClient

from server.demo_runtime import DemoRuntime
from server.service import APIProblem, DecisionService
from server.store import Store

FIXED_TIME = "2026-12-22T10:00:00.000Z"


def order_record(amount=10, user="demo-user"):
    return {"user": user, "amount": amount, "channel": "web", "region": "beijing",
            "createdAt": FIXED_TIME}


def ingest_body(**changes):
    body = {"eventCode": "order", "eventRecord": order_record(), "decidedAt": FIXED_TIME}
    body.update(changes)
    return body


def count_strategy(code="demo_count_hit", threshold=2):
    return {
        "code": code, "name": "实时计数策略", "description": "", "event": "order", "status": "online",
        "priority": 20, "mode": "normal", "condition": {"combinator": "and", "not": False, "rules": [
            {"field": "order_count_30d", "operator": ">=", "value": threshold}]},
        "plugin": None, "outputs": {"labels": ["counted"], "decision": "PASS", "interrupt": False},
        "branches": None, "else": None, "frequency": None, "pluginCall": None,
    }


class HostCatalogTest(unittest.TestCase):
    def setUp(self):
        self.service = DecisionService(Store(":memory:"))
        self.addCleanup(self.service.store.close)
        self.service.initialize()

    def test_field_crud_uses_separate_code_and_definition(self):
        created = self.service.create_host_field({"code": "score", "label": "评分", "dataType": "number"})
        self.assertEqual(created, {"code": "score", "label": "评分", "dataType": "number"})
        self.assertEqual(self.service.get_host_field("score"), created)
        self.assertIn(created, self.service.list_host_fields()["items"])
        updated = self.service.update_host_field("score", {"code": "score", "label": "新评分", "dataType": "number"})
        self.assertEqual(updated["label"], "新评分")
        self.assertEqual(self.service.host["fields"]["score"]["label"], "新评分")
        self.service.delete_host_field("score")
        self.assertNotIn("score", self.service.host["fields"])
        with self.assertRaises(APIProblem) as raised:
            self.service.get_host_field("score")
        self.assertEqual(raised.exception.status, 404)

    def test_field_duplicate_invalid_type_and_locked_code_do_not_save(self):
        with self.assertRaises(APIProblem) as raised:
            self.service.create_host_field({"code": "amount", "label": "重复", "dataType": "number"})
        self.assertEqual(raised.exception.status, 409)
        before = copy.deepcopy(self.service.host["fields"]["amount"])
        invalid = [
            ("update", {"code": "amount", "label": "金额", "dataType": "string"}),
            ("create", {"code": "bad_field", "label": "坏字段", "dataType": "bogus"}),
            ("update", {"code": "renamed", "label": "金额", "dataType": "number"}),
        ]
        for operation, body in invalid:
            with self.subTest(operation=operation, body=body):
                with self.assertRaises(APIProblem) as raised:
                    if operation == "update":
                        self.service.update_host_field("amount", body)
                    else:
                        self.service.create_host_field(body)
                self.assertEqual(raised.exception.status, 422)
                self.assertTrue(raised.exception.response_issues)
                self.assertEqual(self.service.host["fields"]["amount"], before)

    def test_referenced_field_and_event_deletion_returns_409(self):
        for method, code in [(self.service.delete_host_field, "amount"),
                             (self.service.delete_host_event, "order")]:
            with self.subTest(code=code):
                with self.assertRaises(APIProblem) as raised:
                    method(code)
                self.assertEqual(raised.exception.status, 409)
        self.assertIn("amount", self.service.host["fields"])
        self.assertIn("order", self.service.host["events"])

    def test_event_field_changes_validate_existing_definitions_before_save(self):
        before = copy.deepcopy(self.service.host["events"]["order"])
        bad = {"code": "order", "label": "下单", "fields": ["user", "region"]}
        with self.assertRaises(APIProblem) as raised:
            self.service.update_host_event("order", bad)
        self.assertEqual(raised.exception.status, 422)
        self.assertEqual(self.service.host["events"]["order"], before)
        with self.assertRaises(APIProblem) as raised:
            self.service.create_host_event({"code": "bad_event", "label": "坏事件", "fields": ["missing"]})
        self.assertEqual(raised.exception.status, 422)

    def test_event_crud_and_list_envelope(self):
        body = {"code": "checkout", "label": "结账", "fields": ["user", "amount"]}
        self.assertEqual(self.service.create_host_event(body), body)
        self.assertEqual(self.service.get_host_event("checkout"), body)
        self.assertEqual(self.service.list_host_events(), {
            "items": [{"code": "order", "label": "下单", "fields": ["user", "amount", "channel", "region", "createdAt"]},
                      {"code": "login", "label": "登录", "fields": ["user", "channel", "region", "active", "createdAt"]},
                      {"code": "checkout", "label": "结账", "fields": ["user", "amount"]}],
            "total": 3,
        })
        updated = {"code": "checkout", "label": "结账", "fields": ["user"]}
        self.assertEqual(self.service.update_host_event("checkout", updated), updated)
        self.service.delete_host_event("checkout")
        self.assertNotIn("checkout", self.service.host["events"])

    def test_legacy_database_upgrade_preserves_seed_and_edits(self):
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "legacy.sqlite3")
            store = Store(path)
            initial = DecisionService(store)
            initial.initialize()
            with store.write() as conn:
                conn.execute("UPDATE host_fields SET definition=? WHERE code='amount'", (json.dumps(
                    {"label": "旧库已编辑金额", "dataType": "number"}),))
                conn.execute("DELETE FROM host_fields WHERE code='user'")
                conn.execute("DROP TABLE host_events")
                conn.execute("DELETE FROM metadata WHERE key='host_catalog_seeded'")
            upgraded = DecisionService(store)
            upgraded.initialize()
            self.assertEqual(upgraded.host["fields"]["amount"]["label"], "旧库已编辑金额")
            self.assertIn("user", upgraded.host["fields"])
            self.assertEqual(len(upgraded.store.list_host_fields()), 7)
            self.assertEqual(len(upgraded.store.list_host_events()), 2)
            store.close()

    def test_catalog_reads_database_not_fixture_after_initialization(self):
        from pathlib import Path
        self.service.update_host_field("region", {"code": "region", "label": "数据库地区", "dataType": "string"})
        original = Path.read_text

        def guarded(path, *args, **kwargs):
            if path.name == "host.json":
                raise AssertionError("host fixture must not be read")
            return original(path, *args, **kwargs)

        with patch.object(Path, "read_text", guarded):
            reopened = DecisionService(self.service.store)
        self.assertEqual(reopened.host["fields"]["region"]["label"], "数据库地区")

    def test_deleted_unreferenced_catalog_entries_stay_deleted_after_restart(self):
        self.service.create_host_field({"code": "temporary", "label": "临时", "dataType": "string"})
        self.service.create_host_event({"code": "temporary_event", "label": "临时事件", "fields": ["user"]})
        self.service.delete_host_field("temporary")
        self.service.delete_host_event("temporary_event")
        restarted = DecisionService(self.service.store)
        restarted.initialize()
        self.assertNotIn("temporary", restarted.host["fields"])
        self.assertNotIn("temporary_event", restarted.host["events"])
        self.assertEqual(restarted.list_host_fields()["total"], 7)
        self.assertEqual(restarted.list_host_events()["total"], 2)


class DemoRuntimeTest(unittest.TestCase):
    def setUp(self):
        self.service = DecisionService(Store(":memory:"))
        self.addCleanup(self.service.store.close)
        self.service.initialize()

    def test_realtime_rejects_client_snapshot_and_bad_time(self):
        for body, path in [(ingest_body(snapshotVariables={}), "snapshotVariables"),
                           (ingest_body(decidedAt="2026-12-22"), "decidedAt"),
                           (ingest_body(eventCode="missing"), "eventCode")]:
            with self.subTest(body=body):
                with self.assertRaises(APIProblem) as raised:
                    self.service.ingest_demo(body)
                self.assertEqual(raised.exception.status, 422)
                self.assertIn([path], [item["path"] for item in raised.exception.response_issues])
        self.assertEqual(self.service.store.demo_states(), {})

    def test_real_engine_uses_accumulated_count_and_persists_trace(self):
        self.service.create_strategy(count_strategy())
        self.service.set_status("demo_count_hit", "online")
        first = self.service.ingest_demo(ingest_body())
        first_hit = next(item for item in first["result"]["strategies"] if item["code"] == "demo_count_hit")
        self.assertEqual(first_hit["conclusion"], "miss")
        second = self.service.ingest_demo(ingest_body(decidedAt="2026-12-22T10:01:00.000Z"))
        self.assertTrue(second["result"]["hit"])
        self.assertEqual(second["result"]["decision"], "PASS")
        self.assertEqual(second["eventId"], self.service.trace_detail(second["eventId"])["eventId"])
        state = self.service.store.demo_states()["order_count_30d"]
        self.assertEqual(len(state["groups"]["{'user': 'demo-user'}"]["entries"]), 2)
        hits = self.service.strategy_hits("demo_count_hit", 1, 20)
        self.assertEqual(hits["total"], 1)
        self.assertEqual(hits["items"][0]["eventId"], second["eventId"])
        self.assertEqual(hits["items"][0]["decision"], "PASS")
        self.assertEqual(hits["items"][0]["conclusion"], "hit")
        self.assertEqual(hits["items"][0]["outputs"]["labels"], ["counted"])

    def test_lookup_snapshot_is_a_real_fixed_provider_value(self):
        strategy = count_strategy("demo_lookup_hit")
        strategy["condition"]["rules"] = [{"field": "risk_score", "operator": "=", "value": 88}]
        self.service.create_strategy(strategy)
        self.service.set_status("demo_lookup_hit", "online")
        detail = self.service.ingest_demo(ingest_body())
        self.assertTrue(detail["result"]["hit"])

    def test_trend_snapshot_has_simple_series_and_current_value(self):
        definition = next(item for item in self.service.store.variable_definitions() if item["code"] == "order_amount_half")
        state = {}
        self.service.demo_runtime._advance(definition, state, "order", order_record(amount=1680), FIXED_TIME)
        sample = self.service.demo_runtime._snapshot_value(
            definition, state, {"definitionHash": "test-hash"}, order_record(amount=1680), FIXED_TIME)
        self.assertEqual(sample["series"], [0] * 29 + [1680])
        self.assertEqual(sample["definitionHash"], "test-hash")
        self.assertTrue(sample["includesCurrent"])

    def test_sum_and_count_state_is_scoped_by_group_and_time(self):
        definition = {
            "version": 1, "code": "amount_sum", "name": "金额和", "description": "", "kind": "aggregate",
            "spec": {"events": ["order"], "precondition": None, "groupBy": ["user"], "function": "sum",
                     "target": "amount", "window": {"type": "near", "count": 1, "unit": "hour"}, "maxLag": None},
        }
        state = {}
        runtime = self.service.demo_runtime
        runtime._advance(definition, state, "order", order_record(10), FIXED_TIME)
        runtime._advance(definition, state, "order", order_record(20), "2026-12-22T10:30:00.000Z")
        runtime._advance(definition, state, "order", order_record(100, "other"), "2026-12-22T10:30:00.000Z")
        sample = runtime._snapshot_value(definition, state, {"definitionHash": "h"},
                                         order_record(20), "2026-12-22T10:30:00.000Z")
        self.assertEqual(sample["value"], 30)
        expired = runtime._snapshot_value(definition, state, {"definitionHash": "h"},
                                          order_record(20), "2026-12-22T12:30:00.000Z")
        self.assertEqual(expired["value"], 0)

    def test_include_draft_promotes_to_trial_and_records_trial_hit(self):
        strategy = count_strategy("demo_draft_hit")
        strategy["condition"]["rules"] = [{"field": "amount", "operator": ">=", "value": 1000}]
        strategy["priority"] = 1
        strategy["outputs"] = {"labels": ["draft"], "decision": "PENDING", "interrupt": True}
        self.service.create_strategy(strategy)
        detail = self.service.ingest_demo(ingest_body(includeDraft=True, eventRecord=order_record(1680)))
        hit = next(item for item in detail["result"]["strategies"] if item["code"] == "demo_draft_hit")
        self.assertEqual(hit["status"], "trial")
        self.assertEqual(hit["conclusion"], "trialHit")
        self.assertEqual(self.service.strategy_hits("demo_draft_hit", 1, 20)["total"], 1)
        self.assertEqual(self.service.get_strategy("demo_draft_hit")["strategy"]["status"], "draft")

    def test_variable_update_and_delete_invalidate_only_their_state(self):
        self.service.ingest_demo(ingest_body())
        states = self.service.store.demo_states()
        self.assertIn("order_count_30d", states)
        definition = copy.deepcopy(next(item for item in self.service.store.variable_definitions()
                                        if item["code"] == "order_count_30d"))
        definition["name"] = "更新后的计数"
        self.service.update_variable("order_count_30d", definition)
        self.assertNotIn("order_count_30d", self.service.store.demo_states())
        self.assertIn("risk_score", self.service.store.demo_states())
        with self.service.store.connection() as conn:
            conn.execute("INSERT INTO demo_variable_state(code,state,updated_at) VALUES ('order_count_30d','{}','now')")
        self.service.delete_variable("order_count_30d")
        self.assertNotIn("order_count_30d", self.service.store.demo_states())

    def test_catalog_changes_invalidate_state_but_keep_historical_traces(self):
        detail = self.service.ingest_demo(ingest_body())
        self.assertTrue(self.service.store.demo_states())
        self.service.update_host_field("region", {"code": "region", "label": "新地区", "dataType": "string"})
        self.assertEqual(self.service.store.demo_states(), {})
        self.assertEqual(self.service.trace_detail(detail["eventId"])["eventId"], detail["eventId"])
        self.service.ingest_demo(ingest_body())
        self.service.create_host_event({"code": "temporary_event", "label": "临时", "fields": ["user"]})
        self.assertEqual(self.service.store.demo_states(), {})
        self.service.ingest_demo(ingest_body())
        self.service.delete_host_event("temporary_event")
        self.assertEqual(self.service.store.demo_states(), {})

    def test_failed_engine_does_not_advance_state_or_trace(self):
        before = self.service.store.demo_states()
        with patch("server.service.get_engine", side_effect=RuntimeError("engine failed")):
            with self.assertRaises(RuntimeError):
                self.service.ingest_demo(ingest_body())
        self.assertEqual(self.service.store.demo_states(), before)
        with self.service.store.connection() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM events").fetchone()[0], 0)

    def test_concurrent_ingests_do_not_lose_state_updates(self):
        def run(index):
            return self.service.ingest_demo(ingest_body(eventRecord=order_record(user=f"user-{index}")))
        with ThreadPoolExecutor(max_workers=5) as pool:
            details = list(pool.map(run, range(5)))
        self.assertEqual(len({item["eventId"] for item in details}), 5)
        groups = self.service.store.demo_states()["order_count_30d"]["groups"]
        self.assertEqual(len(groups), 5)
        self.assertTrue(all(len(group["entries"]) == 1 for group in groups.values()))

    def test_hits_pagination_skips_non_hits_and_uses_final_event_decision(self):
        self.service.create_strategy(count_strategy())
        self.service.set_status("demo_count_hit", "online")
        self.service.ingest_demo(ingest_body())
        second = self.service.ingest_demo(ingest_body(decidedAt="2026-12-22T10:01:00.000Z"))
        page = self.service.strategy_hits("demo_count_hit", 1, 1)
        self.assertEqual((page["total"], page["page"], page["pageSize"]), (1, 1, 1))
        self.assertEqual(self.service.strategy_hits("demo_count_hit", 2, 1)["items"], [])
        # A synthetic persisted trace verifies projection semantics independently
        # of engine output conventions; decision comes from the event, outputs do not.
        # 合成回溯独立验证投影语义：decision 来自事件，而非策略输出。
        detail = copy.deepcopy(self.service.trace_detail(second["eventId"]))
        detail["eventId"] = "sim-projection"
        detail["result"]["eventId"] = "sim-projection"
        detail["result"]["decision"] = "REJECT"
        strategy = next(item for item in detail["result"]["strategies"] if item["code"] == "demo_count_hit")
        strategy["outputs"]["decision"] = "PASS"
        self.service.store.add_event(detail)
        hits = self.service.strategy_hits("demo_count_hit", 1, 20)
        self.assertEqual(hits["total"], 2)
        self.assertEqual(hits["items"][0]["decision"], "REJECT")
        self.assertEqual(hits["items"][0]["outputs"]["decision"], "PASS")
        with self.assertRaises(APIProblem) as raised:
            self.service.strategy_hits("missing", 1, 20)
        self.assertEqual(raised.exception.status, 404)


class DemoHTTPTest(unittest.TestCase):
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
        self.addCleanup(self.service.store.close)
        self.service.initialize()
        self.service_patch = patch.object(self.app_module, "service", self.service)
        self.service_patch.start()
        self.client = TestClient(self.app_module.app, raise_server_exceptions=False)
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)
        self.addCleanup(self.service_patch.stop)

    def test_host_catalog_http_crud_and_envelopes(self):
        created = self.client.post("/api/host/fields", json={"code": "score", "label": "评分", "dataType": "number"})
        self.assertEqual(created.status_code, 201, created.text)
        self.assertEqual(created.json(), {"code": "score", "label": "评分", "dataType": "number"})
        self.assertEqual(self.client.get("/api/host/fields/score").json(), created.json())
        self.assertEqual(self.client.get("/api/host/fields").json()["total"], 8)
        updated = self.client.put("/api/host/fields/score", json={"code": "score", "label": "新评分", "dataType": "number"})
        self.assertEqual(updated.status_code, 200, updated.text)
        duplicate = self.client.post("/api/host/fields", json=created.json())
        self.assertEqual(duplicate.status_code, 409)
        invalid = self.client.put("/api/host/fields/amount", json={"code": "amount", "label": "金额", "dataType": "string"})
        self.assertEqual(invalid.status_code, 422)
        self.assertTrue(invalid.json()["issues"])
        self.assertEqual(self.client.delete("/api/host/fields/amount").status_code, 409)
        self.assertEqual(self.client.delete("/api/host/fields/score").status_code, 204)
        self.assertEqual(self.client.get("/api/host/fields/score").status_code, 404)

    def test_host_event_http_crud_and_envelopes(self):
        body = {"code": "checkout", "label": "结账", "fields": ["user"]}
        self.assertEqual(self.client.post("/api/host/events", json=body).status_code, 201)
        listed = self.client.get("/api/host/events").json()
        self.assertEqual(listed["total"], 3)
        self.assertIn(body, listed["items"])
        self.assertEqual(self.client.get("/api/host/events/checkout").json(), body)
        self.assertEqual(self.client.put("/api/host/events/checkout", json=body).status_code, 200)
        self.assertEqual(self.client.delete("/api/host/events/checkout").status_code, 204)
        self.assertEqual(self.client.delete("/api/host/events/order").status_code, 409)
        bad = self.client.put("/api/host/events/order", json={"code": "order", "label": "下单", "fields": ["user"]})
        self.assertEqual(bad.status_code, 422)
        self.assertTrue(bad.json()["issues"])

    def test_ingest_http_trace_and_hits(self):
        self.service.create_strategy(count_strategy())
        self.service.set_status("demo_count_hit", "online")
        first = self.client.post("/api/demo/ingest", json=ingest_body())
        self.assertEqual(first.status_code, 200, first.text)
        second = self.client.post("/api/demo/ingest", json=ingest_body(decidedAt="2026-12-22T10:01:00Z"))
        self.assertEqual(second.status_code, 200, second.text)
        detail = second.json()
        self.assertEqual(detail["result"]["decidedAt"], "2026-12-22T10:01:00.000Z")
        self.assertEqual(self.client.get(f"/api/trace/events/{detail['eventId']}").json(), detail)
        hits = self.client.get("/api/strategies/demo_count_hit/hits", params={"page": 1, "pageSize": 1})
        self.assertEqual(hits.status_code, 200, hits.text)
        self.assertEqual(hits.json(), {"items": [{
            "eventId": detail["eventId"], "eventCode": "order", "decidedAt": detail["result"]["decidedAt"],
            "decision": "PASS", "conclusion": "hit", "branch": None,
            "outputs": {"labels": ["counted"], "decision": "PASS", "interrupt": False},
        }], "total": 1, "page": 1, "pageSize": 1})
        self.assertEqual(self.client.get("/api/strategies/missing/hits").status_code, 404)
        self.assertEqual(self.client.get("/api/strategies/demo_count_hit/hits?page=0").status_code, 422)
        rejected = self.client.post("/api/demo/ingest", json=ingest_body(snapshotVariables={}))
        self.assertEqual(rejected.status_code, 422)
        self.assertEqual(rejected.json()["issues"][0]["path"], ["snapshotVariables"])

    def test_ingest_disconnect_cancels_without_state_or_trace(self):
        started, finished = threading.Event(), threading.Event()
        original = DemoRuntime._advance

        def slow(*args, **kwargs):
            started.set()
            try:
                time.sleep(0.15)
                return original(*args, **kwargs)
            finally:
                finished.set()

        async def invoke():
            disconnected = asyncio.Event()
            payload = json.dumps(ingest_body()).encode()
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
                "scheme": "http", "path": "/api/demo/ingest", "raw_path": b"/api/demo/ingest",
                "query_string": b"", "root_path": "", "headers": [(b"content-type", b"application/json"),
                (b"content-length", str(len(payload)).encode())], "client": ("127.0.0.1", 1234), "server": ("testserver", 80),
            }
            task = asyncio.create_task(self.app_module.app(scope, receive, send))
            self.assertTrue(await asyncio.to_thread(started.wait, 2))
            disconnected.set()
            before = time.monotonic()
            await asyncio.wait_for(task, timeout=2.2)
            return time.monotonic() - before

        with patch.object(DemoRuntime, "_advance", slow):
            elapsed = asyncio.run(invoke())
        self.assertLessEqual(elapsed, 2.25)
        self.assertTrue(finished.is_set())
        self.assertEqual(self.service.store.demo_states(), {})
        with self.service.store.connection() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM events").fetchone()[0], 0)
        self.assertEqual(self.client.get("/api/catalog").status_code, 200)


if __name__ == "__main__":
    unittest.main()
