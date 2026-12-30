"""Write routes report issues relative to the written body, and issues of other definitions as ['affected', code, ...].
写接口的问题路径相对请求体，其他定义的问题为 ['affected', 编码, ...]。"""
import copy
import unittest

from server.protocol import APIProblem
from server.service import DecisionService
from server.store import Store


class IssuePathTest(unittest.TestCase):
    def setUp(self):
        self.service = DecisionService(Store(":memory:"))
        self.service.initialize()
        self.addCleanup(self.service.store.close)

    def rejected(self, write) -> list[dict]:
        with self.assertRaises(APIProblem) as raised:
            write()
        self.assertEqual(raised.exception.status, 422)
        return raised.exception.issues

    def test_catalog_entry_issues_are_relative_to_the_entry(self):
        issues = self.rejected(lambda: self.service.catalog.create("fields", {"code": "score", "label": "评分", "dataType": "decimal"}))
        self.assertEqual([item["path"] for item in issues], [["dataType"]])

    def test_strategy_issues_are_relative_to_the_strategy(self):
        strategy = copy.deepcopy(self.service.strategies.get("high_value_order")["strategy"])
        strategy["outputs"]["decision"] = "NOT_A_LEVEL"
        for write in (lambda: self.service.strategies.update("high_value_order", strategy),
                      lambda: self.service.strategies.create({**strategy, "code": "copy_order"})):
            self.assertEqual([item["path"] for item in self.rejected(write)], [["outputs", "decision"]])

    def test_variable_writes_report_broken_strategies_as_affected(self):
        # risky_channel_order compares order_count_30d with a number; making it a text breaks that strategy.
        definition = copy.deepcopy(self.service.variables.get("order_count_30d")["definition"])
        definition["spec"] = {**definition["spec"], "function": "last", "target": "channel", "maxLag": None}
        issues = self.rejected(lambda: self.service.variables.update("order_count_30d", definition))
        self.assertTrue(issues)
        self.assertTrue(all(item["path"][:2] == ["affected", "risky_channel_order"] for item in issues), issues)


if __name__ == "__main__":
    unittest.main()
