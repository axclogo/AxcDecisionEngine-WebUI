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
from server.protocol import APIProblem
from server.service import DecisionService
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
        self.service.initialize()
        self.addCleanup(self.service.store.close)

    def test_field_crud_uses_separate_code_and_definition(self):
        created = self.service.catalog.create("fields", {"code": "score", "label": "评分", "dataType": "number"})
        self.assertEqual(created, {"code": "score", "label": "评分", "dataType": "number"})
        self.assertEqual(self.service.catalog.entry("fields", "score"), created)
        self.assertIn(created, self.service.catalog.list("fields")["items"])
        updated = self.service.catalog.update("fields", "score", {"code": "score", "label": "新评分", "dataType": "number"})
        self.assertEqual(updated["label"], "新评分")
        self.assertEqual(self.service.state.host["fields"]["score"]["label"], "新评分")
        self.service.catalog.delete("fields", "score")
        self.assertNotIn("score", self.service.state.host["fields"])
        with self.assertRaises(APIProblem) as raised:
            self.service.catalog.entry("fields", "score")
        self.assertEqual(raised.exception.status, 404)

    def test_field_duplicate_invalid_type_and_locked_code_do_not_save(self):
        with self.assertRaises(APIProblem) as raised:
            self.service.catalog.create("fields", {"code": "amount", "label": "重复", "dataType": "number"})
        self.assertEqual(raised.exception.status, 409)
        before = copy.deepcopy(self.service.state.host["fields"]["amount"])
        invalid = [
            ("update", {"code": "amount", "label": "金额", "dataType": "string"}),
            ("create", {"code": "bad_field", "label": "坏字段", "dataType": "bogus"}),
            ("update", {"code": "renamed", "label": "金额", "dataType": "number"}),
        ]
        for operation, body in invalid:
            with self.subTest(operation=operation, body=body):
                with self.assertRaises(APIProblem) as raised:
                    if operation == "update":
                        self.service.catalog.update("fields", "amount", body)
                    else:
                        self.service.catalog.create("fields", body)
                self.assertEqual(raised.exception.status, 422)
                self.assertTrue(raised.exception.response_issues)
                self.assertEqual(self.service.state.host["fields"]["amount"], before)

    def test_referenced_field_and_event_deletion_returns_409(self):
        for method, code in [((lambda code, *rest: self.service.catalog.delete("fields", code, *rest)), "amount"),
                             ((lambda code, *rest: self.service.catalog.delete("events", code, *rest)), "order")]:
            with self.subTest(code=code):
                with self.assertRaises(APIProblem) as raised:
                    method(code)
                self.assertEqual(raised.exception.status, 409)
        self.assertIn("amount", self.service.state.host["fields"])
        self.assertIn("order", self.service.state.host["events"])

    def test_event_field_changes_validate_existing_definitions_before_save(self):
        before = copy.deepcopy(self.service.state.host["events"]["order"])
        bad = {"code": "order", "label": "下单", "fields": ["user", "region"]}
        with self.assertRaises(APIProblem) as raised:
            self.service.catalog.update("events", "order", bad)
        self.assertEqual(raised.exception.status, 422)
        self.assertEqual(self.service.state.host["events"]["order"], before)
        with self.assertRaises(APIProblem) as raised:
            self.service.catalog.create("events", {"code": "bad_event", "label": "坏事件", "fields": ["missing"]})
        self.assertEqual(raised.exception.status, 422)

    def test_event_crud_and_list_envelope(self):
        body = {"code": "checkout", "label": "结账", "fields": ["user", "amount"]}
        self.assertEqual(self.service.catalog.create("events", body), body)
        self.assertEqual(self.service.catalog.entry("events", "checkout"), body)
        self.assertEqual(self.service.catalog.list("events"), {
            "items": [{"code": "order", "label": "下单", "fields": ["user", "amount", "channel", "region", "createdAt"]},
                      {"code": "login", "label": "登录", "fields": ["user", "channel", "region", "active", "createdAt"]},
                      {"code": "checkout", "label": "结账", "fields": ["user", "amount"]}],
            "total": 3,
        })
        updated = {"code": "checkout", "label": "结账", "fields": ["user"]}
        self.assertEqual(self.service.catalog.update("events", "checkout", updated), updated)
        self.service.catalog.delete("events", "checkout")
        self.assertNotIn("checkout", self.service.state.host["events"])

    def test_catalog_reads_database_not_fixture_after_initialization(self):
        from pathlib import Path
        self.service.catalog.update("fields", "region", {"code": "region", "label": "数据库地区", "dataType": "string"})
        original = Path.read_text

        def guarded(path, *args, **kwargs):
            if path.name == "host.json":
                raise AssertionError("host fixture must not be read")
            return original(path, *args, **kwargs)

        with patch.object(Path, "read_text", guarded):
            reopened = DecisionService(self.service.store)
            reopened.initialize()
        self.assertEqual(reopened.state.host["fields"]["region"]["label"], "数据库地区")

    def test_deleted_unreferenced_catalog_entries_stay_deleted_after_restart(self):
        self.service.catalog.create("fields", {"code": "temporary", "label": "临时", "dataType": "string"})
        self.service.catalog.create("events", {"code": "temporary_event", "label": "临时事件", "fields": ["user"]})
        self.service.catalog.delete("fields", "temporary")
        self.service.catalog.delete("events", "temporary_event")
        restarted = DecisionService(self.service.store)
        restarted.initialize()
        restarted.initialize()
        self.assertNotIn("temporary", restarted.state.host["fields"])
        self.assertNotIn("temporary_event", restarted.state.host["events"])
        self.assertEqual(restarted.catalog.list("fields")["total"], 7)
        self.assertEqual(restarted.catalog.list("events")["total"], 2)


class DemoRuntimeTest(unittest.TestCase):
    def setUp(self):
        self.service = DecisionService(Store(":memory:"))
        self.service.initialize()
        self.addCleanup(self.service.store.close)

    def test_ingest_without_decided_at_uses_one_decision_time(self):
        """Realtime state and the trace of one event share the decision time the host picked.
        同一事件的实时状态与回溯共用宿主选定的决策时刻。"""
        record = {"user": "one-time", "amount": 10, "channel": "web", "region": "beijing", "createdAt": "2026-12-22T10:00:00Z"}
        detail = self.service.realtime.ingest({"eventCode": "order", "eventRecord": record})
        with self.service.store.connection() as conn:
            stamps = {row["updated_at"] for row in conn.execute("SELECT updated_at FROM demo_variable_state")}
        self.assertEqual(stamps, {detail["result"]["decidedAt"]})

    def test_realtime_max_min_avg_use_the_engine_merge(self):
        def aggregate(code, function, target):
            return {"version": 1, "code": code, "name": code, "description": "", "kind": "aggregate",
                    "spec": {"events": ["order"], "precondition": None, "groupBy": ["user"], "function": function,
                             "target": target, "window": {"type": "near", "count": 1, "unit": "day"}, "maxLag": None}}
        for definition in [aggregate("amount_max", "max", "amount"), aggregate("amount_min", "min", "amount"),
                           aggregate("amount_avg", "avg", "amount"), aggregate("first_created", "min", "createdAt")]:
            self.service.variables.create(definition)
        strategy = count_strategy("agg_probe")
        strategy["condition"] = {"combinator": "and", "not": False, "rules": [
            {"field": "amount_max", "operator": ">=", "value": 0}, {"field": "amount_min", "operator": ">=", "value": 0},
            {"field": "amount_avg", "operator": ">=", "value": 0}, {"field": "first_created", "operator": ">=", "value": "2000-01-01T00:00:00Z"}]}
        self.service.strategies.create(strategy)
        self.service.strategies.set_status("agg_probe", "online")
        values = []
        for amount, created in [(100, "2026-12-22T09:00:00+08:00"), (300, "2026-12-22T00:30:00Z")]:
            record = {**order_record(), "amount": amount, "createdAt": created}
            detail = self.service.realtime.ingest(ingest_body(eventRecord=record))
            values.append({item["code"]: item["value"] for item in detail["result"]["variables"] if item["code"] in {"amount_max", "amount_min", "amount_avg", "first_created"}})
        self.assertEqual(values[0], {"amount_max": 100, "amount_min": 100, "amount_avg": 100, "first_created": "2026-12-22T09:00:00+08:00"})
        # 09:00+08:00 is 01:00Z, later than 00:30Z: datetimes compare as instants.
        self.assertEqual(values[1], {"amount_max": 300, "amount_min": 100, "amount_avg": 200, "first_created": "2026-12-22T00:30:00Z"})

    def test_distinct_and_top_n_snapshots_pass_the_engine_shape_checks(self):
        """Default (simulation) and realtime snapshots for distinct/top_n are accepted, not typeMismatch.
        distinct/top_n 的默认与实时快照通过引擎形状校验。"""
        def aggregate(code, function, extra):
            return {"version": 1, "code": code, "name": code, "description": "", "kind": "aggregate",
                    "spec": {"events": ["order"], "precondition": None, "groupBy": ["user"], "function": function,
                             "target": "channel", "window": {"type": "near", "count": 1, "unit": "day"}, "maxLag": None, **extra}}
        self.service.variables.create(aggregate("channel_distinct", "distinct", {}))
        self.service.variables.create(aggregate("channel_top", "top_n", {"topN": 3}))
        self.service.variables.create({
            "version": 1, "code": "channel_top_size", "name": "channel_top_size", "description": "", "kind": "expression",
            "spec": {"event": "order", "expression": "double(size(channel_top))", "outputType": "number", "onError": {"mode": "fail"},
                     "tests": [{"inputs": {"channel_top": []}, "expected": 0.0}]}})
        strategy = count_strategy("shape_probe")
        strategy["condition"] = {"combinator": "and", "not": False, "rules": [
            {"field": "channel_distinct", "operator": ">=", "value": 0}, {"field": "channel_top_size", "operator": ">=", "value": 0}]}
        self.service.strategies.create(strategy)
        self.service.strategies.set_status("shape_probe", "online")
        def states(detail):
            return {item["code"]: item["state"] for item in detail["result"]["variables"] if item["code"] in {"channel_distinct", "channel_top"}}
        simulated = self.service.decisions.decide({"eventCode": "order", "eventRecord": order_record(), "includeDraft": False, "pluginMode": "asConfigured"})
        self.assertEqual(states(simulated), {"channel_distinct": "ok", "channel_top": "ok"})
        ingested = self.service.realtime.ingest(ingest_body())
        self.assertEqual(states(ingested), {"channel_distinct": "ok", "channel_top": "ok"})

    def test_default_lookup_and_empty_last_snapshots_pass_the_engine(self):
        """An enum lookup gets a valid option, and a `last` with no value yet is `none`, not a null `ok`.
        枚举取值方给合法选项；尚无值的 `last` 为 `none` 而非 null 的 `ok`。"""
        self.service.variables.create({
            "version": 1, "code": "member_tier", "name": "member_tier", "description": "", "kind": "lookup",
            "spec": {"provider": "membership", "config": {"source": "crm"}, "key": "user", "onMissing": {"mode": "fail"}}})
        self.service.variables.create({
            "version": 1, "code": "last_order_channel", "name": "last_order_channel", "description": "", "kind": "aggregate",
            "spec": {"events": ["order"], "precondition": None, "groupBy": ["user"], "function": "last", "target": "channel",
                     "window": {"type": "near", "count": 1, "unit": "day"}, "maxLag": None}})
        strategy = count_strategy("lookup_probe")
        strategy["condition"] = {"combinator": "and", "not": False, "rules": [
            {"field": "member_tier", "operator": "=", "value": "gold"}, {"field": "last_order_channel", "operator": "=", "value": "web"}]}
        self.service.strategies.create(strategy)
        self.service.strategies.set_status("lookup_probe", "online")
        simulated = self.service.decisions.decide({"eventCode": "order", "eventRecord": order_record(), "includeDraft": False, "pluginMode": "asConfigured"})
        states = {item["code"]: item["state"] for item in simulated["result"]["variables"] if item["code"] in {"member_tier", "last_order_channel"}}
        self.assertEqual(states["member_tier"], "ok")
        self.assertNotEqual(states["last_order_channel"], "failed")
        login = self.service.realtime._snapshot_value(
            next(item for item in self.service.store.variable_definitions() if item["code"] == "last_order_channel"),
            {}, {"definitionHash": "h"}, order_record(), FIXED_TIME)
        self.assertEqual(login, {"status": "none", "watermark": FIXED_TIME, "definitionHash": "h"})

    def test_realtime_rejects_client_snapshot_and_bad_time(self):
        for body, path in [(ingest_body(snapshotVariables={}), "snapshotVariables"),
                           (ingest_body(decidedAt="2026-12-22"), "decidedAt"),
                           (ingest_body(eventCode="missing"), "eventCode")]:
            with self.subTest(body=body):
                with self.assertRaises(APIProblem) as raised:
                    self.service.realtime.ingest(body)
                self.assertEqual(raised.exception.status, 422)
                self.assertIn([path], [item["path"] for item in raised.exception.response_issues])
        self.assertEqual(self.service.store.demo_states(), {})

    def test_real_engine_uses_accumulated_count_and_persists_trace(self):
        self.service.strategies.create(count_strategy())
        self.service.strategies.set_status("demo_count_hit", "online")
        first = self.service.realtime.ingest(ingest_body())
        first_hit = next(item for item in first["result"]["strategies"] if item["code"] == "demo_count_hit")
        self.assertEqual(first_hit["conclusion"], "miss")
        second = self.service.realtime.ingest(ingest_body(decidedAt="2026-12-22T10:01:00.000Z"))
        self.assertTrue(second["result"]["hit"])
        self.assertEqual(second["result"]["decision"], "PASS")
        self.assertEqual(second["eventId"], self.service.decisions.detail(second["eventId"])["eventId"])
        state = self.service.store.demo_states()["order_count_30d"]
        self.assertEqual(len(state["groups"]["{'user': 'demo-user'}"]["entries"]), 2)
        hits = self.service.decisions.hits("demo_count_hit", 1, 20)
        self.assertEqual(hits["total"], 1)
        self.assertEqual(hits["items"][0]["eventId"], second["eventId"])
        self.assertEqual(hits["items"][0]["decision"], "PASS")
        self.assertEqual(hits["items"][0]["conclusion"], "hit")
        self.assertEqual(hits["items"][0]["outputs"]["labels"], ["counted"])

    def test_lookup_snapshot_is_a_real_fixed_provider_value(self):
        strategy = count_strategy("demo_lookup_hit")
        strategy["condition"]["rules"] = [{"field": "risk_score", "operator": "=", "value": 88}]
        self.service.strategies.create(strategy)
        self.service.strategies.set_status("demo_lookup_hit", "online")
        detail = self.service.realtime.ingest(ingest_body())
        self.assertTrue(detail["result"]["hit"])

    def test_trend_snapshot_has_simple_series_and_current_value(self):
        definition = next(item for item in self.service.store.variable_definitions() if item["code"] == "order_amount_half")
        state = {}
        self.service.realtime._advance(definition, state, "order", order_record(amount=1680), FIXED_TIME)
        sample = self.service.realtime._snapshot_value(
            definition, state, {"definitionHash": "test-hash"}, order_record(amount=1680), FIXED_TIME)
        self.assertEqual(sample["series"], [0] * 29 + [1680])
        self.assertEqual(sample["definitionHash"], "test-hash")
        self.assertTrue(sample["includesCurrent"])

    def test_count_trend_counts_events(self):
        """A count trend adds one per event, not the (absent) target value. / 次数趋势每个事件计 1。"""
        definition = next(item for item in self.service.store.variable_definitions() if item["code"] == "order_amount_half")
        definition = {**definition, "spec": {**definition["spec"], "scope": {**definition["spec"]["scope"], "function": "count"}}}
        definition["spec"]["scope"].pop("target", None)
        state = {}
        runtime = self.service.realtime
        runtime._advance(definition, state, "order", order_record(amount=1680), FIXED_TIME)
        runtime._advance(definition, state, "order", order_record(amount=20), FIXED_TIME)
        sample = runtime._snapshot_value(definition, state, {"definitionHash": "h"}, order_record(amount=20), FIXED_TIME)
        self.assertEqual(sample["series"][-1], 1)
        self.assertEqual(next(iter(state["groups"].values()))["total"], 2)

    def test_sum_and_count_state_is_scoped_by_group_and_time(self):
        definition = {
            "version": 1, "code": "amount_sum", "name": "金额和", "description": "", "kind": "aggregate",
            "spec": {"events": ["order"], "precondition": None, "groupBy": ["user"], "function": "sum",
                     "target": "amount", "window": {"type": "near", "count": 1, "unit": "hour"}, "maxLag": None},
        }
        state = {}
        runtime = self.service.realtime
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
        self.service.strategies.create(strategy)
        detail = self.service.realtime.ingest(ingest_body(includeDraft=True, eventRecord=order_record(1680)))
        hit = next(item for item in detail["result"]["strategies"] if item["code"] == "demo_draft_hit")
        self.assertEqual(hit["status"], "trial")
        self.assertEqual(hit["conclusion"], "trialHit")
        self.assertEqual(self.service.decisions.hits("demo_draft_hit", 1, 20)["total"], 1)
        self.assertEqual(self.service.strategies.get("demo_draft_hit")["strategy"]["status"], "draft")

    def test_variable_update_and_delete_invalidate_only_their_state(self):
        self.service.realtime.ingest(ingest_body())
        states = self.service.store.demo_states()
        self.assertIn("order_count_30d", states)
        definition = copy.deepcopy(next(item for item in self.service.store.variable_definitions()
                                        if item["code"] == "order_count_30d"))
        definition["name"] = "更新后的计数"
        self.service.variables.update("order_count_30d", definition)
        self.assertNotIn("order_count_30d", self.service.store.demo_states())
        self.assertIn("risk_score", self.service.store.demo_states())
        # risk_score is not referenced by any seed strategy, so it can be deleted.
        self.service.variables.delete("risk_score")
        self.assertNotIn("risk_score", self.service.store.demo_states())

    def test_catalog_changes_invalidate_state_but_keep_historical_traces(self):
        detail = self.service.realtime.ingest(ingest_body())
        self.assertTrue(self.service.store.demo_states())
        self.service.catalog.update("fields", "region", {"code": "region", "label": "新地区", "dataType": "string"})
        self.assertEqual(self.service.store.demo_states(), {})
        self.assertEqual(self.service.decisions.detail(detail["eventId"])["eventId"], detail["eventId"])
        self.service.realtime.ingest(ingest_body())
        self.service.catalog.create("events", {"code": "temporary_event", "label": "临时", "fields": ["user"]})
        self.assertEqual(self.service.store.demo_states(), {})
        self.service.realtime.ingest(ingest_body())
        self.service.catalog.delete("events", "temporary_event")
        self.assertEqual(self.service.store.demo_states(), {})

    def test_failed_engine_does_not_advance_state_or_trace(self):
        before = self.service.store.demo_states()
        with patch("server.decisions.get_engine", side_effect=RuntimeError("engine failed")):
            with self.assertRaises(RuntimeError):
                self.service.realtime.ingest(ingest_body())
        self.assertEqual(self.service.store.demo_states(), before)
        with self.service.store.connection() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM events").fetchone()[0], 0)

    def test_concurrent_ingests_do_not_lose_state_updates(self):
        def run(index):
            return self.service.realtime.ingest(ingest_body(eventRecord=order_record(user=f"user-{index}")))
        with ThreadPoolExecutor(max_workers=5) as pool:
            details = list(pool.map(run, range(5)))
        self.assertEqual(len({item["eventId"] for item in details}), 5)
        groups = self.service.store.demo_states()["order_count_30d"]["groups"]
        self.assertEqual(len(groups), 5)
        self.assertTrue(all(len(group["entries"]) == 1 for group in groups.values()))

    def test_hits_pagination_skips_non_hits_and_uses_final_event_decision(self):
        self.service.strategies.create(count_strategy())
        self.service.strategies.set_status("demo_count_hit", "online")
        self.service.realtime.ingest(ingest_body())
        second = self.service.realtime.ingest(ingest_body(decidedAt="2026-12-22T10:01:00.000Z"))
        page = self.service.decisions.hits("demo_count_hit", 1, 1)
        self.assertEqual((page["total"], page["page"], page["pageSize"]), (1, 1, 1))
        self.assertEqual(self.service.decisions.hits("demo_count_hit", 2, 1)["items"], [])
        # A synthetic persisted trace verifies projection semantics independently
        # of engine output conventions; decision comes from the event, outputs do not.
        # 合成回溯独立验证投影语义：decision 来自事件，而非策略输出。
        detail = copy.deepcopy(self.service.decisions.detail(second["eventId"]))
        detail["eventId"] = "sim-projection"
        detail["result"]["eventId"] = "sim-projection"
        detail["result"]["decision"] = "REJECT"
        strategy = next(item for item in detail["result"]["strategies"] if item["code"] == "demo_count_hit")
        strategy["outputs"]["decision"] = "PASS"
        self.service.store.add_event(detail)
        hits = self.service.decisions.hits("demo_count_hit", 1, 20)
        self.assertEqual(hits["total"], 2)
        self.assertEqual(hits["items"][0]["decision"], "REJECT")
        self.assertEqual(hits["items"][0]["outputs"]["decision"], "PASS")
        with self.assertRaises(APIProblem) as raised:
            self.service.decisions.hits("missing", 1, 20)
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
        self.service.initialize()
        self.addCleanup(self.service.store.close)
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
        self.service.strategies.create(count_strategy())
        self.service.strategies.set_status("demo_count_hit", "online")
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
