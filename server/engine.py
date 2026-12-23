"""Lazy engine adapter; importing the host does not require an installed wheel.
惰性引擎适配层；导入宿主不要求已安装引擎 wheel。"""
from __future__ import annotations

import importlib
import json
import threading
from typing import Any

_engine: Any = None
_engine_lock = threading.Lock()


class EngineUnavailable(RuntimeError):
    pass


def _validate_engine(module: Any) -> None:
    required = (
        "validate_host", "validate_variable", "variable_dependencies", "strategy_dependencies",
        "run_variable_tests", "validate_decision_set", "compile", "plan",
        "decide", "resume", "definition_hash",
    )
    missing = [name for name in required if not callable(getattr(module, name, None))]
    missing.extend(name for name in ("PROTOCOL_VERSION", "PROTOCOL_CONSTANTS")
                   if not hasattr(module, name))
    if missing:
        raise EngineUnavailable(
            "已安装的 axc_decision_engine 接口不完整，缺少：" + ", ".join(missing)
            + "。请安装与 WebUI 协议匹配的版本。"
        )
    if isinstance(module.PROTOCOL_VERSION, bool) or not isinstance(module.PROTOCOL_VERSION, int):
        raise EngineUnavailable("已安装的 Python 决策引擎 PROTOCOL_VERSION 协议非法")
    constants = module.PROTOCOL_CONSTANTS
    if not isinstance(constants, dict) or not constants:
        raise EngineUnavailable("已安装的 Python 决策引擎 PROTOCOL_CONSTANTS 协议非法")


def get_engine() -> Any:
    global _engine
    if _engine is not None:
        return _engine
    with _engine_lock:
        if _engine is not None:
            return _engine
        try:
            candidate = importlib.import_module("axc_decision_engine")
        except ImportError as exc:
            raise EngineUnavailable(
                "未安装 Python 决策引擎 axc-decision-engine。请安装已发布的同版本 wheel，"
                "或从 AxcDecisionEngine 仓库构建后执行 "
                "python -m pip install <axc_decision_engine-...whl>；"
                "参考宿主不会伪造校验、脚本或决策结果。"
            ) from exc
        _validate_engine(candidate)
        # Cache only a verified adapter so a broken installation cannot become a
        # partially usable global singleton.
        # 仅缓存已验证的适配层，避免损坏安装变成部分可用的全局单例。
        _engine = candidate
        return _engine


def require_engine() -> Any:
    return get_engine()


def engine_input_issue(exc: Exception) -> dict:
    """Translate only the engine's explicit structured engineInput error.
    仅转换引擎显式提供的结构化 engineInput 错误。"""
    detail = None
    if len(exc.args) == 1 and isinstance(exc.args[0], str):
        try:
            payload = json.loads(exc.args[0])
        except ValueError:
            payload = None
        if isinstance(payload, dict) and payload.get("kind") == "engineInput" and isinstance(payload.get("detail"), str):
            detail = payload["detail"]
    if detail is None:
        raise ValueError("不是结构化 engineInput 异常") from exc
    return {"code": "engineInput", "path": [], "params": {"detail": detail}}
