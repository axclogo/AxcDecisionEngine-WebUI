"""Frequency control: a strategy runs once per key within its window, across realtime events.
频控：同一键值在窗口内只执行一次策略（跨实时事件）。"""
import unittest

from server.service import DecisionService
from server.store import Store


def order(user: str, at: str) -> dict:
    return {"eventCode": "order", "eventRecord": {"user": user, "amount": 1680, "channel": "app", "region": "shanghai"}, "decidedAt": at}


class FrequencyTest(unittest.TestCase):
    def setUp(self):
        self.service = DecisionService(Store(":memory:"))
        self.service.initialize()
        self.addCleanup(self.service.store.close)

    def conclusion(self, detail: dict, code: str = "high_value_order") -> dict:
        return next(item for item in detail["result"]["strategies"] if item["code"] == code)

    def test_a_key_runs_once_per_window_and_other_keys_are_independent(self):
        first = self.service.realtime.ingest(order("u-1", "2026-03-01T10:00:00Z"))
        self.assertEqual(self.conclusion(first)["conclusion"], "hit")
        self.assertEqual([mark["key"] for mark in first["result"]["frequencyMarks"]], [{"field": "user", "value": "u-1"}])
        again = self.service.realtime.ingest(order("u-1", "2026-03-01T12:00:00Z"))
        self.assertEqual(self.conclusion(again)["conclusion"], "skipped")
        self.assertEqual(self.conclusion(again)["reason"]["code"], "frequency")
        other = self.service.realtime.ingest(order("u-2", "2026-03-01T12:00:00Z"))
        self.assertEqual(self.conclusion(other)["conclusion"], "hit")
        # The window is one day; after it the key may run again. / 窗口为一天，过后可再次执行。
        later = self.service.realtime.ingest(order("u-1", "2026-03-02T10:00:01Z"))
        self.assertEqual(self.conclusion(later)["conclusion"], "hit")

    def test_simulations_read_frequency_state_without_consuming_it(self):
        self.service.decisions.decide({**order("u-3", "2026-03-01T10:00:00Z"), "includeDraft": False})
        live = self.service.realtime.ingest(order("u-3", "2026-03-01T10:05:00Z"))
        self.assertEqual(self.conclusion(live)["conclusion"], "hit")
        simulated = self.service.decisions.decide({**order("u-3", "2026-03-01T10:10:00Z"), "includeDraft": False})
        self.assertEqual(self.conclusion(simulated)["conclusion"], "skipped")


if __name__ == "__main__":
    unittest.main()
