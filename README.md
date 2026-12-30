# AxcDecisionEngine-WebUI

**把决策引擎从“配置可用”带到“命中可见”。**

`@axclogo/decision-workbench` 是决策引擎的 React SDK、独立工作台与参考宿主。浏览器使用真实引擎 WASM 校验变量和策略，宿主用同一套 Python 引擎完成保存门禁与决策执行；定义、状态、事件和完整执行轨迹保存在 SQLite。

一条命令启动完整演示：

```sh
npm run demo
```

打开 **http://127.0.0.1:8766**。页面与 API 共用同一个端口，不需要额外启动 Vite、Flink 或 Redis。

## 完整链路 Demo

演示围绕一条业务路径组织：

**字段管理 → 事件管理 → 变量管理 → 策略管理 → 实时接入 → 策略命中日志 → 事件回溯**

- **字段与事件**：先定义业务数据类型，再声明事件由哪些字段组成。
- **变量与策略**：配置累计、趋势、静态、表达式和脚本变量，组合条件、输出与频控，完成校验、试跑、上线和下线。
- **实时接入**：提交一条事件，立即获得真实引擎决策；轻量模拟模块提供计算变量快照，不伪装成流式计算平台。
- **命中与追溯**：从策略维度查看命中日志，再进入事件回溯，检查逐条策略结论、条件树与变量取值。
- **数据不丢**：目录、定义、状态、模拟事件、实时接入事件、命中日志与 trace 由宿主持久化；重启后继续操作。
- **交互规范**：新建和编辑使用 UIKit 弹窗，记录查看和执行回溯使用 UIKit 侧边抽屉。

字段、事件、实时接入与命中日志的接口约定见 [API 文档第 10 章](docs/API.zh-CN.md#10-字段事件实时接入与命中日志)，完整操作步骤见 **[Demo 使用指南](docs/DEMO.zh-CN.md)**。

## 快速开始

### 1. 安装前端依赖

仓库默认接入同目录下的本地 `AxcUIKit-TypeScript` 与 `AxcDecisionEngine/dist/package`。先构建两个包，再执行：

```sh
npm install --install-links
```

要求 Node.js >= 22.18.0。`--install-links` 用于正确打包本地目录依赖，避免 UIKit 解析到另一份 React。同级 `AxcUIKit-TypeScript` 需处于 `0.16.0` 对应版本；若仓库已前进，请先切到匹配版本再安装。

### 2. 启动 Demo

需要 Python 3.9+，依赖用 [uv](https://docs.astral.sh/uv/) 安装：

```sh
uv venv .venv --python 3.13
uv pip install --python .venv/bin/python ../AxcDecisionEngine/dist/wheels/axc_decision_engine-1.0.0-*.whl
uv pip install --python .venv/bin/python -r server/requirements.txt
npm run demo
```

wheel 需先从 `AxcDecisionEngine` 构建或获取同版本产物。`npm run demo` 先构建 Demo，再由 FastAPI 在 8766 端口同时提供页面和 `/api`。

SQLite 默认保存在 `server/data.sqlite3`，可通过 `AXCDECISION_DB` 指定其他路径。示例目录、已验证变量与策略、固定插件答复位于 `server/fixtures/`。已有数据库不会被种子文件覆盖。

仅开发前端时，可另开终端运行 `npm run dev`（5173），它会将 `/api` 代理到 8766；这不是 Demo 的必需步骤。

## SDK 与 Demo 的边界

| 层 | 负责什么 | 不负责什么 |
| --- | --- | --- |
| **React SDK** `@axclogo/decision-workbench` | Provider、HTTP Client、变量/策略/模拟/回溯页面、协议类型、导航上下文、样式 | 不初始化引擎，不实现后端，不直接读写 SQLite，不启动实时任务 |
| **Demo / 参考宿主** `app/` + `server/` | 独立工作台导航、字段/事件管理页、REST API、持久化、脚本运行时、模拟计算、插件 fixture | 不是生产后端，不提供鉴权、分布式流计算或真实外部服务 |
| **引擎** | WASM 校验、依赖分析、条件求值；宿主侧 Python 决策执行 | 不负责页面、网络接入和业务存储 |
| **宿主应用** | 初始化并注入同版本引擎，实现或复用 Client，映射导航，提供权限与业务基础设施 | 不应复制 SDK 的协议与校验规则 |

npm tarball 只发布 `dist`、文档和嵌入示例，**不包含 `server/`**。需要持久化与执行能力时，宿主自行实现 API，或单独获取参考宿主源码。

### SDK 嵌入

SDK 根入口不导出页面，按需引入 `/variables`、`/strategies`、`/simulation`、`/trace` 等子路径，并导入一次 `styles.css`：

```tsx
import { createHttpClient } from '@axclogo/decision-workbench/client';
import { DecisionProvider } from '@axclogo/decision-workbench/provider';
import { VariablesPage } from '@axclogo/decision-workbench/variables';
import '@axclogo/decision-workbench/styles.css';
```

宿主负责初始化与后端同版本的引擎（`@axclogo/decision-engine` 是 peer 依赖，SDK 的协议类型直接来自它的 `/protocol`），用 `adaptDecisionEngine(engineModule)` 校验导出与协议版本后注入 `DecisionProvider`；语言包与主题由宿主的 Semi `LocaleProvider` / 主题提供；插件策略需要宿主 `initEval` 后传入 `pluginEvaluator={createPluginEvaluator(evalModule)}`，不传则插件选项禁用。字段或事件变更后调用 `useRefreshCatalog()` 刷新目录。网关包了一层外壳（如 `{ code, msg, data }`）时只需给 `createHttpClient` 传 `decode`；自定义 client 只需实现所嵌页面用到的方法（`clientRequirements`）。peerDependencies：`react`、`react-dom`、`@douyinfe/semi-ui`、`@douyinfe/semi-icons`、`@axclogo/decision-engine`、`@axclogo/uikit`、`@tanstack/react-query`、`@codemirror/*`，`@axclogo/eval` 可选。完整示例见 [API 文档](docs/API.zh-CN.md#9-sdk-嵌入与运行) 与 `examples/embed.tsx`。

`adaptDecisionEngine` 检查引擎导出与协议版本，Provider 再比较宿主目录的协议版本并校验目录；失败时显示内联错误和重试入口，不用空结果或伪造结果冒充引擎。

### SDK 内部结构

- **协议类型**：引擎拥有的类型一律取自 `@axclogo/decision-engine/protocol`；SDK 只补充宿主目录、宿主 HTTP 记录等引擎不拥有的部分。
- **引擎会话**（`src/core/session.ts`）：页面访问引擎的唯一入口。会话绑定引擎、已校验的宿主目录与变量定义，返回结果或问题，不向页面抛异常。
- **引擎未公开的规则**（`src/core/engine-rules.ts`）：唯一的临时副本，每一条都有对照真实引擎的测试，并登记在 [引擎接口请求](docs/ENGINE-REQUESTS.md) 中，引擎公开后删除。
- **数据获取**：全部经 React Query；放弃的请求离开其查询键，由 React Query 取消 HTTP。
- **问题路径**：问题在不同坐标系之间的移动只经过 `src/core/issues.ts`。
- **边界测试**（`tests/boundaries.test.tsx`）在源码层面检查以上规则，以及 Demo 只通过包入口使用 SDK。

## 文档

| 文档 | 内容 |
| --- | --- |
| [Demo 使用指南](docs/DEMO.zh-CN.md) | 完整操作流程、实时计算模拟边界、持久化验证与生产替换点 |
| [宿主 HTTP API](docs/API.zh-CN.md) | 完整路由、请求/响应、错误 envelope |
| [引擎接口请求](docs/ENGINE-REQUESTS.md) | SDK 暂存的引擎规则副本，以及需要引擎公开的接口 |
| `server/` | FastAPI + SQLite 参考宿主源码 |

## 验证

```sh
npm run typecheck
npm run lint
npm test
npm run test:coverage
npm run test:server
npm run test:browser
npm run test:package
```

所有测试都使用真实引擎（node WASM），没有引擎替身：单元与组件测试覆盖核心模块、Client、Provider 与页面，并逐条对照引擎验证 SDK 暂存的规则副本；Playwright 每次启动全新的参考宿主（FastAPI + SQLite + Python 引擎），在浏览器中走完 Demo 的完整链路；装包检查在空项目安装 tarball 与 peers，并构建全部子路径。运行服务端测试前执行 `uv pip install --python .venv/bin/python -r server/requirements-test.txt`。CI 需要同版本、可构建的 `AxcUIKit-TypeScript` 与 `AxcDecisionEngine` 源码。

## 当前限制

- 当前联调版本为 `@axclogo/decision-engine@1.0.0`、`@axclogo/uikit@0.16.0` 与 `@axclogo/eval@0.6.0`，发布前需确认版本一致。
- SDK 只接收宿主注入的已初始化引擎；缺少引擎时 Provider 显示错误，不会启动页面。
- 引擎尚未公开的少量规则由 SDK 与参考宿主各暂存一份副本，清单与引擎侧需求见 [引擎接口请求](docs/ENGINE-REQUESTS.md)。
- 参考宿主不含鉴权、真实累计/趋势计算方、真实取值方、真实插件或 AI 模型调用。频控标记由实时接入写入并跨请求生效；模拟试跑读取频控状态但不消耗。
- 实时接入使用轻量模拟：逐条处理请求，不提供消息队列、窗口状态、Exactly-once、背压或故障恢复。
- 模拟变量与插件结果是 fixture，不代表真实业务数据；生产替换点见 [Demo 使用指南](docs/DEMO.zh-CN.md#5-生产替换点)。

## 目录

```text
src/
  core/                 # 协议类型、引擎会话、引擎规则副本、问题路径、编辑逻辑（无 React）
  components/           # 页面共用的表单与展示组件
  variables/ strategies/ simulation.tsx trace.tsx   # 页面
app/                    # Demo 宿主：只通过包入口使用 SDK
server/
  app.py                # FastAPI 路由与错误 envelope
  service.py            # 组合根：存储、宿主目录、引擎门禁与各资源服务
  catalog.py variables.py strategies.py decisions.py  # 按资源划分的用例
  gate.py               # 引擎门禁：校验、测试、依赖影响面、并发写检查
  engine_rules.py       # 引擎未公开规则的宿主侧副本
  protocol.py           # 错误、问题、时间与请求截止
  store.py              # SQLite 存储（含频控标记）
  demo_runtime.py       # 轻量实时变量状态
  engine.py             # Python 引擎延迟导入
  script_runtime.py     # QuickJS 运行时
  fixtures/host.json    # 宿主目录种子
  fixtures/demo.json    # 首次启动的已验证变量与策略
  fixtures/plugins.json # 固定插件答复
docs/API.zh-CN.md       # 完整 HTTP 协议
docs/ENGINE-REQUESTS.md # 需要引擎公开的接口
docs/DEMO.zh-CN.md      # 完整链路操作指南
```
