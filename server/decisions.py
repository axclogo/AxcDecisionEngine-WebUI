"""Deciding events and reading stored decisions. Simulation and realtime ingest share one path: compile the set,
plan the event, gather snapshots and frequency state, decide (answering plugin requests), store the decision.
决策与回溯：模拟与实时接入共用同一路径——编译、规划、收集快照与频控状态、决策（应答插件请求）、存储。"""
from __future__ import annotations

import copy
import json
import sqlite3
from datetime import timedelta
from typing import Any, Callable
from uuid import uuid4

from .engine import get_engine
from .catalog import provider_output
from .engine_rules import PLUGIN_FIELD_PREFIX, duration_seconds, empty_snapshot, sample_value
from .gate import Gate, HostState
from .protocol import MAX_EVENT_RECORD_BYTES, MAX_SNAPSHOT_BYTES, RFC3339, APIProblem, check_deadline, issue, parse_time, rfc3339, utc_now, write_timeout
from .script_runtime import Deadline, OperationCancelled
from .store import dumps

SnapshotSource = Callable[[dict, list[dict], str], "dict[str, dict]"]
MAX_PAUSES = 1000
MAX_TRACE_RANGE = timedelta(days=3)


def _json_size(value: Any, path: list[str], limit: int) -> list[dict]:
    try:
        size = len(dumps(value).encode("utf-8"))
    except (TypeError, ValueError):
        return [issue("type", path, expected="JSON")]
    return [issue("tooLarge", path, maxBytes=limit, actualBytes=size)] if size > limit else []


class DecisionRunner:
    def __init__(self, state: HostState, gate: Gate, plugins: dict) -> None:
        self.state, self.gate, self.plugins = state, gate, plugins

    def read_input(self, data: Any) -> tuple[str, dict, bool, str, str]:
        """The checked event, record, draft flag, plugin mode and decision time of a decision request."""
        if not isinstance(data, dict):
            raise APIProblem(422, "模拟请求必须是对象", [issue("type", [], expected="object")])
        problems = []
        event_code = data.get("eventCode")
        if not isinstance(event_code, str):
            problems.append(issue("type", ["eventCode"], expected="string"))
        elif event_code not in self.state.host["events"]:
            problems.append(issue("unknownEvent", ["eventCode"], event=event_code))
        record = data.get("eventRecord")
        if not isinstance(record, dict):
            problems.append(issue("type", ["eventRecord"], expected="object"))
        else:
            problems.extend(_json_size(record, ["eventRecord"], MAX_EVENT_RECORD_BYTES))
        include_draft = data.get("includeDraft", False)
        if not isinstance(include_draft, bool):
            problems.append(issue("type", ["includeDraft"], expected="boolean"))
        plugin_mode = data.get("pluginMode", "asConfigured")
        if plugin_mode not in ("asConfigured", "allLazy", "allEager"):
            problems.append(issue("type", ["pluginMode"], expected="asConfigured|allLazy|allEager"))
        decided_at = utc_now()
        if "decidedAt" in data:
            try:
                decided_at = rfc3339(parse_time(data["decidedAt"]))
            except (ValueError, TypeError, OverflowError):
                problems.append(issue("type", ["decidedAt"], expected="RFC 3339"))
        if "snapshotVariables" in data:
            snapshot = data["snapshotVariables"]
            if not isinstance(snapshot, dict):
                problems.append(issue("type", ["snapshotVariables"], expected="object"))
            else:
                problems.extend(_json_size(snapshot, ["snapshotVariables"], MAX_SNAPSHOT_BYTES))
        if problems:
            raise APIProblem(422, "模拟输入不合法", problems)
        return event_code, record, include_draft, plugin_mode, decided_at

    def _resolve(self, compiled: dict, step: dict, deadline: Deadline | None) -> dict:
        """Answers plugin requests from the host's fixed plugin results until the engine is done."""
        engine = get_engine()
        for _ in range(MAX_PAUSES):
            if step.get("status") != "paused":
                break
            check_deadline(deadline)
            replies = [
                {"requestId": request["requestId"], "status": "ok", "result": copy.deepcopy(self.plugins[request.get("plugin")])}
                if request.get("plugin") in self.plugins else
                {"requestId": request["requestId"], "status": "failed", "error": f"参考宿主没有插件 {request.get('plugin')} 的固定 fixture"}
                for request in step.get("requests", [])
            ]
            step = engine.resume(compiled, step["state"], replies, self.state.runtime)
        else:
            raise RuntimeError("插件暂停次数异常，已中止决策")
        if step.get("status") != "done":
            raise RuntimeError("Python 引擎返回了未知的 Step 状态")
        return step["result"]

    def decide(self, data: Any, deadline: Deadline | None = None, *, snapshots: SnapshotSource | None = None,
               live: bool = False, before_persist: Callable[[sqlite3.Connection], None] | None = None) -> dict:
        """Decides one event and stores it. Every source variable starts from its empty snapshot; the request's
        `snapshotVariables` or the realtime `snapshots` replace them. Frequency controls that already ran for the
        event's key are skipped; a `live` decision also records its own frequency marks.
        决策并存储一条事件：源变量默认空快照，可被请求或实时快照替换；已执行过的频控跳过；实时决策记录自己的频控标记。"""
        event_code, event_record, include_draft, plugin_mode, decided_at = self.read_input(data)
        check_deadline(deadline)
        engine = get_engine()
        # Live decisions and simulations are told apart by source and by id prefix. / 实时决策与模拟按来源和编号前缀区分。
        event_id = f"{'evt' if live else 'sim'}-{uuid4()}"
        definitions, strategies = self.state.store.decision_snapshot()
        if include_draft:
            for strategy in strategies:
                if strategy["status"] == "draft":
                    strategy["status"] = "trial"
        # The stored decision keeps only the strategies that were compiled. / 回溯只保留参与编译的策略。
        compiled_strategies = copy.deepcopy([item for item in strategies if item["status"] in {"trial", "online"}])
        at = parse_time(decided_at).timestamp()
        try:
            compiled_result = engine.compile({"version": 1, "strategies": strategies}, self.state.host, definitions)
            if compiled_result.get("status") != "ok":
                raise APIProblem(422, "决策集编译失败", self.gate._issues(compiled_result.get("issues")))
            compiled = compiled_result["compiled"]
            check_deadline(deadline)
            plan = engine.plan(compiled, event_code, event_id, event_record)
            by_code = {item["code"]: item for item in definitions}
            variables = {item["code"]: self._empty_snapshot(by_code[item["code"]], item.get("definitionHash"), decided_at) for item in plan["variables"]}
            if data.get("snapshotVariables") is not None:
                variables.update(data["snapshotVariables"])
            if snapshots is not None:
                check_deadline(deadline)
                computed = snapshots(plan, definitions, decided_at)
                problems = _json_size(computed, ["snapshotVariables"], MAX_SNAPSHOT_BYTES)
                if problems:
                    raise APIProblem(422, "实时变量状态不合法", problems)
                variables.update(computed)
            fields = {name: event_record[name] for name in plan["fields"] if name in event_record and not name.startswith(PLUGIN_FIELD_PREFIX)}
            check_deadline(deadline)
            step = engine.decide(compiled, {
                "eventCode": event_code, "eventId": event_id, "eventRecord": event_record,
                "snapshot": {"fields": fields, "variables": variables},
                "frequencyExecuted": self.state.store.executed_frequencies(plan["frequency"], at),
                "decidedAt": decided_at, "pluginMode": plugin_mode,
            }, self.state.runtime)
            result = self._resolve(compiled, step, deadline)
        except (APIProblem, OperationCancelled):
            raise
        except Exception as exc:
            raise self.gate.engine_problem("决策执行失败", exc) from exc
        detail = {"eventCode": event_code, "eventId": event_id, "source": "live" if live else "simulation", "eventRecord": event_record,
                  "result": result, "strategies": compiled_strategies, "variables": definitions}

        def persist(conn: sqlite3.Connection) -> None:
            # Once cancellation is observed, nothing is stored. / 一旦观察到取消，不再存储任何内容。
            check_deadline(deadline)
            if before_persist is not None:
                before_persist(conn)
            if live:
                self.state.store.save_frequency_marks(conn, result.get("frequencyMarks", []), at, duration_seconds)
        self.state.store.add_event(detail, before_write=persist, timeout_ms=write_timeout(deadline))
        return detail

    def _empty_snapshot(self, definition: dict, definition_hash: str | None, watermark: str) -> dict:
        spec = definition["spec"]
        lookup_value = sample_value(provider_output(self.state.host, spec["provider"], spec["config"])) if definition["kind"] == "lookup" else None
        return empty_snapshot(definition, definition_hash, watermark, lookup_value)

    def events(self, page: int, page_size: int, filters: dict) -> dict:
        try:
            start, end = parse_time(filters["from"]), parse_time(filters["to"])
        except (ValueError, TypeError, KeyError) as exc:
            raise APIProblem(422, "from、to 必须是带时区的 RFC 3339 时间", [
                issue("type", [key], expected="RFC 3339") for key in ("from", "to")
                if not isinstance(filters.get(key), str) or not RFC3339.fullmatch(filters[key])
            ] or [issue("type", ["from"], expected="RFC 3339")]) from exc
        if start >= end:
            raise APIProblem(422, "from 必须早于 to", [issue("rangeOrder", ["to"])])
        if end - start > MAX_TRACE_RANGE:
            raise APIProblem(422, "时间范围最长 3 天", [issue("rangeTooLong", ["to"], maxSeconds=int(MAX_TRACE_RANGE.total_seconds()))])
        return self.state.store.list_events({**filters, "from": rfc3339(start), "to": rfc3339(end)}, page, page_size)

    def detail(self, event_id: str) -> dict:
        detail = self.state.store.get_event(event_id)
        if detail is None:
            raise APIProblem(404, f"事件不存在：{event_id}")
        return detail

    def hits(self, code: str, page: int, page_size: int) -> dict:
        if self.state.store.get_strategy(code) is None:
            raise APIProblem(404, f"策略不存在：{code}")
        return self.state.store.list_strategy_hits(code, page, page_size)


def load_plugins(path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))
