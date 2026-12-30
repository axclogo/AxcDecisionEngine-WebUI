import unittest
from unittest.mock import patch

from server.protocol import APIProblem
from server.service import DecisionService
from server.store import Store


def expression(output_type, text, expected):
    return {
        "version": 1, "code": "impact_amount", "name": "影响面金额", "description": "", "kind": "expression",
        "spec": {"event": "order", "expression": text, "outputType": output_type, "onError": {"mode": "fail"},
                 "tests": [{"inputs": {"amount": 2}, "expected": expected}]},
    }


def strategy(code, priority):
    return {
        "code": code, "name": code, "description": "", "event": "order", "status": "draft", "priority": priority,
        "mode": "normal", "condition": {"combinator": "and", "not": False,
                                        "rules": [{"field": "impact_amount", "operator": ">=", "value": 10}]},
        "plugin": None, "outputs": {"labels": [code], "decision": "PASS", "interrupt": False},
        "branches": None, "else": None, "frequency": None, "pluginCall": None,
    }


class ImpactTest(unittest.TestCase):
    def setUp(self):
        self.service = DecisionService(Store(":memory:"))
        self.service.initialize()
        self.addCleanup(self.service.store.close)

    def test_each_affected_strategy_reports_only_its_own_issues(self):
        """Each dependent strategy gets its own set issues once, with paths relative to it.
        每个依赖策略只得到自身的决策集问题一次，路径相对该策略。"""
        self.service.variables.create(expression("number", "amount * 2.0", 4.0))
        self.service.strategies.create(strategy("impact_a", 2))
        self.service.strategies.create(strategy("impact_b", 3))
        original = self.service.gate.validate_set

        def per_strategy_issues(group, definitions, host=None):
            # The real set is valid; report one issue per strategy at its position, as the engine does.
            if original(group, definitions):
                raise AssertionError("fixture set must be valid")
            return [{"code": "probe", "path": ["strategies", index, "condition"], "params": {"owner": item["code"]}}
                    for index, item in enumerate(group)]

        changed = expression("number", "amount * 3.0", 6.0)
        with patch.object(self.service.gate, "validate_set", side_effect=per_strategy_issues):
            definitions = [changed if item["code"] == "impact_amount" else item
                           for item in self.service.store.variable_definitions()]
            problems = self.service.gate.impact(definitions, self.service.store.all_strategies(), {"impact_amount"})
        self.assertEqual(problems, [
            {"code": "probe", "path": ["affected", "impact_a", "condition"], "params": {"owner": "impact_a"}},
            {"code": "probe", "path": ["affected", "impact_b", "condition"], "params": {"owner": "impact_b"}},
        ])

    def test_impact_follows_variables_that_depend_through_other_variables(self):
        """a <- b <- c: changing a re-validates b and c, and strategies that use c.
        a <- b <- c：修改 a 时校验 b、c 以及使用 c 的策略。"""
        def chained(code, ref):
            return {**expression("number", f"{ref} * 1.0", 4.0), "code": code, "name": code,
                    "spec": {**expression("number", f"{ref} * 1.0", 4.0)["spec"],
                             "tests": [{"inputs": {ref: 4.0}, "expected": 4.0}]}}
        self.service.variables.create(expression("number", "amount * 2.0", 4.0))
        self.service.variables.create(chained("impact_b", "impact_amount"))
        self.service.variables.create(chained("impact_c", "impact_b"))
        definitions = self.service.store.variable_definitions()
        self.assertEqual(self.service.gate.dependents("impact_amount", definitions), {"impact_b", "impact_c"})
        seen = []
        original = self.service.gate.impact
        def record(definitions, strategies, variable_codes, deadline=None, **options):
            seen.append(set(variable_codes))
            return original(definitions, strategies, variable_codes, deadline, **options)
        with patch.object(self.service.gate, "impact", side_effect=record):
            self.service.variables.update("impact_amount", expression("number", "amount * 3.0", 6.0))
        # The gate receives the changed variable and follows its dependents itself.
        self.assertEqual(seen, [{"impact_amount"}])

    def test_catalog_edits_report_strategy_issues_by_strategy_code(self):
        """A field type change reports each broken strategy as ['affected', <strategy code>, ...].
        字段类型变更按 ['affected', <策略编码>, ...] 报告受影响的策略。"""
        with self.assertRaises(APIProblem) as raised:
            self.service.catalog.update("fields", "channel", {"code": "channel", "label": "渠道", "dataType": "number"})
        self.assertEqual(raised.exception.status, 422)
        affected = [item for item in raised.exception.issues if item["path"][:1] == ["affected"]]
        strategy_codes = {item["code"] for item in self.service.store.all_strategies()}
        self.assertTrue(any(item["path"][1] in strategy_codes for item in affected), raised.exception.issues)
        self.assertFalse(any(item["path"][1] == "order" or item["path"][2:3] == ["strategies"] for item in affected), raised.exception.issues)

if __name__ == "__main__":
    unittest.main()
