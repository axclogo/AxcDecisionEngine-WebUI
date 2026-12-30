"""Variables: list, read, write and delete, each write gated by the engine and by its impact on dependents.
变量的增删改查；每次写入都经引擎校验并检查对依赖方的影响。"""
from __future__ import annotations

import sqlite3

from .catalog import provider_output
from .gate import Gate, HostState
from .protocol import ACTOR, APIProblem, check_deadline, issue, stale_issue, utc_now, write_timeout
from .script_runtime import Deadline
from .store import dumps, page_result


def locked_fields(old: dict, new: dict) -> list[dict]:
    """What a stored variable may not change: code and kind; an unbounded window everything but name and
    description; a lookup its provider and config; an expression its event.
    已存变量不可修改的部分。"""
    if not isinstance(new, dict):
        return [issue("type", [], expected="object")]
    problems = [issue("lockedField", [key], key=key) for key in ("code", "kind") if old[key] != new.get(key)]
    new_spec = new.get("spec") if isinstance(new.get("spec"), dict) else {}
    if old["kind"] == "aggregate":
        new_window = new_spec.get("window") if isinstance(new_spec.get("window"), dict) else {}
        if old["spec"].get("window", {}).get("type") == "unbounded":
            def fixed(value: dict) -> dict:
                return {key: item for key, item in value.items() if key not in {"name", "description"}}
            if fixed(old) != fixed(new):
                problems.append(issue("lockedField", ["spec"], key="spec"))
        elif new_window.get("type") == "unbounded":
            problems.append(issue("lockedField", ["spec", "window", "type"], key="window.type"))
    elif old["kind"] == "lookup":
        problems.extend(issue("lockedField", ["spec", key], key=f"spec.{key}") for key in ("provider", "config") if old["spec"].get(key) != new_spec.get(key))
    elif old["kind"] == "expression" and old["spec"].get("event") != new_spec.get("event"):
        problems.append(issue("lockedField", ["spec", "event"], key="spec.event"))
    return problems


class VariableService:
    def __init__(self, state: HostState, gate: Gate) -> None:
        self.state, self.gate = state, gate

    def list(self, page: int, page_size: int, q: str | None, kind: str | None) -> dict:
        records, strategies = self.state.store.variable_records_snapshot()
        definitions = [record["definition"] for record in records]
        counts = {code: len(users) for code, users in self.gate.references(definitions, strategies).items()}
        rows = [{
            "code": record["definition"]["code"], "name": record["definition"]["name"], "kind": record["definition"]["kind"],
            "outputTypes": self.output_types(record["definition"]), "referencedBy": counts.get(record["definition"]["code"], 0),
            "updatedBy": record["updatedBy"], "updatedAt": record["updatedAt"],
        } for record in records
            if (not q or q.lower() in f"{record['definition']['code']} {record['definition']['name']}".lower())
            and (not kind or record["definition"]["kind"] == kind)]
        return page_result(rows, page, page_size)

    def output_types(self, definition: dict) -> list[str]:
        """The value types a variable produces (a trend gives a number and a category), from the host catalog.
        变量产出的取值类型（趋势同时产出数值与类别），以宿主目录为准。"""
        host, kind, spec = self.state.host, definition["kind"], definition["spec"]
        if kind == "lookup":
            return [provider_output(host, spec["provider"], spec["config"])["type"]]
        if kind == "aggregate":
            output = host["aggregations"][spec["function"]]["output"]
            return [host["fields"][spec["target"]]["dataType"] if output == "target" else output]
        if kind == "trend":
            return ["number", "enum"]
        return [spec["outputType"]]

    def definitions(self) -> list[dict]:
        return self.state.store.variable_definitions()

    def get(self, code: str) -> dict:
        record = self.state.store.get_variable(code)
        if record is None:
            raise APIProblem(404, f"变量不存在：{code}")
        return record

    def _check(self, definition: dict, definitions: list[dict], strategies: list[dict], candidate: list[dict], deadline: Deadline | None) -> list[dict]:
        problems = self.gate.validate_variable(definition, definitions)
        if not problems:
            problems = self.gate.tests_passed(definition, self.gate.run_tests(definition, definitions, deadline))
        if not problems:
            problems = self.gate.impact(candidate, strategies, {definition["code"]}, deadline, current=definitions)
        return problems

    def create(self, definition: dict, deadline: Deadline | None = None) -> dict:
        check_deadline(deadline)
        definitions, strategies, baseline = self.gate.baseline()
        code = definition.get("code") if isinstance(definition, dict) else None
        if not isinstance(code, str):
            raise APIProblem(422, "变量编码必须是字符串", [issue("type", ["code"], expected="string")])
        if any(item["code"] == code for item in definitions):
            raise APIProblem(409, f"变量编码已存在：{code}")
        problems = self._check(definition, definitions, strategies, [*definitions, definition], deadline)
        if problems:
            raise APIProblem(422, "变量校验或测试未通过", problems)
        check_deadline(deadline)
        now = utc_now()
        try:
            with self.state.store.write(timeout_ms=write_timeout(deadline)) as conn:
                self.gate.assert_unchanged(conn, baseline)
                check_deadline(deadline)
                conn.execute("INSERT INTO variables VALUES (?,?,?,?,?)", (code, dumps(definition), now, now, ACTOR))
                self.state.store.log(conn, "variable", code, now, "create", f"创建变量 {code}")
        except sqlite3.IntegrityError as exc:
            raise APIProblem(409, f"变量编码已存在：{code}") from exc
        return self.get(code)

    def update(self, code: str, definition: dict, version: str | None = None, deadline: Deadline | None = None) -> dict:
        """`version` is the `updatedAt` the editor started from; a different stored version is a lost update (409).
        `version` 为编辑开始时的 `updatedAt`；与已存版本不同即说明期间被他人修改（409）。"""
        check_deadline(deadline)
        definitions, strategies, baseline = self.gate.baseline()
        old = next((item for item in definitions if item["code"] == code), None)
        if old is None:
            raise APIProblem(404, f"变量不存在：{code}")
        if version is not None and version != self.get(code)["updatedAt"]:
            raise APIProblem(409, "变量已被其他人修改，请刷新后重试", [stale_issue()])
        problems = locked_fields(old, definition)
        if not problems:
            problems = self._check(definition, definitions, strategies, [definition if item["code"] == code else item for item in definitions], deadline)
        if problems:
            raise APIProblem(422, "变量校验、测试或影响面校验未通过", problems)
        check_deadline(deadline)
        now = utc_now()
        with self.state.store.write(timeout_ms=write_timeout(deadline)) as conn:
            self.gate.assert_unchanged(conn, baseline)
            row = conn.execute("SELECT definition,updated_at FROM variables WHERE code=?", (code,)).fetchone()
            if row is None or row["definition"] != dumps(old) or (version is not None and row["updated_at"] != version):
                raise APIProblem(409, "变量旧值已变化，请刷新后重试", [stale_issue()])
            check_deadline(deadline)
            conn.execute("UPDATE variables SET definition=?,updated_at=?,updated_by=? WHERE code=?", (dumps(definition), now, ACTOR, code))
            # Old target/groupBy/window state must not leak into the new definition. / 旧状态不得泄漏到新定义。
            conn.execute("DELETE FROM demo_variable_state WHERE code=?", (code,))
            self.state.store.log(conn, "variable", code, now, "update", f"更新变量 {code}")
        return self.get(code)

    def delete(self, code: str) -> None:
        definitions, strategies, baseline = self.gate.baseline()
        if not any(item["code"] == code for item in definitions):
            raise APIProblem(404, f"变量不存在：{code}")
        users = self.gate.references(definitions, strategies).get(code, set())
        if users:
            raise APIProblem(409, f"变量 {code} 被引用，不能删除：{'、'.join(sorted(users))}")
        with self.state.store.write() as conn:
            self.gate.assert_unchanged(conn, baseline)
            conn.execute("DELETE FROM variables WHERE code=?", (code,))
            conn.execute("DELETE FROM demo_variable_state WHERE code=?", (code,))
            self.state.store.log(conn, "variable", code, utc_now(), "remove", f"删除变量 {code}")

    def script_tests(self, definition: dict, deadline: Deadline | None = None) -> list[dict]:
        if not isinstance(definition, dict) or definition.get("kind") != "script":
            raise APIProblem(422, "脚本测试请求必须包含 kind=script 的变量定义", [issue("type", ["kind"], expected="script")])
        definitions = self.definitions()
        problems = self.gate.validate_variable(definition, definitions)
        if problems:
            raise APIProblem(422, "变量定义校验失败", problems)
        return self.gate.run_tests(definition, definitions, deadline)

    def log(self, code: str, page: int, page_size: int) -> dict:
        self.get(code)
        return self.state.store.get_log("variable", code, page, page_size)
