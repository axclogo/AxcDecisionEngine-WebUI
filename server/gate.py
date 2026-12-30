"""The engine gates every write passes: validation, tests, dependency impact and the stale-write check.
所有写入经过的引擎门禁：校验、测试、依赖影响面与并发写检查。"""
from __future__ import annotations

import sqlite3
from typing import Any

from .engine import engine_input_issue, get_engine
from .protocol import APIProblem, affected, check_deadline, issue, stale_issue
from .script_runtime import Deadline, OperationCancelled, QuickJSRuntime
from .store import Store, dumps

TESTS_FAILED = issue("testsFailed", ["spec", "tests"])


class HostState:
    """What every resource reads: the store, the current host catalog and the script runtime.
    各资源共享的状态：存储、当前宿主目录与脚本运行时。"""

    def __init__(self, store: Store) -> None:
        self.store = store
        self.host: dict = store.read_catalog()
        self.runtime: QuickJSRuntime | None = None

    def reload_host(self) -> None:
        self.host = self.store.read_catalog()


class Gate:
    def __init__(self, state: HostState) -> None:
        self.state = state

    @staticmethod
    def engine_problem(message: str, exc: Exception) -> APIProblem:
        """A structured engine input error becomes a 422; anything else propagates as a server error."""
        try:
            engine_issue = engine_input_issue(exc)
        except ValueError:
            raise exc
        return APIProblem(422, message, [engine_issue])

    @staticmethod
    def _issues(value: Any) -> list[dict]:
        if not isinstance(value, list) or any(
            not isinstance(item, dict) or not isinstance(item.get("code"), str)
            or not isinstance(item.get("path"), list) or not isinstance(item.get("params"), dict)
            for item in value
        ):
            raise RuntimeError("Python 引擎校验接口未返回 Issue[]")
        return value

    def _call(self, message: str, run):
        try:
            return run(get_engine())
        except (APIProblem, OperationCancelled):
            raise
        except Exception as exc:
            raise self.engine_problem(message, exc) from exc

    # Validation / 校验 ------------------------------------------------------
    def validate_host(self, host: dict) -> list[dict]:
        return self._issues(self._call("宿主目录校验失败", lambda engine: engine.validate_host(host)))

    def validate_variable(self, definition: dict, definitions: list[dict], host: dict | None = None) -> list[dict]:
        others = [item for item in definitions if item.get("code") != definition.get("code")]
        return self._issues(self._call("变量校验失败", lambda engine: engine.validate_variable(definition, host or self.state.host, others)))

    def validate_set(self, strategies: list[dict], definitions: list[dict], host: dict | None = None) -> list[dict]:
        return self._issues(self._call("决策集校验失败", lambda engine: engine.validate_decision_set(
            {"version": 1, "strategies": strategies}, host or self.state.host, definitions)))

    def strategy_issues(self, group: list[dict], definitions: list[dict], host: dict | None = None, *, candidate: str | None = None,
                        codes: set[str] | None = None) -> list[dict]:
        """Issues of one event's set: those of `candidate` relative to it, those of the others (limited to `codes`)
        as ['affected', <code>, ...]. / 一个事件的决策集问题：候选策略的问题相对其自身，其余为 affected。"""
        issues = self.validate_set(group, definitions, host)
        problems: list[dict] = []
        for index, strategy in enumerate(group):
            own = [{**item, "path": item["path"][2:]} for item in issues if item.get("path", [])[:2] == ["strategies", index]]
            if strategy["code"] == candidate:
                problems = own + problems
            elif codes is None or strategy["code"] in codes:
                problems.extend(affected(own, strategy["code"]))
        return problems

    def run_tests(self, definition: dict, definitions: list[dict], deadline: Deadline | None = None) -> list[dict]:
        if definition["kind"] not in {"expression", "script"}:
            return []
        check_deadline(deadline)
        runtime = self.state.runtime if definition["kind"] == "script" else None
        others = [item for item in definitions if item.get("code") != definition.get("code")]

        def run(engine):
            if runtime is not None:
                return engine.run_variable_tests(definition, self.state.host, others, runtime)
            return engine.run_variable_tests(definition, self.state.host, others)
        results = self._call("变量测试运行失败", run)
        check_deadline(deadline)
        return results

    @staticmethod
    def tests_passed(definition: dict, results: list[dict]) -> list[dict]:
        if definition["kind"] in {"expression", "script"} and (not results or any(not item.get("pass") for item in results)):
            return [TESTS_FAILED]
        return []

    # Dependencies and impact / 依赖与影响面 -----------------------------------
    def variable_dependencies(self, definition: dict, definitions: list[dict], host: dict | None = None) -> dict:
        others = [item for item in definitions if item.get("code") != definition.get("code")]
        return self._call("依赖分析失败", lambda engine: engine.variable_dependencies(definition, host or self.state.host, others))

    def strategy_dependencies(self, strategy: dict, definitions: list[dict], host: dict | None = None) -> dict:
        return self._call("策略依赖分析失败", lambda engine: engine.strategy_dependencies(strategy, host or self.state.host, definitions))

    def dependents(self, code: str, definitions: list[dict], deadline: Deadline | None = None) -> set[str]:
        """Every variable that depends on `code`, directly or through other variables. / 直接或间接依赖 `code` 的变量。"""
        direct: dict[str, set[str]] = {}
        for candidate in definitions:
            check_deadline(deadline)
            direct[candidate["code"]] = set(self.variable_dependencies(candidate, definitions).get("variables", []))
        found: set[str] = set()
        frontier = {code}
        while frontier:
            frontier = {item for item, uses in direct.items() if item != code and item not in found and uses & frontier}
            found |= frontier
        return found

    def impact(self, definitions: list[dict], strategies: list[dict], changed: set[str], deadline: Deadline | None = None,
               *, current: list[dict] | None = None) -> list[dict]:
        """Issues, as `affected`, of the variables and strategies that depend on the `changed` variables once
        `definitions` replace the `current` (stored) ones. Who depends on whom is read from the stored definitions:
        a change may break its users, and the engine analyses only valid definitions.
        以已存定义确定依赖关系，再用变更后的 `definitions` 校验依赖方，结果为 affected。"""
        current = definitions if current is None else current
        dependents = set().union(*(self.dependents(code, current, deadline) for code in changed)) if changed else set()
        problems = []
        for definition in sorted(definitions, key=lambda item: item["code"]):
            if definition["code"] in dependents:
                problems.extend(affected(self.validate_variable(definition, definitions), definition["code"]))
        variables = changed | dependents
        users = set()
        for strategy in strategies:
            check_deadline(deadline)
            if variables.intersection(self.strategy_dependencies(strategy, current).get("variables", [])):
                users.add(strategy["code"])
        for event in sorted({item["event"] for item in strategies if item["code"] in users}):
            group = [item for item in strategies if item["event"] == event]
            problems.extend(self.strategy_issues(group, definitions, codes=users))
        return problems

    def references(self, definitions: list[dict], strategies: list[dict]) -> dict[str, set[str]]:
        """Who uses each variable: strategies and other variables. / 每个变量的引用方。"""
        found: dict[str, set[str]] = {}
        for strategy in strategies:
            for code in self.strategy_dependencies(strategy, definitions).get("variables", []):
                found.setdefault(code, set()).add(f"策略 {strategy['code']}")
        for definition in definitions:
            for code in self.variable_dependencies(definition, definitions).get("variables", []):
                found.setdefault(code, set()).add(f"变量 {definition['code']}")
        return found

    # Stale writes / 并发写 ----------------------------------------------------
    @staticmethod
    def snapshot_key(definitions: list[dict], strategies: list[dict], host: dict | None) -> str:
        return dumps({"variables": definitions, "strategies": strategies, "host": host})

    def baseline(self) -> tuple[list[dict], list[dict], str]:
        """The definitions a write validates against, and the key that proves they did not change before it commits."""
        definitions, strategies = self.state.store.decision_snapshot()
        return definitions, strategies, self.snapshot_key(definitions, strategies, self.state.host)

    @staticmethod
    def assert_unchanged(conn: sqlite3.Connection, expected: str) -> None:
        if Gate.snapshot_key(Store._variables(conn), Store._strategies(conn), Store.catalog(conn)) != expected:
            raise APIProblem(409, "校验期间数据已变化，请刷新后重试", [stale_issue()])
