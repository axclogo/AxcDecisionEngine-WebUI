"""Engine rules the engine does not publish yet, copied once for the reference host. The engine stays the judge;
these only build inputs it accepts. Each rule is listed in docs/ENGINE-REQUESTS.md, is checked against the engine by
server/tests/test_engine_rules.py, and is deleted once the engine exports it. No other module restates them.
引擎尚未公开的规则在参考宿主中的唯一副本；由测试对照引擎验证，引擎公开后删除。其他模块不得重复这些规则。"""
from __future__ import annotations

import math
from typing import Any

UNIT_SECONDS = {"second": 1, "minute": 60, "hour": 3600, "day": 86400, "week": 604800,
                "month": 2592000, "quarter": 7776000, "year": 31536000}
SERIES_ALGORITHMS = {"half", "slope", "streak"}
NO_DATA_FUNCTIONS = {"last", "max", "min", "avg"}
# Plugin outputs are read in postconditions as fields with this prefix; they are not event fields.
PLUGIN_FIELD_PREFIX = "plugin."


def duration_seconds(duration: dict) -> int:
    return duration["count"] * UNIT_SECONDS[duration["unit"]]


def series_points(spec: dict) -> int:
    """Points of a series trend: range / interval, rounded half up. / 序列点数：range / interval 四舍五入。"""
    return math.floor(duration_seconds(spec["range"]) / duration_seconds(spec["interval"]) + 0.5)


def uses_series(spec: dict) -> bool:
    return spec["algorithm"] in SERIES_ALGORITHMS


def sample_value(output: dict) -> Any:
    """A value the engine accepts for `output`: the first enum option, parseable dates. / 引擎接受的示例值。"""
    if output["type"] == "enum":
        return (output.get("options") or [""])[0]
    return {"boolean": False, "number": 0, "array": [], "date": "1970-01-01",
            "datetime": "1970-01-01T00:00:00Z"}.get(output["type"], "")


# Snapshot shapes / 快照形状 -----------------------------------------------------
def lookup_snapshot(value: Any) -> dict:
    return {"status": "ok", "value": value}


def no_data_snapshot(definition_hash: str | None, watermark: str) -> dict:
    """An aggregate whose window has no value yet (last/max/min/avg only): just status, watermark and hash."""
    return {"status": "none", "watermark": watermark, "definitionHash": definition_hash}


def aggregate_snapshot(function: str, definition_hash: str | None, watermark: str, includes_current: bool, *,
                       value: Any = None, total: float = 0, count: int = 0, current_seen: bool = False, current_count: int = 0) -> dict:
    """An aggregate with data: `avg` carries `sum` and `count`; the others `value`; `distinct` adds whether the current
    event's target was already seen, `top_n` how often it was counted. / 有数据的累计快照。"""
    base = {"status": "ok", "watermark": watermark, "definitionHash": definition_hash, "includesCurrent": includes_current}
    if function == "avg":
        return {**base, "sum": total, "count": count}
    snapshot = {**base, "value": value}
    if function == "distinct":
        snapshot["currentSeen"] = current_seen
    if function == "top_n":
        snapshot["currentCount"] = current_count
    return snapshot


def trend_snapshot(spec: dict, definition_hash: str | None, watermark: str, includes_current: bool, *,
                   series: list | None = None, current: float = 0, previous: float = 0) -> dict:
    """A trend: series algorithms carry `series` (one value per point), period algorithms `current` and `previous`."""
    base = {"status": "ok", "watermark": watermark, "definitionHash": definition_hash, "includesCurrent": includes_current}
    if uses_series(spec):
        return {**base, "series": series if series is not None else [0] * series_points(spec)}
    return {**base, "current": current, "previous": previous}


def empty_snapshot(definition: dict, definition_hash: str | None, watermark: str, lookup_value: Any) -> dict:
    """The snapshot of a source variable with nothing counted yet. / 尚无数据的源变量快照。"""
    kind, spec = definition["kind"], definition["spec"]
    if kind == "lookup":
        return lookup_snapshot(lookup_value)
    if kind == "aggregate":
        function = spec["function"]
        if function in NO_DATA_FUNCTIONS:
            return no_data_snapshot(definition_hash, watermark)
        return aggregate_snapshot(function, definition_hash, watermark, False, value=[] if function == "top_n" else 0)
    return trend_snapshot(spec, definition_hash, watermark, False)
