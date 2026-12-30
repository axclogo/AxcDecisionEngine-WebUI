"""HTTP protocol pieces shared by every resource: problems, issues, times and request deadlines.
各资源共用的 HTTP 协议部件：错误、问题、时间与请求截止。"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any

from .script_runtime import Deadline

ACTOR = "reference"
MAX_EVENT_RECORD_BYTES = 64 * 1024
MAX_SNAPSHOT_BYTES = 256 * 1024
RFC3339 = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$")


class APIProblem(Exception):
    """An error response: status, message and, for invalid input, issues.
    错误响应：状态码、消息，以及输入不合法时的问题列表。"""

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


def stale_issue(path: list[str] | None = None) -> dict:
    return issue("staleData", path or [], reason="concurrentChange")


def affected(issues: list[dict], code: str) -> list[dict]:
    """Issues of another definition a write would break: ['affected', <code>, ...path in it].
    被写入波及的其他定义的问题：['affected', 编码, ...]。"""
    return [{**item, "path": ["affected", code, *item.get("path", [])]} for item in issues]


def utc_now() -> str:
    return rfc3339(datetime.now(timezone.utc))


def rfc3339(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse_time(value: str) -> datetime:
    if not isinstance(value, str) or not RFC3339.fullmatch(value):
        raise ValueError("RFC 3339 时间必须带时区")
    text = value[:-1] + "+00:00" if value.endswith("Z") else value
    # Python < 3.11 parses only 3 or 6 fraction digits. / Python 3.11 以下只解析 3 或 6 位小数秒。
    text = re.sub(r"\.(\d+)", lambda match: "." + (match.group(1) + "000000")[:6], text, count=1)
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError("RFC 3339 时间必须带时区")
    return parsed.astimezone(timezone.utc)


def check_deadline(deadline: Deadline | None) -> None:
    if deadline is not None:
        deadline.check()


def write_timeout(deadline: Deadline | None) -> int | None:
    """SQLite busy timeout for a write: the standard one, or what is left of a requested stop's 2s budget.
    写入的 busy_timeout：常规值，或已请求停止时 2 秒预算的剩余部分。"""
    if deadline is None:
        return None
    remaining = deadline.stop_remaining()
    if remaining is None:
        return None
    return max(1, min(30000, int(remaining * 1000)))
