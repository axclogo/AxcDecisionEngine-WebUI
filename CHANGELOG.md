# Changelog

## 0.1.0（未发布）

首个版本。

### SDK

- 子路径入口：`/provider`、`/variables`、`/strategies`、`/simulation`、`/trace`、`/client`、`/core`、`/nav`、`/styles.css`；根入口不导出页面，`/core` 只导出协议类型、client 契约、引擎适配与问题文案。
- `DecisionProvider` 校验引擎与宿主目录、加载变量定义，并向页面提供一个引擎会话（`useDecision().session`）；页面只通过会话访问引擎，引擎异常一律转为问题。引擎、语言包、主题、路由与插件求值器由宿主注入。
- 协议类型直接来自 `@axclogo/decision-engine/protocol`（peer 依赖），SDK 只补充宿主目录与宿主 HTTP 记录等引擎不拥有的类型。
- 引擎尚未公开的规则集中在一个模块，逐条有对照真实引擎的测试；清单与给引擎团队的需求见 `docs/ENGINE-REQUESTS.md`。
- 全部数据获取经 React Query，放弃的请求（改了输入、关闭抽屉、取消等待）会取消 HTTP；`queryKeys` 导出全部查询键。
- `/core` 另导出协议取值的标签与格式化（`DATA_TYPE_LABELS`、`CONCLUSION_LABELS`、`decisionText`、`branchText`、`formatHostDateTime` 等）；`/simulation` 导出 `EventRecordForm`。
- `adaptDecisionEngine(module)` 校验已初始化引擎模块的导出、`PROTOCOL_CONSTANTS` 与协议版本（`1`）。
- `createHttpClient` 对接 [宿主 HTTP API](docs/API.zh-CN.md)：支持 `base`、`headers`、`credentials`、`fetch` 与 `decode`（网关统一外壳时只替换响应解析）。
- 自定义 client 按页面实现：Provider 只调用 `catalog.get` 与 `variables.definitions`，各页面所需方法见 `clientRequirements`，缺失时页面列出全部缺失方法。
- `NavProvider` 只需 `variable(code?)` / `strategy(code?)`；页面属性 `code`、`event`、`eventCode`、`eventId` 随宿主变化。
- 页面默认 `presentation="overlay"`：列表常驻，新建/编辑用 UIKit `Dialog`，查看与回溯用 UIKit `Drawer`；`inline` 用于整页编辑。编辑器每次打开都重新读取记录。
- 变量：累计（次数、去重个数、求和、最大值、最小值、平均值、历史值、TOP N）、趋势、静态、表达式、脚本五种；表达式编辑器基于 UIKit `CodeEditor`，提供补全、悬停说明、语法检查与公式说明。
- 策略：条件、分支与插件三种判断方式，输出、频控、状态流转与优先级；查看抽屉显示变更记录。插件策略需宿主传入 `pluginEvaluator`。
- 模拟试跑与事件回溯：回溯用 UIKit `StrategyExecutionReport` 展示引擎产出的 AxcEval `ConditionReport`。
- 界面遵循 UIKit 规范：`DataCrudTable` 列表、Semi 控件 `size="small"`、错误用 Tooltip、说明用 i 图标。
- peer 依赖：`react`、`react-dom`、`@douyinfe/semi-ui`、`@douyinfe/semi-icons`、`@tanstack/react-query`、`@axclogo/uikit ^0.16.0`、`@codemirror/*`；`@axclogo/eval ^0.6.0` 可选。产物不打包任何 peer。

### 参考宿主与 Demo（仅源码仓库）

- FastAPI + SQLite 参考宿主：全部 HTTP 路由、统一错误 envelope、保存门禁、传递影响面校验、变更记录、并发冲突检测与请求大小限制；按资源划分（目录、变量、策略、决策），共用一个引擎门禁。
- 写接口的问题路径相对请求体，波及其他定义的问题为 `["affected", 编码, ...]`。
- 频控：实时接入记录频控标记，窗口内同一键值跳过；模拟试跑读取频控状态但不消耗。
- QuickJS 脚本测试运行时、固定插件 fixture、轻量实时接入、策略命中日志与事件回溯。
- 完整链路 Demo：字段 → 事件 → 变量 → 策略 → 实时接入 → 命中日志 → 回溯；`npm run demo` 单端口启动。
- 验证：全部测试使用真实引擎；架构边界测试；共享 HTTP 契约；Playwright 对全新参考宿主做完整链路验收；覆盖率门禁与空项目装包检查。

### 当前限制

- 宿主必须安装与后端同版本的引擎并注入已初始化实例。
- 参考宿主不包含鉴权、真实计算方/取值方、真实插件或 AI 模型调用。
