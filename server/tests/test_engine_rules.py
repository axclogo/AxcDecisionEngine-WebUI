"""The host's copy of unpublished engine rules (server/engine_rules.py), checked against the Python engine.
宿主侧引擎规则副本逐条对照 Python 引擎验证。"""
import copy
import json
import unittest

from server.catalog import provider_output
from server.engine import get_engine
from server.engine_rules import empty_snapshot, sample_value, series_points, uses_series
from server.store import SERVER_DIR

HOST = json.loads((SERVER_DIR / "fixtures" / "host.json").read_text(encoding="utf-8"))
SEED = json.loads((SERVER_DIR / "fixtures" / "demo.json").read_text(encoding="utf-8"))
TARGETS = {"count": None, "distinct": "user", "sum": "amount", "max": "amount", "min": "amount", "avg": "amount", "last": "amount", "top_n": "user"}


def aggregate(function: str) -> dict:
    spec = {"events": ["order"], "precondition": None, "groupBy": ["user"], "function": function,
            "window": {"type": "near", "count": 1, "unit": "day"}, "maxLag": None}
    if TARGETS[function]:
        spec["target"] = TARGETS[function]
    if function == "top_n":
        spec["topN"] = 3
    return {"version": 1, "code": f"agg_{function}", "name": function, "description": "", "kind": "aggregate", "spec": spec}


def trend(algorithm: str) -> dict:
    spec = {"scope": {"events": ["order"], "precondition": None, "groupBy": ["user"], "function": "count"}, "algorithm": algorithm,
            "thresholds": {"up": 1, "down": 1}, "minTotal": 1, "maxLag": None}
    if algorithm in {"half", "slope", "streak"}:
        spec.update(range={"count": 30, "unit": "day"}, interval={"count": 1, "unit": "day"})
    else:
        spec["period"] = {"count": 7, "unit": "day"}
        if algorithm == "yoy":
            spec["offset"] = {"count": 1, "unit": "year"}
    return {"version": 1, "code": f"trend_{algorithm}", "name": algorithm, "description": "", "kind": "trend", "spec": spec}


class EngineRulesTest(unittest.TestCase):
    engine = get_engine()

    def test_empty_snapshots_are_accepted_for_every_source_kind_and_statistic(self):
        sources = [aggregate(name) for name in HOST["aggregations"]] + [trend(name) for name in self.engine.PROTOCOL_CONSTANTS["trendAlgorithms"]]
        sources.append({"version": 1, "code": "lookup_risk", "name": "risk", "description": "", "kind": "lookup",
                        "spec": {"provider": "risk", "config": {"model": "rules"}, "key": "user", "onMissing": {"mode": "fail"}}})
        rules = [{"field": f"{item['code']}.category" if item["kind"] == "trend" else item["code"], "operator": "notNull", "value": None} for item in sources]
        strategy = {**copy.deepcopy(SEED["strategies"][0]), "status": "online", "frequency": None,
                    "condition": {"combinator": "or", "not": False, "rules": rules}}
        compiled = self.engine.compile({"version": 1, "strategies": [strategy]}, HOST, sources)
        self.assertEqual(compiled["status"], "ok", compiled)
        record = {"user": "u-1", "amount": 5, "channel": "app", "region": "sh"}
        plan = self.engine.plan(compiled["compiled"], "order", "evt", record)
        by_code = {item["code"]: item for item in sources}
        at = "2026-01-01T00:00:00Z"
        variables = {}
        for item in plan["variables"]:
            definition = by_code[item["code"]]
            lookup = sample_value(provider_output(HOST, definition["spec"]["provider"], definition["spec"]["config"])) if definition["kind"] == "lookup" else None
            variables[item["code"]] = empty_snapshot(definition, item.get("definitionHash"), at, lookup)
        self.assertEqual(set(variables), set(by_code))
        step = self.engine.decide(compiled["compiled"], {
            "eventCode": "order", "eventId": "evt", "eventRecord": record, "snapshot": {"fields": {name: record[name] for name in plan["fields"]}, "variables": variables},
            "frequencyExecuted": [], "decidedAt": at, "pluginMode": "asConfigured"})
        self.assertEqual(step["status"], "done")

    def test_series_points_match_the_engine(self):
        short = trend("half")
        short["spec"]["range"] = {"count": 3, "unit": "day"}
        issue = next(item for item in self.engine.validate_variable(short, HOST, []) if item["code"] == "seriesPoints")
        self.assertEqual(issue["params"]["points"], series_points(short["spec"]))
        for name in self.engine.PROTOCOL_CONSTANTS["trendAlgorithms"]:
            self.assertEqual(uses_series(trend(name)["spec"]), "range" in trend(name)["spec"], name)
            self.assertEqual(self.engine.validate_variable(trend(name), HOST, []), [], name)

    def test_sample_values_are_accepted_defaults(self):
        for provider, item in HOST["providers"].items():
            for option in (item["config"][0]["options"] if item["config"] else [None]):
                config = {} if option is None else {item["config"][0]["key"]: option}
                definition = {"version": 1, "code": "probe", "name": "p", "description": "", "kind": "lookup",
                              "spec": {"provider": provider, "config": config, "key": "user",
                                       "onMissing": {"mode": "default", "value": sample_value(provider_output(HOST, provider, config))}}}
                self.assertEqual(self.engine.validate_variable(definition, HOST, []), [], (provider, option))


if __name__ == "__main__":
    unittest.main()
