"""The reference host: one store, one host catalog and one engine gate, shared by the resource services.
参考宿主：各资源服务共享同一存储、宿主目录与引擎门禁。"""
from __future__ import annotations

import json
import threading
from datetime import datetime, timezone

from .catalog import CatalogService
from .decisions import DecisionRunner, load_plugins
from .demo_runtime import DemoRuntime
from .engine import get_engine
from .gate import Gate, HostState
from .protocol import APIProblem, rfc3339
from .script_runtime import QuickJSRuntime
from .store import SERVER_DIR, Store
from .strategies import StrategyService
from .variables import VariableService

FIXTURES = SERVER_DIR / "fixtures"


class DecisionService:
    """`catalog`, `variables`, `strategies` and `decisions` serve the HTTP routes; `realtime` serves the Demo's ingest.
    Call `initialize()` before use: it checks the catalog against the engine and seeds an empty database."""

    def __init__(self, store: Store | None = None, *, sample_events: bool = False) -> None:
        store = store or Store()
        if store.read_host() is None:
            store.write_host(json.loads((FIXTURES / "host.json").read_text(encoding="utf-8")))
        # The fixture seeds catalog rows once; afterwards the SQLite catalog tables are authoritative.
        # 种子仅写入一次目录行；之后以 SQLite 目录表为准。
        store.seed_host_catalog(store.read_host())
        self.store = store
        self.state = HostState(store)
        self.gate = Gate(self.state)
        self.catalog = CatalogService(self.state, self.gate)
        self.variables = VariableService(self.state, self.gate)
        self.strategies = StrategyService(self.state, self.gate)
        self.decisions = DecisionRunner(self.state, self.gate, load_plugins(FIXTURES / "plugins.json"))
        self.realtime = DemoRuntime(self.state, self.decisions)
        # Only the reference Demo app ingests sample events; other hosts and tests start with an empty event log.
        # 只有参考 Demo 应用写入样例事件；其他宿主与测试的事件表从空开始。
        self.sample_events = sample_events
        self._ready = False
        self._ready_lock = threading.Lock()

    @property
    def runtime(self) -> QuickJSRuntime | None:
        return self.state.runtime

    def initialize(self) -> None:
        """Checks the engine and the stored catalog once, starts the script runtime and seeds an empty database.
        Catalog writes are validated by the engine themselves, so the catalog stays valid afterwards.
        只检查一次引擎与目录、启动脚本运行时并为空库填充种子；之后的目录写入各自经引擎校验。"""
        if self._ready:
            return
        with self._ready_lock:
            if self._ready:
                return
            engine = get_engine()
            issues = self.gate.validate_host(self.state.host)
            if issues:
                raise APIProblem(422, "宿主目录校验失败", issues)
            if engine.PROTOCOL_VERSION != self.state.host.get("protocolVersion"):
                raise APIProblem(422, "宿主目录 protocolVersion 与 Python 引擎不一致")
            if self.state.runtime is None:
                self.state.runtime = QuickJSRuntime()
            self._seed()
            self._ready = True

    def _seed(self) -> None:
        """Seeds only a fresh database, never overwriting host data: the Demo variables and strategies (online) and,
        for the Demo app, sample events through the realtime path so traces show real condition paths.
        仅为空库填充种子：Demo 变量与策略（上线），Demo 应用另经实时链路写入样例事件。"""
        if self.store.variable_definitions() or self.store.all_strategies():
            return
        seed = json.loads((FIXTURES / "demo.json").read_text(encoding="utf-8"))
        for definition in seed["variables"]:
            self.variables.create(definition)
        for strategy in seed["strategies"]:
            self.strategies.create(strategy)
            self.strategies.set_status(strategy["code"], "online")
        for event in seed.get("events", []) if self.sample_events else []:
            record = {"createdAt": rfc3339(datetime.now(timezone.utc)), **event["eventRecord"]}
            self.realtime.ingest({"eventCode": event["eventCode"], "eventRecord": record, "includeDraft": False, "pluginMode": "asConfigured"})
