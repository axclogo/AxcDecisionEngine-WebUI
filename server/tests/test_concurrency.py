import json
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from server import engine as engine_module
from server.protocol import APIProblem
from server.service import DecisionService
from server.script_runtime import Deadline, OperationCancelled
from server.store import Store


class StoreConcurrencyTest(unittest.TestCase):
    def test_wal_reads_do_not_wait_for_unrelated_write_transaction(self):
        with tempfile.TemporaryDirectory() as directory:
            store = Store(Path(directory) / "test.sqlite3")
            service = DecisionService(store)
            service.initialize()
            self.addCleanup(store.close)
            service.initialize()
            with store.connection() as conn:
                self.assertEqual(conn.execute("PRAGMA journal_mode").fetchone()[0], "wal")
            with store.write() as writer:
                writer.execute("UPDATE metadata SET value=value WHERE key='host'")
                started = time.monotonic()
                with ThreadPoolExecutor(max_workers=1) as pool:
                    rows = pool.submit(service.store.variable_records_snapshot).result(timeout=1)
                self.assertLess(time.monotonic() - started, 0.8)
                self.assertTrue(rows[0])


class OptimisticConcurrencyTest(unittest.TestCase):
    def setUp(self):
        self.service = DecisionService(Store(":memory:"))
        self.service.initialize()
        self.addCleanup(self.service.store.close)

    def test_competing_variable_updates_reject_stale_writer(self):
        barrier = threading.Barrier(2)
        original = self.service.gate.run_tests

        def synchronized(*args, **kwargs):
            barrier.wait(timeout=2)
            return original(*args, **kwargs)

        definition = {
            "version": 1, "code": "racing_expression", "name": "并发表达式", "description": "", "kind": "expression",
            "spec": {"event": "order", "expression": "amount * 2.0", "outputType": "number",
                     "onError": {"mode": "fail"}, "tests": [{"inputs": {"amount": 2}, "expected": 4}]},
        }
        self.service.variables.create(definition)

        def update(name):
            candidate = {**definition, "name": name}
            try:
                return self.service.variables.update("racing_expression", candidate)
            except APIProblem as exc:
                return exc.status

        with patch.object(self.service.gate, "run_tests", side_effect=synchronized):
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(update, ["名称 A", "名称 B"]))
        self.assertEqual(sum(isinstance(item, dict) for item in results), 1)
        self.assertEqual(results.count(409), 1)
        self.assertIn(self.service.variables.get("racing_expression")["definition"]["name"], {"名称 A", "名称 B"})

    def test_reference_change_during_validation_rejects_create(self):
        original = self.service.gate.impact
        changed = False

        def mutate(definitions, strategies, variable_codes, deadline=None, **options):
            nonlocal changed
            if not changed:
                changed = True
                # A real concurrent definition write after the read snapshot.
                # 读取快照后执行一次真实并发定义写入。
                changed_definition = {**definitions[0], "name": "并发改名"}
                with self.service.store.write() as conn:
                    conn.execute("UPDATE variables SET definition=? WHERE code=?",
                                 (json.dumps(changed_definition, ensure_ascii=False), changed_definition["code"]))
                definitions, strategies = self.service.store.decision_snapshot()
            return original(definitions, strategies, variable_codes, deadline, **options)

        definition = {
            "version": 1, "code": "stale_create", "name": "过期创建", "description": "", "kind": "aggregate",
            "spec": {"events": ["login"], "precondition": None, "groupBy": ["user"], "function": "count",
                     "window": {"type": "near", "count": 30, "unit": "day"}, "maxLag": {"count": 3, "unit": "day"}},
        }
        with patch.object(self.service.gate, "impact", side_effect=mutate):
            with self.assertRaises(APIProblem) as raised:
                self.service.variables.create(definition)
        self.assertEqual(raised.exception.status, 409)
        self.assertEqual(raised.exception.issues[0]["code"], "staleData")
        self.assertIsNone(self.service.store.get_variable("stale_create"))


class CancellationDeadlineTest(unittest.TestCase):
    def test_only_cancel_starts_the_two_second_stop_budget(self):
        with patch("server.script_runtime.time.monotonic", return_value=100.0):
            deadline = Deadline()
            self.assertIsNone(deadline.stop_remaining())
            deadline.check()
        with patch("server.script_runtime.time.monotonic", return_value=1000.0):
            # Normal execution has no expiry, even after a long elapsed time.
            # 正常执行经过很长时间也不会过期。
            self.assertIsNone(deadline.stop_remaining())
            deadline.check()
            deadline.cancel()
            self.assertAlmostEqual(deadline.stop_remaining(), 2.0)
            with self.assertRaises(OperationCancelled):
                deadline.check()
        with patch("server.script_runtime.time.monotonic", return_value=1001.0):
            remaining = deadline.stop_remaining()
            deadline.cancel()  # Repeated instructions do not restart the budget. / 重复停止不重置预算。
            self.assertAlmostEqual(deadline.stop_remaining(), remaining)
            self.assertAlmostEqual(remaining, 1.0)
        with patch("server.script_runtime.time.monotonic", return_value=1002.1):
            with self.assertRaises(OperationCancelled):
                deadline.check()


class EngineAdapterTest(unittest.TestCase):
    def test_invalid_engine_is_not_cached(self):
        previous = engine_module._engine
        engine_module._engine = None
        try:
            broken = type("BrokenEngine", (), {"PROTOCOL_VERSION": 1})()
            with patch.object(engine_module.importlib, "import_module", return_value=broken):
                with self.assertRaises(engine_module.EngineUnavailable):
                    engine_module.get_engine()
            self.assertIsNone(engine_module._engine)
            broken.PROTOCOL_CONSTANTS = []
            with patch.object(engine_module.importlib, "import_module", return_value=broken):
                with self.assertRaises(engine_module.EngineUnavailable):
                    engine_module.get_engine()
            self.assertIsNone(engine_module._engine)
        finally:
            engine_module._engine = previous


if __name__ == "__main__":
    unittest.main()
