"""Lightweight deterministic variable state for the realtime Demo.
轻量实时 Demo 的确定性变量状态。

This module computes aggregate/lookup/trend snapshots only. Compilation, planning,
expression/script execution and deciding stay with the real Python engine.
本模块仅计算 aggregate/lookup/trend 快照；编译、规划、表达式/脚本执行与决策仍由
真实 Python 引擎完成。Preconditions, lag and plugin-provider I/O are not simulated.
不模拟前置条件、延迟及插件 provider I/O。

State and trace commit atomically; cancelled requests never advance stored state.
Ingest calls are serialized to avoid lost updates.
状态与回溯原子提交；取消请求不会推进已存状态。接入调用串行化以避免丢失更新。
"""
from __future__ import annotations

import copy
import threading
import time
from typing import TYPE_CHECKING, Any

from .script_runtime import Deadline, OperationCancelled

if TYPE_CHECKING:
    from .service import DecisionService

MAX_STATE_ENTRIES = 5000
UNITS = {"second": 1, "minute": 60, "hour": 3600, "day": 86400, "week": 604800,
         "month": 2592000, "quarter": 7776000, "year": 31536000}


class DemoRuntime:
    def __init__(self, service: DecisionService) -> None:
        self.service = service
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

    @staticmethod
    def _sample(definition: dict, plan_item: dict, decided_at: str, **values: Any) -> dict:
        sample = {"status": "ok", "watermark": decided_at, "includesCurrent": True, **values}
        # Lookup plans do not carry a definition hash; stateful kinds do.
        # lookup 计划不携带定义哈希；有状态类型则携带。
        if "definitionHash" in plan_item:
            sample["definitionHash"] = plan_item["definitionHash"]
        return sample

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
            value = record.get(scope.get("target")) if scope.get("target") else 0
            group["total"] = group.get("total", 0) + (value if isinstance(value, (int, float)) and not isinstance(value, bool) else 0)
            group["current"] = value if isinstance(value, (int, float)) and not isinstance(value, bool) else 0

    @staticmethod
    def _points(spec: dict) -> int:
        return max(1, int(spec["range"]["count"] * UNITS[spec["range"]["unit"]] /
                           (spec["interval"]["count"] * UNITS[spec["interval"]["unit"]])))

    def _snapshot_value(self, definition: dict, state: dict, plan_item: dict,
                        record: dict, decided_at: str) -> dict:
        from .service import APIProblem, issue, parse_time

        kind, spec = definition["kind"], definition["spec"]
        if kind == "lookup":
            provider, config = spec["provider"], spec["config"]
            # Fixed Demo providers: rules risk is stable and membership follows
            # its configured source. No network or fabricated engine trace.
            # 固定 Demo provider：规则风险分稳定，会员跟随配置数据源；无网络调用。
            if provider == "risk":
                value = 88
            elif provider == "membership":
                value = "gold" if config.get("source") == "crm" else "legacy"
            else:
                output = self.service.host["providers"][provider]["outputType"]
                data_type = output.get("map", {}).get(
                    config.get(output.get("byConfigKey")), output.get("default", output))["type"]
                value = {"string": "", "number": 0, "boolean": False, "array": [], "enum": "",
                         "date": "", "datetime": ""}[data_type]
            return self._sample(definition, plan_item, decided_at, value=value)
        if kind == "aggregate":
            key = self._group_key(record, spec.get("groupBy", []))
            group = state.get("groups", {}).get(str(key), {"key": key, "entries": []})
            entries = group["entries"]
            window = spec.get("window", {})
            if window.get("type") == "near":
                seconds = window["count"] * UNITS[window["unit"]]
                cutoff = parse_time(decided_at).timestamp() - seconds
                entries = [entry for entry in entries if parse_time(entry["at"]).timestamp() > cutoff]
            function = spec["function"]
            values = [entry["value"] for entry in entries]
            if function == "count":
                value = len(entries)
            elif function == "sum":
                value = sum(item for item in values if isinstance(item, (int, float)) and not isinstance(item, bool))
            elif function == "distinct":
                value = len({str(item) for item in values})
            elif function == "last":
                value = values[-1] if values else None
            elif function == "top_n":
                counts: dict[str, int] = {}
                for item in values:
                    counts[str(item)] = counts.get(str(item), 0) + 1
                limit = spec.get("topN", window.get("topN", 10))
                value = sorted(counts, key=lambda item: (-counts[item], item))[:limit]
            else:
                raise APIProblem(422, "实时模拟不支持该聚合函数", [
                    issue("type", ["spec", "function"], expected="count|sum|distinct|last|top_n")])
            return self._sample(definition, plan_item, decided_at, value=value)
        if kind == "trend":
            scope = spec["scope"]
            key = self._group_key(record, scope.get("groupBy", []))
            group = state.get("groups", {}).get(str(key), {"key": key, "total": 0, "current": 0})
            if spec["algorithm"] in {"mom", "yoy"}:
                return self._sample(definition, plan_item, decided_at,
                                    current=group.get("total", 0), previous=0)
            series = [0] * self._points(spec)
            series[-1] = group.get("current", 0)
            return self._sample(definition, plan_item, decided_at, series=series)
        # Never silently substitute sample data for unsupported realtime kinds.
        # 不静默用样例数据替代不支持的实时类型。
        raise APIProblem(422, "实时模拟仅支持 aggregate、lookup、trend 变量", [
            issue("type", ["kind"], expected="aggregate|lookup|trend", actual=kind)])

    def ingest(self, data: dict, deadline: Deadline | None = None) -> dict:
        from .service import APIProblem, stale_issue
        from .store import Store

        self.service.initialize()
        if not isinstance(data, dict):
            raise APIProblem(422, "实时接入请求必须是对象", [
                {"code": "type", "path": [], "params": {"expected": "object"}}])
        if "snapshotVariables" in data:
            # Realtime snapshots are owned by this module, never by the client.
            # 实时快照由本模块计算，绝不接受客户端手填。
            raise APIProblem(422, "实时接入不允许手填变量快照", [
                {"code": "lockedField", "path": ["snapshotVariables"], "params": {}}])
        if deadline is not None:
            deadline.check()
        self._acquire(deadline)
        try:
            if deadline is not None:
                deadline.check()
            event_code, record, include_draft, _, decided_at = self.service._validate_simulation(data)
            definitions = self.service.store.variable_definitions()
            baseline_host = copy.deepcopy(self.service.host)
            states = self.service.store.demo_states()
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
                self.service.store.save_demo_state(conn, candidate, decided_at)

            detail = self.service.run_simulation(
                data, deadline, snapshot_provider=snapshot, before_persist=persist,
            )
            return detail
        except OperationCancelled:
            raise
        finally:
            self._lock.release()
