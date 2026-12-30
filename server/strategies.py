"""Strategies: list, read, write, status, priority and delete. A strategy is validated as part of its event's set;
the write's own issues are relative to the strategy, issues it causes in the others are `affected`.
策略的增删改查、状态与优先级；按所属事件的整个决策集校验，自身问题相对策略本身，波及其他策略的为 affected。"""
from __future__ import annotations

import copy
import sqlite3
from typing import Any

from .engine import get_engine
from .gate import Gate, HostState
from .protocol import ACTOR, APIProblem, check_deadline, issue, stale_issue, utc_now, write_timeout
from .script_runtime import Deadline
from .store import TRANSITIONS, dumps


class StrategyService:
    def __init__(self, state: HostState, gate: Gate) -> None:
        self.state, self.gate = state, gate

    def list(self, page: int, page_size: int, q: str | None, event: str | None, status: str | None) -> dict:
        return self.state.store.list_strategies(page, page_size, q, event, status)

    def definitions(self, event: str | None) -> list[dict]:
        return [item for item in self.state.store.all_strategies() if event is None or item["event"] == event]

    def get(self, code: str) -> dict:
        record = self.state.store.get_strategy(code)
        if record is None:
            raise APIProblem(404, f"策略不存在：{code}")
        return record

    def log(self, code: str, page: int, page_size: int) -> dict:
        self.get(code)
        return self.state.store.get_log("strategy", code, page, page_size)

    def _issues(self, candidate: dict, strategies: list[dict], definitions: list[dict]) -> list[dict]:
        group = [candidate] + [item for item in strategies if item["event"] == candidate["event"] and item["code"] != candidate["code"]]
        return self.gate.strategy_issues(group, definitions, candidate=candidate["code"])

    def _write(self, code: str, old: dict | None, candidate: dict, baseline: str, action: str, summary: str, deadline: Deadline | None,
               version: str | None = None) -> dict:
        check_deadline(deadline)
        now = utc_now()
        try:
            with self.state.store.write(timeout_ms=write_timeout(deadline)) as conn:
                self.gate.assert_unchanged(conn, baseline)
                check_deadline(deadline)
                if old is None:
                    conn.execute("INSERT INTO strategies VALUES (?,?,?,?,?)", (code, dumps(candidate), now, now, ACTOR))
                else:
                    row = conn.execute("SELECT strategy,updated_at FROM strategies WHERE code=?", (code,)).fetchone()
                    if row is None or row["strategy"] != dumps(old) or (version is not None and row["updated_at"] != version):
                        raise APIProblem(409, "策略旧值已变化，请刷新后重试", [stale_issue()])
                    conn.execute("UPDATE strategies SET strategy=?,updated_at=?,updated_by=? WHERE code=?", (dumps(candidate), now, ACTOR, code))
                self.state.store.log(conn, "strategy", code, now, action, summary)
        except sqlite3.IntegrityError as exc:
            raise APIProblem(409, f"策略编码已存在：{code}") from exc
        return self.get(code)

    def create(self, strategy: Any, deadline: Deadline | None = None) -> dict:
        check_deadline(deadline)
        definitions, strategies, baseline = self.gate.baseline()
        if not isinstance(strategy, dict):
            raise APIProblem(422, "策略必须是对象", [issue("type", [], expected="object")])
        problems = [issue("type", [key], expected="string") for key in ("code", "event") if not isinstance(strategy.get(key), str)]
        if problems:
            raise APIProblem(422, "策略校验未通过", problems)
        code = strategy["code"]
        if any(item["code"] == code for item in strategies):
            raise APIProblem(409, f"策略编码已存在：{code}")
        # A new strategy always starts as a draft. / 新策略一律从草稿开始。
        candidate = {**copy.deepcopy(strategy), "status": "draft"}
        problems = self._issues(candidate, strategies, definitions)
        if problems:
            raise APIProblem(422, "策略校验未通过", problems)
        return self._write(code, None, candidate, baseline, "create", f"创建策略 {code}（draft）", deadline)

    def _stored(self, code: str) -> tuple[list[dict], list[dict], str, dict]:
        definitions, strategies, baseline = self.gate.baseline()
        old = next((item for item in strategies if item["code"] == code), None)
        if old is None:
            raise APIProblem(404, f"策略不存在：{code}")
        return definitions, strategies, baseline, old

    def update(self, code: str, strategy: Any, version: str | None = None, deadline: Deadline | None = None) -> dict:
        """Edits the configuration; event, code and mode are fixed, and status and priority have their own routes.
        `version` is the `updatedAt` the editor started from; a different stored version is a lost update (409)."""
        check_deadline(deadline)
        definitions, strategies, baseline, old = self._stored(code)
        if version is not None and version != self.get(code)["updatedAt"]:
            raise APIProblem(409, "策略已被其他人修改，请刷新后重试", [stale_issue()])
        if not isinstance(strategy, dict):
            raise APIProblem(422, "策略必须是对象", [issue("type", [], expected="object")])
        problems = [issue("lockedField", [key], key=key) for key in ("event", "code", "mode") if strategy.get(key) != old[key]]
        candidate = {**copy.deepcopy(strategy), "status": old["status"], "priority": old["priority"]}
        if not problems:
            problems = self._issues(candidate, strategies, definitions)
        if problems:
            raise APIProblem(422, "策略校验未通过", problems)
        return self._write(code, old, candidate, baseline, "update", f"更新策略 {code}", deadline, version)

    def set_status(self, code: str, status: Any, deadline: Deadline | None = None) -> dict:
        check_deadline(deadline)
        definitions, strategies, baseline, old = self._stored(code)
        if not isinstance(status, str) or status not in TRANSITIONS[old["status"]]:
            raise APIProblem(409, f"策略状态不能从 {old['status']} 转为 {status}")
        candidate = {**copy.deepcopy(old), "status": status}
        # Only strategies that run are compiled, so only they must validate. / 只有会执行的状态需要通过校验。
        problems = self._issues(candidate, strategies, definitions) if status in {"trial", "online"} else []
        if problems:
            raise APIProblem(422, "状态变更后的决策集校验未通过", problems)
        return self._write(code, old, candidate, baseline, "status", f"策略 {code} status → {status}", deadline)

    def set_priority(self, code: str, priority: Any, deadline: Deadline | None = None) -> dict:
        check_deadline(deadline)
        definitions, strategies, baseline, old = self._stored(code)
        low, high = get_engine().PROTOCOL_CONSTANTS["limits"]["strategyPriority"]
        if isinstance(priority, float) and priority.is_integer():
            priority = int(priority)
        if isinstance(priority, bool) or not isinstance(priority, int) or not low <= priority <= high:
            raise APIProblem(422, f"优先级必须是 {low}–{high} 的整数", [issue("outOfRange", ["priority"], min=low, max=high)])
        candidate = {**copy.deepcopy(old), "priority": priority}
        problems = self._issues(candidate, strategies, definitions)
        if problems:
            raise APIProblem(422, "优先级变更后的决策集校验未通过", problems)
        return self._write(code, old, candidate, baseline, "priority", f"策略 {code} priority → {priority}", deadline)

    def delete(self, code: str) -> None:
        _, _, baseline, old = self._stored(code)
        if old["status"] in {"trial", "online"}:
            raise APIProblem(409, "trial、online 策略不能删除，请先下线")
        with self.state.store.write() as conn:
            self.gate.assert_unchanged(conn, baseline)
            conn.execute("DELETE FROM strategies WHERE code=?", (code,))
            self.state.store.log(conn, "strategy", code, utc_now(), "remove", f"删除策略 {code}")
