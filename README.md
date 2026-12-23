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

要求 Node.js >= 22.18.0。`--install-links` 用于正确打包本地目录依赖，避免 UIKit 解析到另一份 React。同级 `AxcUIKit-TypeScript` 需处于 `0.15.0` 对应版本；若仓库已前进，请先切到匹配版本再安装。

### 2. 启动 Demo

需要 Python 3.9+：

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install ../AxcDecisionEngine/dist/wheels/axc_decision_engine-1.0.0-*.whl
python -m pip install -r server/requirements.txt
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

宿主必须先初始化与后端同版本的引擎，显式适配 `PROTOCOL_VERSION` / `PROTOCOL_CONSTANTS`，再注入 `DecisionProvider`，将 client 的 base 指向宿主 API。完整示例与引擎适配说明见 [API 文档](docs/API.zh-CN.md#9-sdk-嵌入与运行)。

Provider 会检查引擎导出、协议版本与宿主目录；失败时显示内联错误和重试入口，不用空结果或伪造结果冒充引擎。正式 Demo 使用真实 WASM；`tests/mock-engine.ts` 仅用于内存浏览器验收，不进入发布包。

## 文档

| 文档 | 内容 |
| --- | --- |
| [Demo 使用指南](docs/DEMO.zh-CN.md) | 完整操作流程、实时计算模拟边界、持久化验证与生产替换点 |
| [宿主 HTTP API](docs/API.zh-CN.md) | 完整路由、请求/响应、错误 envelope |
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

单元测试覆盖核心协议、Client、Provider 与导航逻辑，并用 WebUI 自持的契约用例验证真实 WASM 的依赖、趋势、脚本测试和完整决策执行；Playwright 使用真实 WASM + UIKit 验证交互；装包检查在空项目安装 tarball 与 peers，并构建全部子路径。运行服务端测试前安装 `server/requirements-test.txt`。CI 需要同版本、可构建的 `AxcUIKit-TypeScript` 与 `AxcDecisionEngine` 源码。

## 当前限制

- 当前联调版本为 `@axclogo/decision-engine@1.0.0` 与 `@axclogo/uikit@0.15.0`，发布前需确认版本一致。
- 引擎 peer 为 optional，因为 SDK 只接收宿主注入的实例；缺少已初始化引擎时无法启动。
- 参考宿主不含鉴权、真实累计/趋势计算方、真实取值方、真实插件或 AI 模型调用。
- 实时接入使用轻量模拟：逐条处理请求，不提供消息队列、窗口状态、Exactly-once、背压或故障恢复。
- 模拟变量与插件结果是 fixture，不代表真实业务数据；生产替换点见 [Demo 使用指南](docs/DEMO.zh-CN.md#5-生产替换点)。

## 目录

```text
app/                    # Demo 入口、完整链路页面与导航
server/
  app.py                # FastAPI 路由与错误 envelope
  service.py            # 保存门禁、影响面、模拟与回溯用例
  store.py              # SQLite 存储
  demo_runtime.py       # 轻量实时变量状态模拟
  engine.py             # Python 引擎延迟导入
  script_runtime.py     # QuickJS 运行时
  fixtures/host.json    # 宿主目录种子
  fixtures/demo.json    # 首次启动的已验证变量与策略
  fixtures/plugins.json # 固定插件答复
docs/API.zh-CN.md       # 完整 HTTP 协议
docs/DEMO.zh-CN.md      # 完整链路操作指南
```
