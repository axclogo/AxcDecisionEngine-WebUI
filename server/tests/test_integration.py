import unittest
from datetime import timedelta

from server.protocol import APIProblem, parse_time, rfc3339
from server.service import DecisionService
from server.store import Store


class RealEngineIntegrationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.service = DecisionService(Store(":memory:"))
        self.service.initialize()
        self.addCleanup(self.service.store.close)

    def test_seed_and_simulation_use_real_python_engine(self) -> None:
        definitions = self.service.store.variable_definitions()
        strategies = self.service.store.all_strategies()
        self.assertEqual([item["code"] for item in definitions], ["order_amount_half", "order_count_30d", "risk_score"])
        self.assertTrue(all(item["status"] == "online" for item in strategies))
        detail = self.service.decisions.decide({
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
        self.assertEqual(self.service.decisions.events(1, 20, filters)["total"], 1)

    def test_demo_sample_events_record_condition_paths(self) -> None:
        service = DecisionService(Store(":memory:"), sample_events=True)
        service.initialize()
        self.addCleanup(service.store.close)
        service.initialize()
        now = parse_time(rfc3339(__import__("datetime").datetime.now(__import__("datetime").timezone.utc)))
        listed = service.decisions.events(1, 20, {"from": rfc3339(now - timedelta(hours=1)), "to": rfc3339(now + timedelta(hours=1))})
        self.assertEqual(listed["total"], 5)
        details = [service.decisions.detail(row["eventId"]) for row in listed["items"]]
        by_amount = {detail["eventRecord"]["amount"]: detail["result"] for detail in details}
        outcome = lambda result: {item["code"]: (item["conclusion"], item["branch"]) for item in result["strategies"]}
        self.assertEqual(outcome(by_amount[1680])["high_value_order"], ("hit", None))
        self.assertEqual(outcome(by_amount[1680])["order_tier"][0], "skipped")
        self.assertEqual(outcome(by_amount[680])["risky_channel_order"], ("hit", None))
        self.assertEqual(outcome(by_amount[680])["order_tier"], ("hit", "else"))
        self.assertEqual(outcome(by_amount[300])["risky_channel_order"], ("miss", None))
        self.assertEqual(outcome(by_amount[300])["order_tier"], ("hit", 1))
        self.assertEqual(outcome(by_amount[520])["risky_channel_order"], ("hit", None))
        # Every evaluated strategy carries AxcEval condition reports for the trace page.
        risky = next(item for item in by_amount[680]["strategies"] if item["code"] == "risky_channel_order")
        self.assertEqual(risky["trace"]["type"], "condition")
        self.assertEqual(risky["trace"]["report"]["trace"]["children"][1]["kind"], "group")
        tier = next(item for item in by_amount[300]["strategies"] if item["code"] == "order_tier")
        self.assertEqual([report["matched"] for report in tier["trace"]["reports"]], [False, True])
    def test_non_test_variable_is_not_rejected_for_empty_results(self) -> None:
        definition = {
            "version": 1, "code": "login_count_30d", "name": "30天登录次数", "description": "", "kind": "aggregate",
            "spec": {"events": ["login"], "precondition": None, "groupBy": ["user"], "function": "count",
                     "window": {"type": "near", "count": 30, "unit": "day"}, "maxLag": {"count": 3, "unit": "day"}},
        }
        record = self.service.variables.create(definition)
        self.assertEqual(record["definition"]["code"], "login_count_30d")

    def test_expression_and_script_require_passing_tests(self) -> None:
        expression = {
            "version": 1, "code": "double_amount", "name": "双倍金额", "description": "", "kind": "expression",
            "spec": {"event": "order", "expression": "amount * 2.0", "outputType": "number",
                     "onError": {"mode": "fail"}, "tests": [{"inputs": {"amount": 2}, "expected": 4}]},
        }
        self.assertEqual(self.service.variables.create(expression)["definition"]["code"], "double_amount")
        script = {
            "version": 1, "code": "script_double", "name": "脚本双倍金额", "description": "", "kind": "script",
            "spec": {"inputs": [{"name": "amount", "ref": "amount"}], "code": "function run(input) { return input.amount * 2; }",
                     "outputType": "number", "onError": {"mode": "fail"}, "timeoutMs": 50,
                     "tests": [{"inputs": {"amount": 2}, "expected": 4}]},
        }
        self.assertEqual(self.service.variables.create(script)["definition"]["code"], "script_double")
        script["code"] = "function run(input) { throw new Error('boom'); }"
        with self.assertRaises(APIProblem) as raised:
            self.service.variables.update("script_double", script)
        self.assertEqual(raised.exception.status, 422)


if __name__ == "__main__":
    unittest.main()
