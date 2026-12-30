"""Stored decisions keep their source, and updates are checked against the version they were edited from.
存储的决策保留来源；更新按编辑起点版本检查。"""
import copy
import unittest

from server.protocol import APIProblem
from server.service import DecisionService
from server.store import Store

ORDER = {"eventCode": "order", "eventRecord": {"user": "u-h", "amount": 1680, "channel": "app", "region": "sh"}}
RANGE = {"from": "2000-01-01T00:00:00Z", "to": "2000-01-03T00:00:00Z"}


class HistoryTest(unittest.TestCase):
    def setUp(self):
        self.service = DecisionService(Store(":memory:"))
        self.service.initialize()
        self.addCleanup(self.service.store.close)

    def test_simulations_are_kept_apart_from_live_decisions(self):
        simulated = self.service.decisions.decide({**ORDER, "decidedAt": "2000-01-01T10:00:00Z"})
        live = self.service.realtime.ingest({**ORDER, "decidedAt": "2000-01-01T11:00:00Z"})
        self.assertTrue(simulated["eventId"].startswith("sim-"))
        self.assertEqual(simulated["source"], "simulation")
        self.assertTrue(live["eventId"].startswith("evt-"))
        self.assertEqual(live["source"], "live")
        hits = self.service.decisions.hits("high_value_order", 1, 20)["items"]
        self.assertEqual([item["eventId"] for item in hits], [live["eventId"]])
        events = self.service.decisions.events(1, 20, {**RANGE, "source": "simulation"})["items"]
        self.assertEqual([(item["eventId"], item["source"]) for item in events], [(simulated["eventId"], "simulation")])
        self.assertEqual(self.service.decisions.events(1, 20, RANGE)["total"], 2)

    def test_an_update_from_an_outdated_version_is_rejected(self):
        record = self.service.variables.get("order_count_30d")
        first = {**copy.deepcopy(record["definition"]), "name": "第一次"}
        saved = self.service.variables.update("order_count_30d", first, record["updatedAt"])
        self.assertNotEqual(saved["updatedAt"], record["updatedAt"])
        second = {**copy.deepcopy(record["definition"]), "name": "第二次"}
        with self.assertRaises(APIProblem) as raised:
            self.service.variables.update("order_count_30d", second, record["updatedAt"])
        self.assertEqual((raised.exception.status, raised.exception.issues[0]["code"]), (409, "staleData"))
        self.assertEqual(self.service.variables.get("order_count_30d")["definition"]["name"], "第一次")
        strategy = self.service.strategies.get("high_value_order")
        self.service.strategies.update("high_value_order", {**strategy["strategy"], "name": "改名"}, strategy["updatedAt"])
        with self.assertRaises(APIProblem) as raised:
            self.service.strategies.update("high_value_order", {**strategy["strategy"], "name": "覆盖"}, strategy["updatedAt"])
        self.assertEqual(raised.exception.status, 409)


if __name__ == "__main__":
    unittest.main()
