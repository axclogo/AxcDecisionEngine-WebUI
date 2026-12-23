import unittest
from datetime import timedelta

from server.service import APIProblem, DecisionService, parse_time, rfc3339
from server.store import Store


class RealEngineIntegrationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.service = DecisionService(Store(":memory:"))
        self.addCleanup(self.service.store.close)
        self.service.initialize()

    def test_seed_and_simulation_use_real_python_engine(self) -> None:
        definitions = self.service.store.variable_definitions()
        strategies = self.service.store.all_strategies()
        self.assertEqual([item["code"] for item in definitions], ["order_amount_half", "order_count_30d", "risk_score"])
        self.assertTrue(all(item["status"] == "online" for item in strategies))
        detail = self.service.run_simulation({
            "eventCode": "order",
            "eventRecord": {"user": "u-1002", "amount": 1680, "channel": "web", "region": "beijing", "createdAt": "2026-12-22T10:00:00Z"},
            "includeDraft": False,
            "pluginMode": "asConfigured",
        })
        self.assertTrue(detail["result"]["hit"])
        self.assertEqual(detail["result"]["decision"], "PENDING")
        self.assertEqual(detail["result"]["labels"], ["high_value"])
        self.assertEqual(detail["result"]["strategies"][1]["reason"]["code"], "interrupted")
        decided_at = parse_time(detail["result"]["decidedAt"])
        filters = {"from": rfc3339(decided_at - timedelta(hours=1)), "to": rfc3339(decided_at + timedelta(hours=1))}
        self.assertEqual(self.service.trace_events(1, 20, filters)["total"], 1)

    def test_non_test_variable_is_not_rejected_for_empty_results(self) -> None:
        definition = {
            "version": 1, "code": "login_count_30d", "name": "30天登录次数", "description": "", "kind": "aggregate",
            "spec": {"events": ["login"], "precondition": None, "groupBy": ["user"], "function": "count",
                     "window": {"type": "near", "count": 30, "unit": "day"}, "maxLag": {"count": 3, "unit": "day"}},
        }
        record = self.service.create_variable(definition)
        self.assertEqual(record["definition"]["code"], "login_count_30d")

    def test_expression_and_script_require_passing_tests(self) -> None:
        expression = {
            "version": 1, "code": "double_amount", "name": "双倍金额", "description": "", "kind": "expression",
            "spec": {"event": "order", "expression": "amount * 2.0", "outputType": "number",
                     "onError": {"mode": "fail"}, "tests": [{"inputs": {"amount": 2}, "expected": 4}]},
        }
        self.assertEqual(self.service.create_variable(expression)["definition"]["code"], "double_amount")
        script = {
            "version": 1, "code": "script_double", "name": "脚本双倍金额", "description": "", "kind": "script",
            "spec": {"inputs": [{"name": "amount", "ref": "amount"}], "code": "function run(input) { return input.amount * 2; }",
                     "outputType": "number", "onError": {"mode": "fail"}, "timeoutMs": 50,
                     "tests": [{"inputs": {"amount": 2}, "expected": 4}]},
        }
        self.assertEqual(self.service.create_variable(script)["definition"]["code"], "script_double")
        script["code"] = "function run(input) { throw new Error('boom'); }"
        with self.assertRaises(APIProblem) as raised:
            self.service.update_variable("script_double", script)
        self.assertEqual(raised.exception.status, 422)


if __name__ == "__main__":
    unittest.main()
