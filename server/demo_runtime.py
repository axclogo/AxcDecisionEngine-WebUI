"""Lightweight deterministic variable state for the realtime Demo.
轻量实时 Demo 的确定性变量状态。

This module computes aggregate/lookup/trend snapshots only. Compilation, planning,
expression/script execution and deciding stay with the real Python engine.
本模块仅计算 aggregate/lookup/trend 快照；编译、规划、表达式/脚本执行与决策仍由
真实 Python 引擎完成。Preconditions, lag and plugin-provider I/O are not simulated; only `near` windows
are trimmed (`current`, `previous` and unbounded windows accumulate all history), and trends support count and sum.
不模拟前置条件、延迟及插件 provider I/O；仅裁剪 `near` 窗口（`current`、`previous` 与不限窗口累计全部历史），
趋势只支持次数与求和。

State and trace commit atomically; cancelled requests never advance stored state.
Ingest calls are serialized to avoid lost updates.
状态与回溯原子提交；取消请求不会推进已存状态。接入调用串行化以避免丢失更新。
"""
from __future__ import annotations

import copy
import threading
from functools import partial
from typing import TYPE_CHECKING

from .catalog import provider_output
from .engine_rules import (aggregate_snapshot, duration_seconds, lookup_snapshot, no_data_snapshot, sample_value,
                           series_points, trend_snapshot, uses_series)
from .protocol import APIProblem, issue, parse_time, stale_issue
from .script_runtime import Deadline
from .store import Store

if TYPE_CHECKING:
    from .decisions import DecisionRunner
    from .gate import HostState

MAX_STATE_ENTRIES = 5000


class DemoRuntime:
    def __init__(self, state: HostState, runner: DecisionRunner) -> None:
        self.state, self.runner = state, runner
        self._lock = threading.Lock()

    def _acquire(self, deadline: Deadline | None) -> None:
        # Polling makes lock waits cancellable within the shared stop budget.
        # 轮询取锁使等待可被共享停止预算取消。
        while not self._lock.acquire(timeout=0.01):
            if deadline is not None:
                deadline.check()

    @staticmethod
    def _group_key(record: dict, fields: list[str]) -> dict:
        return {field: record.get(field) for field in fields}

    @staticmethod
    def _empty_group(key: dict) -> dict:
        return {"key": key, "entries": []}

    def _advance(self, definition: dict, state: dict, event_code: str, record: dict,
                 decided_at: str) -> None:
        kind, spec = definition["kind"], definition["spec"]
        if kind == "aggregate":
            if event_code not in spec["events"]:
                return
            key = self._group_key(record, spec.get("groupBy", []))
            group = state.setdefault("groups", {}).setdefault(str(key), self._empty_group(key))
            value = record.get(spec.get("target")) if spec.get("target") else None
            group["entries"].append({"at": decided_at, "value": value})
            group["entries"] = group["entries"][-MAX_STATE_ENTRIES:]
        elif kind == "trend":
            scope = spec["scope"]
            if event_code not in scope["events"]:
                return
            key = self._group_key(record, scope.get("groupBy", []))
            # One bucket per event is enough for the Demo's simple sequence; the
            # newest bucket contains the current value and older buckets are zero.
            # 每个事件一个桶即可满足 Demo 简单序列；最新桶含当前值，旧桶为零。
            state.setdefault("groups", {}).setdefault(str(key), {"key": key, "total": 0})
            group = state["groups"][str(key)]
            if scope["function"] == "count":
                value = 1
            elif scope["function"] == "sum":
                target = record.get(scope.get("target"))
                value = target if isinstance(target, (int, float)) and not isinstance(target, bool) else 0
            else:
                raise APIProblem(422, "实时模拟的趋势只支持次数与求和", [
                    issue("type", ["spec", "scope", "function"], expected="count|sum", actual=scope["function"])])
            group["total"] = group.get("total", 0) + value
            group["current"] = value

    @staticmethod
    def _order_key(data_type: str | None):
        """Ordering for max/min: datetimes compare as instants, dates and numbers by value.
        max/min 的排序：日期时间按时刻比较，日期与数字按值比较。"""
        if data_type == "datetime":
            return lambda item: parse_time(item).timestamp()
        return lambda item: item
    def _snapshot_value(self, definition: dict, state: dict, plan_item: dict,
                        record: dict, decided_at: str) -> dict:
        """The variable's value for this event from the stored state, which already counts the event itself.
        The snapshot shapes come from engine_rules. / 由已含当前事件的状态得出取值；快照形状取自 engine_rules。"""
        kind, spec = definition["kind"], definition["spec"]
        definition_hash = plan_item.get("definitionHash")
        if kind == "lookup":
            provider, config = spec["provider"], spec["config"]
            # Fixed Demo providers: rules risk is stable and membership follows its source; no network calls.
            # 固定 Demo provider：规则风险分稳定，会员跟随配置数据源；无网络调用。
            if provider == "risk":
                return lookup_snapshot(88)
            if provider == "membership":
                return lookup_snapshot("gold" if config.get("source") == "crm" else "legacy")
            return lookup_snapshot(sample_value(provider_output(self.state.host, provider, config)))
        if kind == "aggregate":
            key = self._group_key(record, spec.get("groupBy", []))
            entries = state.get("groups", {}).get(str(key), {"entries": []})["entries"]
            window = spec.get("window", {})
            if window.get("type") == "near":
                cutoff = parse_time(decided_at).timestamp() - duration_seconds(window)
                entries = [entry for entry in entries if parse_time(entry["at"]).timestamp() > cutoff]
            function = spec["function"]
            values = [entry["value"] for entry in entries]
            snapshot = partial(aggregate_snapshot, function, definition_hash, decided_at, True)
            if function == "count":
                return snapshot(value=len(entries))
            if function == "sum":
                return snapshot(value=sum(item for item in values if isinstance(item, (int, float)) and not isinstance(item, bool)))
            if function == "distinct":
                # The current event is in the window, so its value has been seen. / 当前事件已在窗口内，其值已出现。
                return snapshot(value=len({str(item) for item in values}), current_seen=True)
            if function == "top_n":
                counts: dict[str, int] = {}
                for item in values:
                    counts[str(item)] = counts.get(str(item), 0) + 1
                ranked = sorted(counts, key=lambda item: (-counts[item], item))[:spec["topN"]]
                return snapshot(value=[{"value": item, "count": counts[item]} for item in ranked],
                                current_count=counts.get(str(record.get(spec.get("target"))), 0))
            present = [item for item in values if item is not None and not isinstance(item, bool)]
            if function == "last":
                return snapshot(value=values[-1]) if values and values[-1] is not None else no_data_snapshot(definition_hash, decided_at)
            if function in {"max", "min", "avg"}:
                if not present:
                    return no_data_snapshot(definition_hash, decided_at)
                if function == "avg":
                    return snapshot(total=sum(present), count=len(present))
                order = self._order_key(self.state.host["fields"].get(spec["target"], {}).get("dataType"))
                return snapshot(value=(max if function == "max" else min)(present, key=order))
            raise APIProblem(422, "实时模拟不支持该聚合函数", [
                issue("type", ["spec", "function"], expected="count|sum|distinct|last|top_n|max|min|avg")])
        if kind == "trend":
            key = self._group_key(record, spec["scope"].get("groupBy", []))
            group = state.get("groups", {}).get(str(key), {"total": 0, "current": 0})
            if uses_series(spec):
                series = [0] * series_points(spec)
                series[-1] = group.get("current", 0)
                return trend_snapshot(spec, definition_hash, decided_at, True, series=series)
            return trend_snapshot(spec, definition_hash, decided_at, True, current=group.get("total", 0), previous=0)
        # Never silently substitute sample data for unsupported realtime kinds. / 不静默用样例数据替代不支持的类型。
        raise APIProblem(422, "实时模拟仅支持 aggregate、lookup、trend 变量", [
            issue("type", ["kind"], expected="aggregate|lookup|trend", actual=kind)])

    def ingest(self, data: dict, deadline: Deadline | None = None) -> dict:
        """Decides one realtime event: advances the variable state, decides with it and stores both together.
        实时决策一条事件：推进变量状态、据此决策，并与回溯一起存储。"""
        if not isinstance(data, dict):
            raise APIProblem(422, "实时接入请求必须是对象", [
                {"code": "type", "path": [], "params": {"expected": "object"}}])
        if "snapshotVariables" in data:
            # Realtime snapshots are owned by this module, never by the client.
            # 实时快照由本模块计算，绝不接受客户端手填。
            raise APIProblem(422, "实时接入不允许手填变量快照", [
                {"code": "unknownKey", "path": ["snapshotVariables"], "params": {"key": "snapshotVariables"}}])
        if deadline is not None:
            deadline.check()
        self._acquire(deadline)
        try:
            if deadline is not None:
                deadline.check()
            event_code, record, _, _, decided_at = self.runner.read_input(data)
            # State, snapshots and trace share this one decision time. / 状态、快照与回溯共用同一决策时刻。
            data = {**data, "decidedAt": decided_at}
            definitions = self.state.store.variable_definitions()
            baseline_host = copy.deepcopy(self.state.host)
            states = self.state.store.demo_states()
            candidate = copy.deepcopy(states)
            for definition in definitions:
                candidate.setdefault(definition["code"], {})
                self._advance(definition, candidate[definition["code"]], event_code, record, decided_at)

            def snapshot(plan: dict, _definitions: list[dict], at: str) -> dict[str, dict]:
                if deadline is not None:
                    deadline.check()
                samples = {}
                for item in plan["variables"]:
                    definition = next(value for value in definitions if value["code"] == item["code"])
                    samples[item["code"]] = self._snapshot_value(definition, candidate[item["code"]], item, record, at)
                return samples

            def persist(conn) -> None:
                # A concurrent catalog/variable edit invalidates this computed
                # state; roll back both trace and state instead of reviving it.
                # 并发目录/变量编辑会使快照失效；同时回滚回溯与状态，避免复活旧状态。
                if Store.catalog(conn) != baseline_host or Store._variables(conn) != definitions:
                    raise APIProblem(409, "实时计算期间定义已变化，请重试", [stale_issue()])
                self.state.store.save_demo_state(conn, candidate, decided_at)

            return self.runner.decide(data, deadline, snapshots=snapshot, live=True, before_persist=persist)
        finally:
            self._lock.release()
