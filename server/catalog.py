"""The editable host catalog: fields and events. Every change is validated by the engine together with every stored
definition, so the catalog never invalidates a variable or strategy.
可编辑宿主目录（字段与事件）：每次变更都与全部已存定义一起交给引擎校验。"""
from __future__ import annotations

import copy
from typing import Any

from .gate import Gate, HostState
from .protocol import ACTOR, APIProblem, affected, check_deadline, issue, utc_now, write_timeout
from .script_runtime import Deadline
from .store import dumps

SECTIONS = {"fields": "host_fields", "events": "host_events"}


def provider_output(host: dict, provider: str, config: dict) -> dict:
    """A lookup provider's output (type and enum options) for its configuration. / 取值方在给定配置下的输出。"""
    output = host["providers"][provider]["outputType"]
    if "byConfigKey" in output:
        return output.get("map", {}).get(config.get(output["byConfigKey"]), output["default"])
    return output
NOUNS = {"fields": "字段", "events": "事件"}


class CatalogService:
    def __init__(self, state: HostState, gate: Gate) -> None:
        self.state, self.gate = state, gate

    def get(self) -> dict:
        return {"protocolVersion": self.state.host["protocolVersion"], "host": self.state.host}

    def list(self, section: str) -> dict:
        items = self.state.store.list_host_fields() if section == "fields" else self.state.store.list_host_events()
        return {"items": items, "total": len(items)}

    def entry(self, section: str, code: str) -> dict:
        item = next((item for item in self.list(section)["items"] if item["code"] == code), None)
        if item is None:
            raise APIProblem(404, f"{NOUNS[section]}不存在：{code}")
        return item

    @staticmethod
    def _code(body: Any, path_code: str | None = None) -> str:
        if not isinstance(body, dict):
            raise APIProblem(422, "目录定义必须是对象", [issue("type", [], expected="object")])
        code = body.get("code")
        if not isinstance(code, str):
            raise APIProblem(422, "目录编码必须是字符串", [issue("type", ["code"], expected="string")])
        if path_code is not None and code != path_code:
            raise APIProblem(422, "目录编码不可变更", [issue("lockedField", ["code"], key="code")])
        return code

    def _candidate_issues(self, section: str, code: str, candidate: dict) -> list[dict]:
        """Engine issues of the catalog with the entry written: those of the entry relative to the request body
        (an issue on the entry itself is its code's), the others as `affected`.
        写入条目后的目录问题：该条目的问题相对请求体（条目自身的问题归于 code），其余为 affected。"""
        problems: list[dict] = []
        for item in self.gate.validate_host(candidate):
            path = item.get("path", [])
            if path[:2] == [section, code]:
                problems.append({**item, "path": path[2:] or ["code"]})
            elif len(path) >= 2:
                problems.extend(affected([{**item, "path": path[2:]}], str(path[1])))
            else:
                problems.append(item)
        if problems:
            return problems
        definitions, strategies = self.state.store.decision_snapshot()
        for definition in definitions:
            problems.extend(affected(self.gate.validate_variable(definition, definitions, candidate), definition["code"]))
        for event in sorted({item["event"] for item in strategies}):
            problems.extend(self.gate.strategy_issues([item for item in strategies if item["event"] == event], definitions, candidate))
        return problems

    def create(self, section: str, body: Any, deadline: Deadline | None = None) -> dict:
        return self._save(section, body, None, deadline)

    def update(self, section: str, code: str, body: Any, deadline: Deadline | None = None) -> dict:
        return self._save(section, body, code, deadline)

    def _save(self, section: str, body: Any, path_code: str | None, deadline: Deadline | None) -> dict:
        create = path_code is None
        code = self._code(body, path_code)
        check_deadline(deadline)
        table = SECTIONS[section]
        # The HTTP body carries the code; the host.json-shaped entry does not. / 请求体带 code，host.json 形状的条目不带。
        stored = {key: value for key, value in body.items() if key != "code"}
        candidate = copy.deepcopy(self.state.host)
        candidate[section][code] = stored
        _, _, baseline = self.gate.baseline()
        problems = self._candidate_issues(section, code, candidate)
        if problems:
            raise APIProblem(422, "宿主目录变更未通过现有定义校验", problems)
        with self.state.store.write(timeout_ms=write_timeout(deadline)) as conn:
            check_deadline(deadline)
            self.gate.assert_unchanged(conn, baseline)
            exists = conn.execute(f"SELECT 1 FROM {table} WHERE code=?", (code,)).fetchone()
            if create and exists:
                raise APIProblem(409, f"目录编码已存在：{code}")
            if not create and not exists:
                raise APIProblem(404, f"目录条目不存在：{code}")
            now = utc_now()
            if exists:
                conn.execute(f"UPDATE {table} SET definition=?,updated_at=?,updated_by=? WHERE code=?", (dumps(stored), now, ACTOR, code))
            else:
                conn.execute(f"INSERT INTO {table}(code,definition,created_at,updated_at,updated_by) VALUES (?,?,?,?,?)", (code, dumps(stored), now, now, ACTOR))
            # Group keys, targets and types may have changed: realtime state starts over; stored decisions stay.
            # 分组、目标和类型可能已变：实时状态清空，历史回溯保留。
            conn.execute("DELETE FROM demo_variable_state")
            self.state.store.log(conn, section[:-1], code, now, "update" if exists else "create", f"保存目录 {code}")
        self.state.reload_host()
        return {"code": code, **stored}

    def _references(self, section: str, code: str) -> set[str]:
        definitions, strategies = self.state.store.decision_snapshot()
        found: set[str] = set()
        for strategy in strategies:
            if (section == "events" and strategy["event"] == code) or (
                    section == "fields" and code in self.gate.strategy_dependencies(strategy, definitions).get("fields", [])):
                found.add(f"策略 {strategy['code']}")
        for definition in definitions:
            deps = self.gate.variable_dependencies(definition, definitions)
            if code in deps.get(section, []):
                found.add(f"变量 {definition['code']}")
        if section == "fields":
            found |= {f"事件 {event}" for event, item in self.state.host["events"].items() if code in item["fields"]}
        return found

    def delete(self, section: str, code: str, deadline: Deadline | None = None) -> None:
        check_deadline(deadline)
        _, _, baseline = self.gate.baseline()
        references = self._references(section, code)
        if references:
            raise APIProblem(409, f"目录条目 {code} 被引用，不能删除：{'、'.join(sorted(references))}")
        with self.state.store.write(timeout_ms=write_timeout(deadline)) as conn:
            self.gate.assert_unchanged(conn, baseline)
            check_deadline(deadline)
            if not conn.execute(f"DELETE FROM {SECTIONS[section]} WHERE code=?", (code,)).rowcount:
                raise APIProblem(404, f"目录条目不存在：{code}")
            conn.execute("DELETE FROM demo_variable_state")
            self.state.store.log(conn, section[:-1], code, utc_now(), "remove", f"删除目录 {code}")
        self.state.reload_host()
