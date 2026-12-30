import unittest
from datetime import datetime, timezone

from server.engine_rules import series_points
from server.protocol import parse_time


class TimeRulesTest(unittest.TestCase):
    def test_rfc3339_fractions_of_any_length_parse_on_every_python(self):
        """Python < 3.11 only parses 3 or 6 fraction digits. / Python 3.11 以下只解析 3 或 6 位小数秒。"""
        expected = datetime(2026, 1, 1, 0, 0, 0, 500000, tzinfo=timezone.utc)
        for value in ("2026-01-01T00:00:00.5Z", "2026-01-01T08:00:00.50+08:00", "2026-01-01T00:00:00.5000000001Z"):
            self.assertEqual(parse_time(value), expected, value)
        self.assertEqual(parse_time("2026-01-01T00:00:00Z"), datetime(2026, 1, 1, tzinfo=timezone.utc))

    def test_series_points_round_like_the_engine(self):
        """The engine checks round(range / interval); ingest and simulation must send that many points."""
        quarter_by_week = {"range": {"count": 1, "unit": "quarter"}, "interval": {"count": 1, "unit": "week"}}
        self.assertEqual(series_points(quarter_by_week), 13)
        self.assertEqual(series_points({"range": {"count": 30, "unit": "day"}, "interval": {"count": 1, "unit": "day"}}), 30)


if __name__ == "__main__":
    unittest.main()
