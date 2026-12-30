"""Small SQLite repository; protocol JSON remains authoritative.
轻量 SQLite 仓库；协议 JSON 保持原样存储，不做宿主侧改写。"""
from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import weakref
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator

SERVER_DIR = Path(__file__).resolve().parent
DEFAULT_DB = SERVER_DIR / "data.sqlite3"


def dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def loads(value: str) -> Any:
    return json.loads(value)


class Store:
    def __init__(self, path: str | Path | None = None) -> None:
        requested = str(path or os.environ.get("AXCDECISION_DB", str(DEFAULT_DB)))
        # Shared-cache in-memory SQLite rejects concurrent writers with SQLITE_LOCKED
        # despite busy_timeout; a private temporary WAL database preserves isolation
        # and real reader/writer concurrency without a process-wide Python lock.
        # 共享缓存内存库会忽略 busy_timeout 并立即拒绝并发写；私有临时 WAL 库
        # 在不加进程级 Python 锁的前提下保留隔离性和真实读写并发语义。
        self._temporary = tempfile.TemporaryDirectory(prefix="decision-workbench-") if requested == ":memory:" else None
        self.path = Path(self._temporary.name) / "memory.sqlite3" if self._temporary else Path(requested)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._cleanup = weakref.finalize(self, self._temporary.cleanup) if self._temporary else None
        with self.connection() as conn:
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("PRAGMA journal_mode = WAL")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS metadata (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS variables (
                    code TEXT PRIMARY KEY,
                    definition TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    updated_by TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS strategies (
                    code TEXT PRIMARY KEY,
                    strategy TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    updated_by TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    entity TEXT NOT NULL,
                    code TEXT NOT NULL,
                    at TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    action TEXT NOT NULL,
                    summary TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS logs_entity_code ON logs(entity, code, id);
                CREATE TABLE IF NOT EXISTS events (
                    event_id TEXT PRIMARY KEY,
                    source TEXT NOT NULL DEFAULT 'live',
                    event_code TEXT NOT NULL,
                    decided_at TEXT NOT NULL,
                    hit INTEGER NOT NULL,
                    decision TEXT,
                    incomplete INTEGER NOT NULL,
                    hit_count INTEGER NOT NULL,
                    detail TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS events_time ON events(decided_at DESC);
                CREATE INDEX IF NOT EXISTS events_code ON events(event_code);
                CREATE TABLE IF NOT EXISTS host_fields (
                    code TEXT PRIMARY KEY,
                    definition TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    updated_by TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS host_events (
                    code TEXT PRIMARY KEY,
                    definition TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    updated_by TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS demo_variable_state (
                    code TEXT PRIMARY KEY,
                    state TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS frequency_marks (
                    strategy TEXT NOT NULL,
                    status TEXT NOT NULL,
                    key TEXT NOT NULL,
                    expires_at REAL NOT NULL,
                    PRIMARY KEY (strategy, status, key)
                );
                """
            )
            # Databases created before decisions carried their source hold only live events.
            # 早于“来源”字段的数据库只有实时事件。
            if "source" not in {row["name"] for row in conn.execute("PRAGMA table_info(events)")}:
                conn.execute("ALTER TABLE events ADD COLUMN source TEXT NOT NULL DEFAULT 'live'")
            conn.commit()

    def close(self) -> None:
        if self._cleanup is not None:
            self._cleanup()

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        # Connections are operation-scoped so WAL readers remain independent of
        # writers; only short write critical sections are serialized.
        # 连接按操作隔离，WAL 读不受写阻塞；仅串行化短写临界区。
        conn = sqlite3.connect(f"file:{self.path}?mode=rwc", uri=True, timeout=30, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 30000")
        try:
            yield conn
        finally:
            conn.close()

    @contextmanager
    def write(self, timeout_ms: int | None = None) -> Iterator[sqlite3.Connection]:
        with self.connection() as conn:
            if timeout_ms is not None:
                # Stop-aware callers may bound lock acquisition; ordinary writes
                # retain the repository's 30s busy_timeout baseline.
                # 停止控制可限制取锁等待；普通写保留仓库的 30 秒 busy_timeout 基线。
                conn.execute(f"PRAGMA busy_timeout = {max(1, int(timeout_ms))}")
            conn.execute("BEGIN IMMEDIATE")
            try:
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise

    def read_host(self) -> dict | None:
        with self.connection() as conn:
            row = conn.execute("SELECT value FROM metadata WHERE key='host'").fetchone()
        return loads(row["value"]) if row else None

    def write_host(self, host: dict) -> None:
        with self.write() as conn:
            conn.execute("INSERT OR REPLACE INTO metadata(key, value) VALUES ('host', ?)", (dumps(host),))

    def seed_host_catalog(self, host: dict) -> None:
        """Seed catalog rows once from the host fixture; later edits and deletions are never overwritten.
        仅从宿主种子写入一次目录行；之后的编辑与删除不会被覆盖。"""
        now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        with self.write() as conn:
            # One-way marker: a restart must not resurrect deleted catalog entries.
            # 单向标记：重启时不得复活已删除的目录条目。
            if conn.execute("SELECT 1 FROM metadata WHERE key='host_catalog_seeded'").fetchone():
                return
            for table in ("host_fields", "host_events"):
                for code, definition in host[table.removeprefix("host_")].items():
                    conn.execute(
                        f"INSERT OR IGNORE INTO {table}(code,definition,created_at,updated_at,updated_by) "
                        "VALUES (?,?,?,?,?)", (code, dumps(definition), now, now, "seed"),
                    )
            conn.execute("INSERT INTO metadata(key,value) VALUES ('host_catalog_seeded','1')")

    @staticmethod
    def catalog(conn: sqlite3.Connection) -> dict:
        """Assemble the authoritative catalog from relational rows in one snapshot.
        在同一快照中从关系表组装权威目录。"""
        row = conn.execute("SELECT value FROM metadata WHERE key='host'").fetchone()
        host = loads(row["value"]) if row else {}
        host["fields"] = {row["code"]: loads(row["definition"]) for row in conn.execute(
            "SELECT code,definition FROM host_fields ORDER BY code")}
        host["events"] = {row["code"]: loads(row["definition"]) for row in conn.execute(
            "SELECT code,definition FROM host_events ORDER BY rowid")}
        return host

    def read_catalog(self) -> dict:
        with self.connection() as conn:
            return self.catalog(conn)

    def list_host_fields(self) -> list[dict]:
        with self.connection() as conn:
            rows = list(conn.execute("SELECT code,definition FROM host_fields ORDER BY code"))
        return [{"code": row["code"], **loads(row["definition"])} for row in rows]

    def list_host_events(self) -> list[dict]:
        with self.connection() as conn:
            rows = list(conn.execute("SELECT code,definition FROM host_events ORDER BY rowid"))
        return [{"code": row["code"], **loads(row["definition"])} for row in rows]

    @staticmethod
    def save_demo_state(conn: sqlite3.Connection, states: dict[str, dict], now: str) -> None:
        """Write runtime state in the same transaction as its event trace.
        在同一事务中写入与其事件回溯对应的运行时状态。"""
        for code, state in states.items():
            conn.execute(
                "INSERT INTO demo_variable_state(code,state,updated_at) VALUES (?,?,?) "
                "ON CONFLICT(code) DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at",
                (code, dumps(state), now),
            )

    @staticmethod
    def frequency_key(key: dict) -> str:
        return dumps({"field": key["field"], "value": key["value"]})

    def executed_frequencies(self, planned: list[dict], at: float) -> list[dict]:
        """Which planned frequency controls already ran for their key within their window, as the engine's
        `frequencyExecuted`. / 计划中的频控里，哪些键在窗口内已执行过。"""
        with self.connection() as conn:
            return [{"strategy": item["strategy"], "status": item["status"]} for item in planned if conn.execute(
                "SELECT 1 FROM frequency_marks WHERE strategy=? AND status=? AND key=? AND expires_at>?",
                (item["strategy"], item["status"], self.frequency_key(item["key"]), at)).fetchone()]

    @staticmethod
    def save_frequency_marks(conn: sqlite3.Connection, marks: list[dict], at: float, seconds: Callable[[dict], int]) -> None:
        """Records the decision's frequency marks; each blocks its strategy for its key until its window ends."""
        conn.execute("DELETE FROM frequency_marks WHERE expires_at<=?", (at,))
        for mark in marks:
            conn.execute(
                "INSERT INTO frequency_marks(strategy,status,key,expires_at) VALUES (?,?,?,?) "
                "ON CONFLICT(strategy,status,key) DO UPDATE SET expires_at=excluded.expires_at",
                (mark["strategy"], mark["status"], Store.frequency_key(mark["key"]), at + seconds(mark["window"])))

    def demo_states(self) -> dict[str, dict]:
        with self.connection() as conn:
            rows = list(conn.execute("SELECT code,state FROM demo_variable_state"))
        return {row["code"]: loads(row["state"]) for row in rows}

    def list_strategy_hits(self, code: str, page: int, page_size: int) -> dict:
        """Project real per-strategy conclusions from persisted event traces.
        从已持久化的事件回溯中提取真实逐策略结论。"""
        with self.connection() as conn:
            rows = list(conn.execute(
                "SELECT event_id,event_code,decided_at,detail FROM events "
                "WHERE source='live' AND event_code IN (SELECT json_extract(strategy,'$.event') FROM strategies WHERE code=?) "
                "ORDER BY decided_at DESC,rowid DESC", (code,),
            ))
        items = []
        for row in rows:
            detail = loads(row["detail"])
            for strategy in detail["result"].get("strategies", []):
                if strategy.get("code") != code or strategy.get("conclusion") not in {"hit", "trialHit"}:
                    continue
                items.append({
                    "eventId": row["event_id"], "eventCode": row["event_code"],
                    "decidedAt": row["decided_at"], "decision": detail["result"]["decision"],
                    "conclusion": strategy["conclusion"], "branch": strategy.get("branch"),
                    "outputs": strategy.get("outputs"),
                })
        return page_result(items, page, page_size)

    @staticmethod
    def _variables(conn: sqlite3.Connection) -> list[dict]:
        return [loads(row["definition"]) for row in conn.execute("SELECT definition FROM variables ORDER BY code")]

    @staticmethod
    def _strategies(conn: sqlite3.Connection) -> list[dict]:
        return [loads(row["strategy"]) for row in conn.execute("SELECT strategy FROM strategies ORDER BY code")]

    @staticmethod
    def _variable_record(row: sqlite3.Row) -> dict:
        return {
            "definition": loads(row["definition"]),
            "createdAt": row["created_at"], "updatedAt": row["updated_at"], "updatedBy": row["updated_by"],
        }

    @staticmethod
    def _strategy_record(row: sqlite3.Row) -> dict:
        return {
            "strategy": loads(row["strategy"]), "transitions": TRANSITIONS[loads(row["strategy"])["status"]],
            "createdAt": row["created_at"], "updatedAt": row["updated_at"], "updatedBy": row["updated_by"],
        }

    def variable_records_snapshot(self) -> tuple[list[dict], list[dict]]:
        """Every stored variable record and every strategy, read in one consistent snapshot.
        在同一快照中读取全部变量记录与策略。"""
        with self.connection() as conn:
            conn.execute("BEGIN")
            try:
                return ([self._variable_record(row) for row in conn.execute("SELECT * FROM variables ORDER BY code")],
                        self._strategies(conn))
            finally:
                conn.rollback()

    def variable_definitions(self) -> list[dict]:
        with self.connection() as conn:
            return self._variables(conn)

    def get_variable(self, code: str) -> dict | None:
        with self.connection() as conn:
            row = conn.execute("SELECT * FROM variables WHERE code=?", (code,)).fetchone()
        return self._variable_record(row) if row else None

    def all_strategies(self) -> list[dict]:
        with self.connection() as conn:
            return self._strategies(conn)

    def decision_snapshot(self) -> tuple[list[dict], list[dict]]:
        """Read both sides of dependency validation from one consistent snapshot.
        从同一一致快照读取依赖校验两侧的数据。"""
        with self.connection() as conn:
            conn.execute("BEGIN")
            try:
                return self._variables(conn), self._strategies(conn)
            finally:
                conn.rollback()

    def get_strategy(self, code: str) -> dict | None:
        with self.connection() as conn:
            row = conn.execute("SELECT * FROM strategies WHERE code=?", (code,)).fetchone()
        return self._strategy_record(row) if row else None

    def list_strategies(self, page: int, page_size: int, q: str | None, event: str | None, status: str | None) -> dict:
        with self.connection() as conn:
            rows = list(conn.execute("SELECT * FROM strategies"))
        items = []
        for row in rows:
            strategy = loads(row["strategy"])
            if q and q.lower() not in (strategy["code"] + " " + strategy["name"]).lower():
                continue
            if event and strategy["event"] != event:
                continue
            if status and strategy["status"] != status:
                continue
            items.append({
                "code": strategy["code"], "name": strategy["name"], "event": strategy["event"],
                "mode": strategy["mode"], "status": strategy["status"], "priority": strategy["priority"],
                "transitions": TRANSITIONS[strategy["status"]], "updatedBy": row["updated_by"], "updatedAt": row["updated_at"],
            })
        items.sort(key=lambda item: (item["event"], item["priority"], item["code"]))
        return page_result(items, page, page_size)

    @staticmethod
    def log(conn: sqlite3.Connection, entity: str, code: str, at: str, action: str, summary: str) -> None:
        conn.execute(
            "INSERT INTO logs(entity, code, at, actor, action, summary) VALUES (?, ?, ?, 'reference', ?, ?)",
            (entity, code, at, action, summary),
        )

    def get_log(self, entity: str, code: str, page: int, page_size: int) -> dict:
        with self.connection() as conn:
            rows = list(conn.execute(
                "SELECT at, actor, action, summary FROM logs WHERE entity=? AND code=? ORDER BY id DESC",
                (entity, code),
            ))
        return page_result([dict(row) for row in rows], page, page_size)

    def add_event(self, detail: dict, before_write: Callable[[sqlite3.Connection], None] | None = None,
                  timeout_ms: int | None = None) -> None:
        result = detail["result"]
        hit_count = sum(
            1 for item in result["strategies"]
            if item["status"] == "online" and item["conclusion"] == "hit"
        )
        with self.write(timeout_ms=timeout_ms) as conn:
            if before_write is not None:
                before_write(conn)
            conn.execute(
                "INSERT INTO events(event_id,source,event_code,decided_at,hit,decision,incomplete,hit_count,detail) "
                "VALUES (?,?,?,?,?,?,?,?,?)",
                (detail["eventId"], detail["source"], detail["eventCode"], result["decidedAt"], int(result["hit"]),
                 result["decision"], int(result["incomplete"]), hit_count, dumps(detail)),
            )

    def list_events(self, filters: dict, page: int, page_size: int) -> dict:
        clauses, params = [], []
        for column, key in (("event_code", "eventCode"), ("event_id", "eventId"), ("decision", "decision"), ("source", "source")):
            if filters.get(key):
                clauses.append(f"{column}=?")
                params.append(filters[key])
        for column, key in (("hit", "hit"), ("incomplete", "incomplete")):
            if filters.get(key) is not None:
                clauses.append(f"{column}=?")
                params.append(int(filters[key]))
        clauses.extend(["decided_at>=?", "decided_at<=?"])
        params.extend([filters["from"], filters["to"]])
        where = " AND ".join(clauses)
        with self.connection() as conn:
            total = conn.execute(f"SELECT COUNT(*) AS n FROM events WHERE {where}", params).fetchone()["n"]
            rows = list(conn.execute(
                f"SELECT event_id,source,event_code,decided_at,hit,decision,incomplete,hit_count "
                f"FROM events WHERE {where} ORDER BY decided_at DESC, rowid DESC LIMIT ? OFFSET ?",
                (*params, page_size, (page - 1) * page_size),
            ))
        items = [{
            "eventId": row["event_id"], "source": row["source"], "eventCode": row["event_code"], "decidedAt": row["decided_at"],
            "hit": bool(row["hit"]), "decision": row["decision"], "incomplete": bool(row["incomplete"]),
            "hitCount": row["hit_count"],
        } for row in rows]
        return {"items": items, "total": total, "page": page, "pageSize": page_size}

    def get_event(self, event_id: str) -> dict | None:
        with self.connection() as conn:
            row = conn.execute("SELECT detail FROM events WHERE event_id=?", (event_id,)).fetchone()
        return loads(row["detail"]) if row else None


TRANSITIONS = {
    "draft": ["trial", "online"], "trial": ["online", "offline"],
    "online": ["offline"], "offline": ["trial", "online"],
}


def page_result(items: list, page: int, page_size: int) -> dict:
    start = (page - 1) * page_size
    return {"items": items[start:start + page_size], "total": len(items), "page": page, "pageSize": page_size}
