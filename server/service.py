"""Protocol use cases: validation gates, impact analysis and simulation persistence.
协议用例：校验门禁、影响面分析与模拟持久化。"""
from __future__ import annotations

import copy
import json
import math
import re
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Callable
from uuid import uuid4

from .engine import engine_input_issue, get_engine
from .script_runtime import Deadline, OperationCancelled, QuickJSRuntime
from .store import SERVER_DIR, TRANSITIONS, Store, dumps

ACTOR = "reference"
TESTS_FAILED = {"code": "testsFailed", "path": ["spec", "tests"], "params": {}}
MAX_EVENT_RECORD_BYTES = 64 * 1024
MAX_SNAPSHOT_BYTES = 256 * 1024
RFC3339 = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$")


class APIProblem(Exception):
    def __init__(self, status: int, error: str, issues: list[dict] | None = None) -> None:
        super().__init__(error)
        self.status, self.error, self.issues = status, error, issues

    @property
    def response_issues(self) -> list[dict]:
        if self.issues is not None:
            return self.issues
        return [issue("invalid", [])] if self.status == 422 else []


def issue(code: str, path: list, **params: Any) -> dict:
    return {"code": code, "path": path, "params": params}


def utc_now() -> str:
    return rfc3339(datetime.now(timezone.utc))


def rfc3339(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse_time(value: str) -> datetime:
    if not isinstance(value, str) or not RFC3339.fullmatch(value):
        raise ValueError("RFC 3339 时间必须带时区")
    text = value[:-1] + "+00:00" if value.endswith("Z") else value
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError("RFC 3339 时间必须带时区")
    return parsed.astimezone(timezone.utc)


def stale_issue(path: list[str] | None = None) -> dict:
    return issue("staleData", path or [], reason="concurrentChange")


def _check_deadline(deadline: Deadline | None) -> None:
    if deadline is not None:
        deadline.check()


def _write_timeout(deadline: Deadline | None) -> int | None:
    if deadline is None:
        return None
    remaining = deadline.stop_remaining()
    if remaining is None:
        # Normal writes keep the standard busy_timeout; the 2s budget applies only
        # after a stop has been requested.
        # 普通写保留标准 busy_timeout；2 秒预算仅用于已请求的停止。
        return None
    return max(1, min(30000, int(remaining * 1000)))


class DecisionService:
    def __init__(self, store: Store | None = None) -> None:
        self.store = store or Store()
        self.runtime: QuickJSRuntime | None = None
        self._seeded = False
        self.host: dict = {}
        if self.store.read_host() is None:
            host = json.loads((SERVER_DIR / "fixtures" / "host.json").read_text(encoding="utf-8"))
            self.store.write_host(host)
        seed_host = self.store.read_host()
        # Legacy metadata seeds missing rows once; all later reads use SQLite
        # catalog tables rather than the read-only fixture file.
        # 旧元数据仅为缺失行补种一次；后续读取均使用 SQLite 目录表而非只读 fixture。
        self.store.seed_host_catalog(seed_host)
        self.host = self.store.read_catalog()
        plugin_file = SERVER_DIR / "fixtures" / "plugins.json"
        self.plugins = json.loads(plugin_file.read_text(encoding="utf-8"))
        from .demo_runtime import DemoRuntime
        self.demo_runtime = DemoRuntime(self)

    def ingest_demo(self, data: dict, deadline: Deadline | None = None) -> dict:
        return self.demo_runtime.ingest(data, deadline)

    def initialize(self) -> None:
        engine = get_engine()
        issues = engine.validate_host(self.host)
        if issues:
            raise APIProblem(422, "宿主目录校验失败", issues)
        if engine.PROTOCOL_VERSION != self.host.get("protocolVersion"):
            raise APIProblem(422, "宿主目录 protocolVersion 与 Python 引擎不一致")
        if self.runtime is None:
            self.runtime = QuickJSRuntime()
        if not self._seeded:
            self._seeded = True
            self._seed_demo()

    def _seed_demo(self) -> None:
        """Seed only a fresh reference database; never overwrite existing host data.
        仅为空参考库填充种子；绝不覆盖既有宿主数据。"""
        if self.store.variable_definitions() or self.store.all_strategies():
            return
        seed = json.loads((SERVER_DIR / "fixtures" / "demo.json").read_text(encoding="utf-8"))
        for definition in seed["variables"]:
            self.create_variable(definition)
        for strategy in seed["strategies"]:
            record = self.create_strategy(strategy)
            self.set_status(record["strategy"]["code"], "online")

    @staticmethod
    def _issues(value: Any) -> list[dict]:
        if not isinstance(value, list) or any(
            not isinstance(item, dict) or not isinstance(item.get("code"), str)
            or not isinstance(item.get("path"), list) or not isinstance(item.get("params"), dict)
            for item in value
        ):
            raise RuntimeError("Python 引擎校验接口未返回 Issue[]")
        return value

    @staticmethod
    def _engine_problem(message: str, exc: Exception) -> APIProblem:
        try:
            engine_issue = engine_input_issue(exc)
        except ValueError:
            raise exc
        return APIProblem(422, message, [engine_issue])

    def _validate_variable(self, definition: dict, definitions: list[dict], host: dict | None = None) -> list[dict]:
        engine = get_engine()
        try:
            return self._issues(engine.validate_variable(
                definition, host or self.host, [item for item in definitions if item.get("code") != definition.get("code")]
            ))
        except APIProblem:
            raise
        except Exception as exc:
            raise self._engine_problem("变量校验失败", exc) from exc

    def _validate_set(self, strategies: list[dict], definitions: list[dict], host: dict | None = None) -> list[dict]:
        engine = get_engine()
        try:
            return self._issues(engine.validate_decision_set(
                {"version": 1, "strategies": strategies}, host or self.host, definitions))
        except Exception as exc:
            raise self._engine_problem("决策集校验失败", exc) from exc

    def _run_tests(self, definition: dict, definitions: list[dict], deadline: Deadline | None = None) -> list[dict]:
        if definition["kind"] not in {"expression", "script"}:
            return []
        _check_deadline(deadline)
        engine = get_engine()
        if self.runtime is None:
            self.runtime = QuickJSRuntime()
        runtime = self.runtime if definition["kind"] == "script" else None
        try:
            if runtime is not None:
                results = engine.run_variable_tests(definition, self.host, definitions, runtime)
            else:
                results = engine.run_variable_tests(definition, self.host, definitions)
            _check_deadline(deadline)
            return results
        except OperationCancelled:
            raise
        except Exception as exc:
            raise self._engine_problem("变量测试运行失败", exc) from exc

    @staticmethod
    def _lock_variable(old: dict, new: dict) -> list[dict]:
        if not isinstance(new, dict):
            return [issue("type", [], expected="object")]
        problems = []
        for key in ("code", "kind"):
            if old[key] != new.get(key):
                problems.append(issue("lockedField", [key], key=key))
        new_spec = new.get("spec") if isinstance(new.get("spec"), dict) else {}
        if old["kind"] == "aggregate":
            old_window, new_window = old["spec"].get("window", {}), new_spec.get("window", {})
            if not isinstance(new_window, dict):
                new_window = {}
            if old_window.get("type") == "unbounded":
                comparable_old = {k: v for k, v in old.items() if k not in {"name", "description"}}
                comparable_new = {k: v for k, v in new.items() if k not in {"name", "description"}}
                if comparable_old != comparable_new:
                    problems.append(issue("lockedField", ["spec"], key="spec"))
            elif new_window.get("type") == "unbounded":
                problems.append(issue("lockedField", ["spec", "window", "type"], key="window.type"))
        elif old["kind"] == "lookup":
            for key in ("provider", "config"):
                if old["spec"].get(key) != new_spec.get(key):
                    problems.append(issue("lockedField", ["spec", key], key=f"spec.{key}"))
        elif old["kind"] == "expression":
            if old["spec"].get("event") != new_spec.get("event"):
                problems.append(issue("lockedField", ["spec", "event"], key="spec.event"))
        return problems

    @staticmethod
    def _prefix_issues(issues: list[dict], code: str) -> list[dict]:
        return [{**item, "path": ["affected", code, *item.get("path", [])]} for item in issues]

    def _impact_variable(self, definition: dict, definitions: list[dict], deadline: Deadline | None = None) -> list[dict]:
        """Validate the full transitive affected closure before committing an update.
        提交更新前校验完整传递影响闭包。"""
        engine = get_engine()
        affected: set[str] = set()
        changed = True
        while changed:
            _check_deadline(deadline)
            changed = False
            for candidate in definitions:
                if candidate["code"] in affected or candidate["code"] == definition["code"]:
                    continue
                try:
                    deps = engine.variable_dependencies(candidate, self.host, definitions)
                except Exception as exc:
                    raise self._engine_problem("依赖分析失败", exc) from exc
                if definition["code"] in deps.get("variables", []):
                    affected.add(candidate["code"])
                    changed = True
        problems = []
        for candidate in sorted(definitions, key=lambda item: item["code"]):
            if candidate["code"] in affected:
                problems.extend(self._prefix_issues(self._validate_variable(candidate, definitions), candidate["code"]))
        return problems

    def _impact_strategies(self, definitions: list[dict], strategies: list[dict], variable_codes: set[str],
                           deadline: Deadline | None = None) -> list[dict]:
        if not variable_codes:
            return []
        engine = get_engine()
        affected_codes: set[str] = set()
        for strategy in strategies:
            _check_deadline(deadline)
            try:
                deps = engine.strategy_dependencies(strategy, self.host, definitions)
            except Exception as exc:
                raise self._engine_problem("策略依赖分析失败", exc) from exc
            if variable_codes.intersection(deps.get("variables", [])):
                affected_codes.add(strategy["code"])
        problems = []
        for event in sorted({item["event"] for item in strategies if item["code"] in affected_codes}):
            group = [item for item in strategies if item["event"] == event]
            event_issues = self._validate_set(group, definitions)
            for code in sorted(code for code in affected_codes if next(
                item for item in strategies if item["code"] == code
            )["event"] == event):
                problems.extend(self._prefix_issues(event_issues, code))
        return problems

    def _references(self, definitions: list[dict], strategies: list[dict]) -> dict[str, set[str]]:
        engine = get_engine()
        references: dict[str, set[str]] = {}
        for strategy in strategies:
            try:
                deps = engine.strategy_dependencies(strategy, self.host, definitions).get("variables", [])
            except Exception as exc:
                raise self._engine_problem("策略依赖分析失败", exc) from exc
            for code in deps:
                references.setdefault(code, set()).add(f"策略 {strategy['code']}")
        for definition in definitions:
            try:
                deps = engine.variable_dependencies(definition, self.host, definitions).get("variables", [])
            except Exception as exc:
                raise self._engine_problem("变量依赖分析失败", exc) from exc
            for code in deps:
                references.setdefault(code, set()).add(f"变量 {definition['code']}")
        return references

    def _reference_counts(self, definitions: list[dict], strategies: list[dict]) -> dict[str, int]:
        return {code: len(sources) for code, sources in self._references(definitions, strategies).items()}

    @staticmethod
    def _snapshot_key(definitions: list[dict], strategies: list[dict], host: dict | None = None) -> str:
        return dumps({"variables": definitions, "strategies": strategies, "host": host})

    @staticmethod
    def _assert_snapshot(conn: sqlite3.Connection, expected: str) -> None:
        current = DecisionService._snapshot_key(Store._variables(conn), Store._strategies(conn), Store.catalog(conn))
        if current != expected:
            raise APIProblem(409, "校验期间数据已变化，请刷新后重试", [stale_issue()])

    @staticmethod
    def _tests_passed(definition: dict, results: list[dict]) -> list[dict]:
        if definition["kind"] in {"expression", "script"} and (
            not results or any(not item.get("pass") for item in results)
        ):
            return [TESTS_FAILED]
        return []

    # Catalog and variables / 目录与变量 -------------------------------------
    def catalog(self) -> dict:
        self.initialize()
        return {"protocolVersion": get_engine().PROTOCOL_VERSION, "host": self.host}

    # Mutable host catalog / 可编辑宿主目录 ---------------------------------
    @staticmethod
    def _entry_code(body: Any, path_code: str | None = None) -> str:
        if not isinstance(body, dict):
            raise APIProblem(422, "目录定义必须是对象", [issue("type", [], expected="object")])
        code = body.get("code")
        if not isinstance(code, str):
            raise APIProblem(422, "目录编码必须是字符串", [issue("type", ["code"], expected="string")])
        if path_code is not None and code != path_code:
            raise APIProblem(422, "目录编码不可变更", [issue("lockedField", ["code"], key="code")])
        return code

    @staticmethod
    def _catalog_host_issues(host: dict) -> list[dict]:
        try:
            return DecisionService._issues(get_engine().validate_host(host))
        except APIProblem:
            raise
        except Exception as exc:
            raise DecisionService._engine_problem("宿主目录校验失败", exc) from exc

    def _catalog_definition_issues(self, host: dict) -> list[dict]:
        """Validate existing variables and each event's complete decision set.
        校验现有变量以及每个事件完整的决策集。"""
        definitions, strategies = self.store.decision_snapshot()
        problems = []
        for definition in definitions:
            problems.extend(self._prefix_issues(self._validate_variable(definition, definitions, host), definition["code"]))
        for event in sorted({item["event"] for item in strategies}):
            group = [item for item in strategies if item["event"] == event]
            problems.extend(self._prefix_issues(self._validate_set(group, definitions, host), event))
        return problems

    def _save_catalog_entry(self, table: str, code: str, definition: dict,
                            create: bool, deadline: Deadline | None = None) -> dict:
        self.initialize()
        _check_deadline(deadline)
        candidate = copy.deepcopy(self.host)
        # The HTTP envelope carries code separately; host.json-shaped engine
        # definitions must not contain that envelope key.
        # HTTP 外层单独携带 code；引擎使用的 host.json 形状定义不能包含该信封键。
        stored_definition = {key: value for key, value in definition.items() if key != "code"}
        candidate["fields" if table == "host_fields" else "events"][code] = stored_definition
        problems = self._catalog_host_issues(candidate)
        if not problems:
            problems = self._catalog_definition_issues(candidate)
        if problems:
            raise APIProblem(422, "宿主目录变更未通过现有定义校验", problems)
        definitions, strategies = self.store.decision_snapshot()
        baseline = self._snapshot_key(definitions, strategies, self.host)

        def check_current() -> None:
            _check_deadline(deadline)
            self._assert_snapshot(conn, baseline)
            exists = conn.execute(f"SELECT 1 FROM {table} WHERE code=?", (code,)).fetchone()
            if create and exists:
                raise APIProblem(409, f"目录编码已存在：{code}")
            if not create and not exists:
                raise APIProblem(404, f"目录条目不存在：{code}")

        with self.store.write(timeout_ms=_write_timeout(deadline)) as conn:
            check_current()
            now = utc_now()
            old = conn.execute(f"SELECT definition FROM {table} WHERE code=?", (code,)).fetchone()
            if old:
                conn.execute(f"UPDATE {table} SET definition=?,updated_at=?,updated_by=? WHERE code=?",
                             (dumps(stored_definition), now, ACTOR, code))
            else:
                conn.execute(f"INSERT INTO {table}(code,definition,created_at,updated_at,updated_by) VALUES (?,?,?,?,?)",
                             (code, dumps(stored_definition), now, now, ACTOR))
            # Group keys, targets and types may have changed; conservatively
            # invalidate all realtime state without touching historical traces.
            # 分组、目标和类型可能已变；保守清空实时状态，但保留历史回溯。
            conn.execute("DELETE FROM demo_variable_state")
            entity = "field" if table == "host_fields" else "event"
            self.store.log(conn, entity, code, now, "update" if old else "create", f"保存目录 {code}")
        self.host = self.store.read_catalog()
        return {"code": code, **stored_definition}

    def list_host_fields(self) -> dict:
        self.initialize()
        items = self.store.list_host_fields()
        return {"items": items, "total": len(items)}

    def create_host_field(self, definition: dict, deadline: Deadline | None = None) -> dict:
        code = self._entry_code(definition)
        return self._save_catalog_entry("host_fields", code, definition, True, deadline)

    def get_host_field(self, code: str) -> dict:
        self.initialize()
        item = next((item for item in self.store.list_host_fields() if item["code"] == code), None)
        if item is None:
            raise APIProblem(404, f"字段不存在：{code}")
        return item

    def update_host_field(self, code: str, definition: dict, deadline: Deadline | None = None) -> dict:
        self._entry_code(definition, code)
        return self._save_catalog_entry("host_fields", code, definition, False, deadline)

    def _catalog_references(self, table: str, code: str) -> set[str]:
        definitions, strategies = self.store.decision_snapshot()
        engine = get_engine()
        references: set[str] = set()
        for strategy in strategies:
            deps = engine.strategy_dependencies(strategy, self.host, definitions)
            if (table == "host_events" and strategy["event"] == code) or (
                table == "host_fields" and code in deps.get("fields", [])
            ):
                references.add(f"策略 {strategy['code']}")
        for definition in definitions:
            deps = engine.variable_dependencies(definition, self.host, definitions)
            if (table == "host_events" and code in deps.get("events", [])) or (
                table == "host_fields" and code in deps.get("fields", [])
            ):
                references.add(f"变量 {definition['code']}")
        if table == "host_fields":
            for event_code, event in self.host["events"].items():
                if code in event["fields"]:
                    references.add(f"事件 {event_code}")
        return references

    def _delete_catalog_entry(self, table: str, code: str, deadline: Deadline | None = None) -> None:
        self.initialize()
        _check_deadline(deadline)
        definitions, strategies = self.store.decision_snapshot()
        baseline = self._snapshot_key(definitions, strategies, self.host)
        references = self._catalog_references(table, code)
        if references:
            raise APIProblem(409, f"目录条目 {code} 被引用，不能删除：{'、'.join(sorted(references))}")
        try:
            with self.store.write(timeout_ms=_write_timeout(deadline)) as conn:
                self._assert_snapshot(conn, baseline)
                _check_deadline(deadline)
                cursor = conn.execute(f"DELETE FROM {table} WHERE code=?", (code,))
                if not cursor.rowcount:
                    raise APIProblem(404, f"目录条目不存在：{code}")
                conn.execute("DELETE FROM demo_variable_state")
                self.store.log(conn, "field" if table == "host_fields" else "event", code,
                               utc_now(), "remove", f"删除目录 {code}")
        except Exception as exc:
            if isinstance(exc, APIProblem):
                raise
            raise self._engine_problem("目录删除校验失败", exc) from exc
        self.host = self.store.read_catalog()

    def delete_host_field(self, code: str, deadline: Deadline | None = None) -> None:
        self._delete_catalog_entry("host_fields", code, deadline)

    def list_host_events(self) -> dict:
        self.initialize()
        items = self.store.list_host_events()
        return {"items": items, "total": len(items)}

    def create_host_event(self, definition: dict, deadline: Deadline | None = None) -> dict:
        code = self._entry_code(definition)
        return self._save_catalog_entry("host_events", code, definition, True, deadline)

    def get_host_event(self, code: str) -> dict:
        self.initialize()
        item = next((item for item in self.store.list_host_events() if item["code"] == code), None)
        if item is None:
            raise APIProblem(404, f"事件不存在：{code}")
        return item

    def update_host_event(self, code: str, definition: dict, deadline: Deadline | None = None) -> dict:
        self._entry_code(definition, code)
        return self._save_catalog_entry("host_events", code, definition, False, deadline)

    def delete_host_event(self, code: str, deadline: Deadline | None = None) -> None:
        self._delete_catalog_entry("host_events", code, deadline)

    def list_variables(self, page: int, page_size: int, q: str | None, kind: str | None) -> dict:
        self.initialize()
        result = self.store.list_variables(page, page_size, q, kind)
        definitions, strategies = self.store.decision_snapshot()
        counts = self._reference_counts(definitions, strategies)
        by_code = {definition["code"]: definition for definition in definitions}
        for item in result["items"]:
            item["referencedBy"] = counts.get(item["code"], 0)
            definition = by_code[item["code"]]
            if item["kind"] == "lookup":
                provider = self.host["providers"][definition["spec"]["provider"]]
                output = provider["outputType"]
                if "byConfigKey" in output:
                    key = output["byConfigKey"]
                    item["outputType"] = output.get("map", {}).get(
                        definition["spec"]["config"][key], output.get("default", {})
                    )["type"]
                else:
                    item["outputType"] = output["type"]
            elif item["kind"] == "aggregate" and item["outputType"] == "target":
                events = definition["spec"]["events"]
                shared = set(self.host["events"][events[0]]["fields"])
                for event in events[1:]:
                    shared.intersection_update(self.host["events"][event]["fields"])
                item["outputType"] = self.host["fields"][definition["spec"]["target"]]["dataType"]
        return result

    def create_variable(self, definition: dict, deadline: Deadline | None = None) -> dict:
        self.initialize()
        _check_deadline(deadline)
        definitions, strategies = self.store.decision_snapshot()
        baseline = self._snapshot_key(definitions, strategies, self.host)
        code = definition.get("code") if isinstance(definition, dict) else None
        if isinstance(code, str) and any(item["code"] == code for item in definitions):
            raise APIProblem(409, f"变量编码已存在：{code}")
        problems = self._validate_variable(definition, definitions)
        if not problems:
            problems = self._tests_passed(definition, self._run_tests(definition, definitions, deadline))
        if not problems:
            candidate = [*definitions, definition]
            problems = self._impact_variable(definition, candidate, deadline)
            problems.extend(self._impact_strategies(candidate, strategies, {code} if isinstance(code, str) else set(), deadline))
        if problems:
            raise APIProblem(422, "变量校验或测试未通过", problems)
        _check_deadline(deadline)
        now = utc_now()
        try:
            with self.store.write(timeout_ms=_write_timeout(deadline)) as conn:
                self._assert_snapshot(conn, baseline)
                if conn.execute("SELECT 1 FROM variables WHERE code=?", (code,)).fetchone():
                    raise APIProblem(409, f"变量编码已存在：{code}")
                _check_deadline(deadline)
                conn.execute("INSERT INTO variables VALUES (?,?,?,?,?)", (code, dumps(definition), now, now, ACTOR))
                self.store.log(conn, "variable", code, now, "create", f"创建变量 {code}")
        except sqlite3.IntegrityError as exc:
            raise APIProblem(409, f"变量编码已存在：{code}") from exc
        return self.store.get_variable(code)

    def update_variable(self, code: str, definition: dict, deadline: Deadline | None = None) -> dict:
        self.initialize()
        _check_deadline(deadline)
        definitions, strategies = self.store.decision_snapshot()
        old = next((item for item in definitions if item["code"] == code), None)
        if old is None:
            raise APIProblem(404, f"变量不存在：{code}")
        baseline = self._snapshot_key(definitions, strategies, self.host)
        problems = self._lock_variable(old, definition)
        if not problems:
            problems = self._validate_variable(definition, definitions)
        if not problems:
            problems = self._tests_passed(definition, self._run_tests(definition, definitions, deadline))
        if not problems:
            candidate = [definition if item["code"] == code else item for item in definitions]
            problems = self._impact_variable(definition, candidate, deadline)
            problems.extend(self._impact_strategies(candidate, strategies, {code}, deadline))
        if problems:
            raise APIProblem(422, "变量校验、测试或影响面校验未通过", problems)
        _check_deadline(deadline)
        now = utc_now()
        with self.store.write(timeout_ms=_write_timeout(deadline)) as conn:
            self._assert_snapshot(conn, baseline)
            row = conn.execute("SELECT definition FROM variables WHERE code=?", (code,)).fetchone()
            if row is None or row["definition"] != dumps(old):
                raise APIProblem(409, "变量旧值已变化，请刷新后重试", [stale_issue()])
            _check_deadline(deadline)
            conn.execute("UPDATE variables SET definition=?,updated_at=?,updated_by=? WHERE code=?",
                         (dumps(definition), now, ACTOR, code))
            # Old target/groupBy/window state must not leak into a new definition.
            # 旧 target/groupBy/window 状态不得泄漏到新定义。
            conn.execute("DELETE FROM demo_variable_state WHERE code=?", (code,))
            self.store.log(conn, "variable", code, now, "update", f"更新变量 {code}")
        return self.store.get_variable(code)

    def delete_variable(self, code: str) -> None:
        self.initialize()
        definitions, strategies = self.store.decision_snapshot()
        if not any(item["code"] == code for item in definitions):
            raise APIProblem(404, f"变量不存在：{code}")
        sources = self._references(definitions, strategies).get(code, set())
        if sources:
            raise APIProblem(409, f"变量 {code} 被引用，不能删除：{'、'.join(sorted(sources))}")
        with self.store.write() as conn:
            self._assert_snapshot(conn, self._snapshot_key(definitions, strategies, self.host))
            conn.execute("DELETE FROM variables WHERE code=?", (code,))
            conn.execute("DELETE FROM demo_variable_state WHERE code=?", (code,))
            self.store.log(conn, "variable", code, utc_now(), "remove", f"删除变量 {code}")

    def script_tests(self, definition: dict, deadline: Deadline | None = None) -> list[dict]:
        self.initialize()
        if not isinstance(definition, dict) or definition.get("kind") != "script":
            raise APIProblem(422, "脚本测试请求必须包含 kind=script 的变量定义", [issue("type", ["kind"], expected="script")])
        definitions = self.store.variable_definitions()
        problems = self._validate_variable(definition, definitions)
        if problems:
            raise APIProblem(422, "变量定义校验失败", problems)
        return self._run_tests(definition, definitions, deadline)

    def variable_log(self, code: str, page: int, page_size: int) -> dict:
        self.initialize()
        if self.store.get_variable(code) is None:
            raise APIProblem(404, f"变量不存在：{code}")
        return self.store.get_log("variable", code, page, page_size)

    # Strategies / 策略 -----------------------------------------------------
    @staticmethod
    def _event_set(strategies: list[dict], candidate: dict) -> list[dict]:
        return [item for item in strategies if item["event"] == candidate["event"] and item["code"] != candidate["code"]] + [candidate]

    def create_strategy(self, strategy: dict, deadline: Deadline | None = None) -> dict:
        self.initialize()
        _check_deadline(deadline)
        definitions, strategies = self.store.decision_snapshot()
        baseline = self._snapshot_key(definitions, strategies, self.host)
        code = strategy.get("code") if isinstance(strategy, dict) else None
        if isinstance(code, str) and any(item["code"] == code for item in strategies):
            raise APIProblem(409, f"策略编码已存在：{code}")
        candidate = copy.deepcopy(strategy)
        candidate["status"] = "draft"
        problems = [issue("type", [key], expected="string") for key in ("code", "event")
                    if not isinstance(candidate.get(key), str)]
        if not problems:
            problems = self._validate_set(self._event_set(strategies, candidate), definitions)
        if problems:
            raise APIProblem(422, "策略校验未通过", problems)
        _check_deadline(deadline)
        now = utc_now()
        try:
            with self.store.write(timeout_ms=_write_timeout(deadline)) as conn:
                self._assert_snapshot(conn, baseline)
                if conn.execute("SELECT 1 FROM strategies WHERE code=?", (code,)).fetchone():
                    raise APIProblem(409, f"策略编码已存在：{code}")
                _check_deadline(deadline)
                conn.execute("INSERT INTO strategies VALUES (?,?,?,?,?)", (code, dumps(candidate), now, now, ACTOR))
                self.store.log(conn, "strategy", code, now, "create", f"创建策略 {code}（draft）")
        except sqlite3.IntegrityError as exc:
            raise APIProblem(409, f"策略编码已存在：{code}") from exc
        return self.store.get_strategy(code)

    def update_strategy(self, code: str, strategy: dict, deadline: Deadline | None = None) -> dict:
        self.initialize()
        _check_deadline(deadline)
        definitions, strategies = self.store.decision_snapshot()
        old = next((item for item in strategies if item["code"] == code), None)
        if old is None:
            raise APIProblem(404, f"策略不存在：{code}")
        baseline = self._snapshot_key(definitions, strategies, self.host)
        problems = []
        if not isinstance(strategy, dict):
            problems = [issue("type", [], expected="object")]
        else:
            for key in ("event", "code", "mode"):
                if strategy.get(key) != old[key]:
                    problems.append(issue("lockedField", [key], key=key))
        candidate = copy.deepcopy(strategy)
        candidate["status"] = old["status"]
        candidate["priority"] = old["priority"]
        if not problems:
            problems = self._validate_set(self._event_set(strategies, candidate), definitions)
        if problems:
            raise APIProblem(422, "策略校验未通过", problems)
        _check_deadline(deadline)
        now = utc_now()
        with self.store.write(timeout_ms=_write_timeout(deadline)) as conn:
            self._assert_snapshot(conn, baseline)
            row = conn.execute("SELECT strategy FROM strategies WHERE code=?", (code,)).fetchone()
            if row is None or row["strategy"] != dumps(old):
                raise APIProblem(409, "策略旧值已变化，请刷新后重试", [stale_issue()])
            _check_deadline(deadline)
            conn.execute("UPDATE strategies SET strategy=?,updated_at=?,updated_by=? WHERE code=?",
                         (dumps(candidate), now, ACTOR, code))
            self.store.log(conn, "strategy", code, now, "update", f"更新策略 {code}")
        return self.store.get_strategy(code)

    def _change_strategy(self, code: str, field: str, value: Any, deadline: Deadline | None = None) -> dict:
        _check_deadline(deadline)
        definitions, strategies = self.store.decision_snapshot()
        old = next((item for item in strategies if item["code"] == code), None)
        if old is None:
            raise APIProblem(404, f"策略不存在：{code}")
        baseline = self._snapshot_key(definitions, strategies, self.host)
        if field == "status":
            if not isinstance(value, str) or value not in TRANSITIONS[old["status"]]:
                raise APIProblem(409, f"策略状态不能从 {old['status']} 转为 {value}")
        if field == "priority":
            if isinstance(value, float) and value.is_integer():
                value = int(value)
            if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 9999:
                raise APIProblem(422, "优先级必须是 1–9999 的整数", [issue("outOfRange", ["priority"], min=1, max=9999)])
        candidate = copy.deepcopy(old)
        candidate[field] = value
        problems = []
        if field == "priority" or (field == "status" and value in {"trial", "online"}):
            problems = self._validate_set(
                [candidate if item["code"] == code else item for item in strategies
                 if item["event"] == candidate["event"]], definitions,
            )
        if problems:
            raise APIProblem(422, "状态或优先级变更后的决策集校验未通过", problems)
        _check_deadline(deadline)
        now = utc_now()
        with self.store.write(timeout_ms=_write_timeout(deadline)) as conn:
            self._assert_snapshot(conn, baseline)
            row = conn.execute("SELECT strategy FROM strategies WHERE code=?", (code,)).fetchone()
            if row is None or row["strategy"] != dumps(old):
                raise APIProblem(409, "策略旧值已变化，请刷新后重试", [stale_issue()])
            if field == "status" and value not in TRANSITIONS[old["status"]]:
                raise APIProblem(409, f"策略状态不能从 {old['status']} 转为 {value}")
            _check_deadline(deadline)
            conn.execute("UPDATE strategies SET strategy=?,updated_at=?,updated_by=? WHERE code=?",
                         (dumps(candidate), now, ACTOR, code))
            self.store.log(conn, "strategy", code, now, field,
                           f"策略 {code} {field} → {value}")
        return self.store.get_strategy(code)

    def set_status(self, code: str, status: str, deadline: Deadline | None = None) -> dict:
        self.initialize()
        return self._change_strategy(code, "status", status, deadline)

    def set_priority(self, code: str, priority: int, deadline: Deadline | None = None) -> dict:
        self.initialize()
        return self._change_strategy(code, "priority", priority, deadline)

    def delete_strategy(self, code: str) -> None:
        self.initialize()
        definitions, strategies = self.store.decision_snapshot()
        old = next((item for item in strategies if item["code"] == code), None)
        if old is None:
            raise APIProblem(404, f"策略不存在：{code}")
        if old["status"] in {"trial", "online"}:
            raise APIProblem(409, "trial、online 策略不能删除，请先下线")
        with self.store.write() as conn:
            self._assert_snapshot(conn, self._snapshot_key(definitions, strategies, self.host))
            conn.execute("DELETE FROM strategies WHERE code=?", (code,))
            self.store.log(conn, "strategy", code, utc_now(), "remove", f"删除策略 {code}")

    def list_strategies(self, page: int, page_size: int, q: str | None, event: str | None, status: str | None) -> dict:
        self.initialize()
        return self.store.list_strategies(page, page_size, q, event, status)

    def get_strategy(self, code: str) -> dict:
        self.initialize()
        record = self.store.get_strategy(code)
        if record is None:
            raise APIProblem(404, f"策略不存在：{code}")
        return record

    def get_variable(self, code: str) -> dict:
        self.initialize()
        record = self.store.get_variable(code)
        if record is None:
            raise APIProblem(404, f"变量不存在：{code}")
        return record

    def strategy_log(self, code: str, page: int, page_size: int) -> dict:
        self.initialize()
        if self.store.get_strategy(code) is None:
            raise APIProblem(404, f"策略不存在：{code}")
        return self.store.get_log("strategy", code, page, page_size)

    def strategy_hits(self, code: str, page: int, page_size: int) -> dict:
        self.initialize()
        if self.store.get_strategy(code) is None:
            raise APIProblem(404, f"策略不存在：{code}")
        return self.store.list_strategy_hits(code, page, page_size)

    # Simulation and trace / 模拟与回溯 -------------------------------------
    @staticmethod
    def _points(spec: dict) -> int:
        units = {"second": 1, "minute": 60, "hour": 3600, "day": 86400, "week": 604800,
                 "month": 2592000, "quarter": 7776000, "year": 31536000}
        return math.floor(spec["range"]["count"] * units[spec["range"]["unit"]] /
                          (spec["interval"]["count"] * units[spec["interval"]["unit"]]) + 0.5)

    def _sample_variables(self, plan: dict, definitions: list[dict], decided_at: str) -> dict[str, dict]:
        by_code = {item["code"]: item for item in definitions}
        samples = {}
        for item in plan["variables"]:
            definition = by_code[item["code"]]
            kind, spec = definition["kind"], definition["spec"]
            if kind == "aggregate":
                value: Any = [] if spec["function"] == "top_n" else 0
                if spec["function"] == "last":
                    sample = {"status": "none", "watermark": decided_at, "definitionHash": item["definitionHash"]}
                else:
                    sample = {"status": "ok", "value": value, "watermark": decided_at,
                              "includesCurrent": False, "definitionHash": item["definitionHash"]}
            elif kind == "trend":
                common = {"status": "ok", "watermark": decided_at, "includesCurrent": False,
                          "definitionHash": item["definitionHash"]}
                if spec["algorithm"] in {"mom", "yoy"}:
                    sample = {**common, "current": 0, "previous": 0}
                else:
                    sample = {**common, "series": [0] * self._points(spec)}
            else:
                output = self.host["providers"][spec["provider"]]["outputType"]
                if "byConfigKey" in output:
                    data_type = output.get("map", {}).get(spec["config"][output["byConfigKey"]], output.get("default", {}))["type"]
                else:
                    data_type = output["type"]
                value = {"string": "", "number": 0, "boolean": False, "array": [], "enum": "",
                         "date": "", "datetime": ""}[data_type]
                sample = {"status": "ok", "value": value}
            samples[item["code"]] = sample
        return samples

    @staticmethod
    def _json_size(value: Any, path: list[str], limit: int) -> list[dict]:
        try:
            size = len(dumps(value).encode("utf-8"))
        except (TypeError, ValueError):
            return [issue("type", path, expected="JSON")]
        return [issue("tooLarge", path, maxBytes=limit, actualBytes=size)] if size > limit else []

    def _validate_simulation(self, data: Any) -> tuple[str, dict, bool, str, str]:
        if not isinstance(data, dict):
            raise APIProblem(422, "模拟请求必须是对象", [issue("type", [], expected="object")])
        problems = []
        event_code = data.get("eventCode")
        if not isinstance(event_code, str):
            problems.append(issue("type", ["eventCode"], expected="string"))
        elif event_code not in self.host["events"]:
            problems.append(issue("unknownEvent", ["eventCode"], event=event_code))
        record = data.get("eventRecord")
        if not isinstance(record, dict):
            problems.append(issue("type", ["eventRecord"], expected="object"))
        else:
            problems.extend(self._json_size(record, ["eventRecord"], MAX_EVENT_RECORD_BYTES))
        include_draft = data.get("includeDraft", False)
        if not isinstance(include_draft, bool):
            problems.append(issue("type", ["includeDraft"], expected="boolean"))
        plugin_mode = data.get("pluginMode", "asConfigured")
        if plugin_mode not in ("asConfigured", "allLazy", "allEager"):
            problems.append(issue("type", ["pluginMode"], expected="asConfigured|allLazy|allEager"))
        if "decidedAt" in data:
            try:
                decided_at = rfc3339(parse_time(data["decidedAt"]))
            except (ValueError, TypeError, OverflowError):
                problems.append(issue("type", ["decidedAt"], expected="RFC 3339"))
                decided_at = ""
        else:
            decided_at = utc_now()
        if "snapshotVariables" in data:
            snapshot = data["snapshotVariables"]
            if not isinstance(snapshot, dict):
                problems.append(issue("type", ["snapshotVariables"], expected="object"))
            else:
                problems.extend(self._json_size(snapshot, ["snapshotVariables"], MAX_SNAPSHOT_BYTES))
        if problems:
            raise APIProblem(422, "模拟输入不合法", problems)
        return event_code, record, include_draft, plugin_mode, decided_at

    def run_simulation(
        self, data: dict, deadline: Deadline | None = None, *,
        snapshot_provider: Callable[[dict, list[dict], str], dict[str, dict]] | None = None,
        before_persist: Callable[[sqlite3.Connection], None] | None = None,
    ) -> dict:
        """Run the real engine, optionally with caller-computed variable state.
        运行真实引擎；调用方可通过显式快照与事务回调接入实时变量状态。"""
        self.initialize()
        event_code, event_record, include_draft, plugin_mode, decided_at = self._validate_simulation(data)
        _check_deadline(deadline)
        engine = get_engine()
        event_id = f"sim-{uuid4()}"
        definitions, strategies = self.store.decision_snapshot()
        if include_draft:
            for strategy in strategies:
                if strategy["status"] == "draft":
                    strategy["status"] = "trial"
        # Trace snapshots contain only strategies submitted to compile; draft and
        # offline entries stay excluded unless includeDraft promoted the draft.
        # 回溯快照仅保留提交编译的策略；draft 与 offline 默认排除，draft 仅在
        # includeDraft 提升状态后纳入。
        snapshot_strategies = copy.deepcopy([
            item for item in strategies if item["status"] in {"trial", "online"}
        ])
        try:
            _check_deadline(deadline)
            compiled_result = engine.compile({"version": 1, "strategies": strategies}, self.host, definitions)
            if compiled_result.get("status") != "ok":
                raise APIProblem(422, "决策集编译失败", self._issues(compiled_result.get("issues")))
            compiled = compiled_result["compiled"]
            _check_deadline(deadline)
            plan = engine.plan(compiled, event_code, event_id, event_record)
            fields = {name: event_record[name] for name in plan["fields"]
                      if name in event_record and not name.startswith("plugin.")}
            samples = self._sample_variables(plan, definitions, decided_at)
            if data.get("snapshotVariables") is not None:
                samples.update(data["snapshotVariables"])
            if snapshot_provider is not None:
                _check_deadline(deadline)
                live_samples = snapshot_provider(plan, definitions, decided_at)
                problems = self._json_size(live_samples, ["snapshotVariables"], MAX_SNAPSHOT_BYTES)
                if problems:
                    raise APIProblem(422, "实时变量状态不合法", problems)
                samples.update(live_samples)
            decide_input = {
                "eventCode": event_code, "eventId": event_id, "eventRecord": event_record,
                "snapshot": {"fields": fields, "variables": samples}, "frequencyExecuted": [],
                "decidedAt": decided_at, "pluginMode": plugin_mode,
            }
            _check_deadline(deadline)
            step = engine.decide(compiled, decide_input, self.runtime)
            pauses = 0
            while step.get("status") == "paused":
                _check_deadline(deadline)
                pauses += 1
                if pauses > 1000:
                    raise RuntimeError("插件暂停次数异常，已中止模拟")
                replies = []
                for request in step.get("requests", []):
                    _check_deadline(deadline)
                    plugin = request.get("plugin")
                    if plugin not in self.plugins:
                        replies.append({"requestId": request["requestId"], "status": "failed",
                                        "error": f"参考宿主没有插件 {plugin} 的固定 fixture"})
                    else:
                        replies.append({"requestId": request["requestId"], "status": "ok",
                                        "result": copy.deepcopy(self.plugins[plugin])})
                _check_deadline(deadline)
                step = engine.resume(compiled, step["state"], replies, self.runtime)
            _check_deadline(deadline)
            if step.get("status") != "done":
                raise RuntimeError("Python 引擎返回了未知的 Step 状态")
            detail = {"eventCode": event_code, "eventId": event_id, "eventRecord": event_record,
                      "result": step["result"], "strategies": snapshot_strategies, "variables": definitions}
        except (APIProblem, OperationCancelled):
            raise
        except Exception as exc:
            raise self._engine_problem("模拟执行失败", exc) from exc
        # Once cancellation is observed, the simulation must not persist an event.
        # 一旦观察到取消，模拟不得再持久化事件。
        def persist(conn: sqlite3.Connection) -> None:
            _check_deadline(deadline)
            if before_persist is not None:
                before_persist(conn)

        self.store.add_event(detail, before_write=persist, timeout_ms=_write_timeout(deadline))
        return detail

    def trace_events(self, page: int, page_size: int, filters: dict) -> dict:
        self.initialize()
        try:
            start, end = parse_time(filters["from"]), parse_time(filters["to"])
        except (ValueError, TypeError, KeyError) as exc:
            raise APIProblem(422, "from、to 必须是带时区的 RFC 3339 时间", [
                issue("type", [key], expected="RFC 3339") for key in ("from", "to")
                if not isinstance(filters.get(key), str) or not RFC3339.fullmatch(filters[key])
            ] or [issue("type", ["from"], expected="RFC 3339")]) from exc
        if start >= end:
            raise APIProblem(422, "from 必须早于 to", [issue("outOfRange", ["to"], after="from")])
        if end - start > timedelta(days=3):
            raise APIProblem(422, "时间范围最长 3 天", [issue("outOfRange", ["to"], max=259200)])
        normalized = {**filters, "from": rfc3339(start), "to": rfc3339(end)}
        return self.store.list_events(normalized, page, page_size)

    def trace_detail(self, event_id: str) -> dict:
        self.initialize()
        detail = self.store.get_event(event_id)
        if detail is None:
            raise APIProblem(404, f"事件不存在：{event_id}")
        return detail
