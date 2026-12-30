# 宿主 HTTP API（中文）

本文是《决策引擎 UI 开发指南》第 6 章的展开。参考实现见 `server/`，协议版本为 **1**。所有路由挂在 `/api` 下（嵌入其他宿主时可换 base），请求与响应字段一律 camelCase，JSON 时间一律为带时区的 RFC 3339 字符串。

- 参考宿主：FastAPI + SQLite，入口 `server.app:app`。
- 引擎：Python 包 `axc_decision_engine`，按请求延迟导入；缺失时启动失败，绕过 lifespan 的直接请求返回 `503`，均给出安装提示。宿主不会伪造引擎结果。
- 脚本：QuickJS，16 MiB 内存上限，超时按变量定义中的 `timeoutMs` 强制中断；脚本没有网络、文件、时钟、随机数或 Node.js I/O。
- 分页：`page` 从 1 开始，默认 1；`pageSize` 默认 20、最大 100。分页响应统一为 `{ items, total, page, pageSize }`。

## 1. 宿主目录

### `GET /api/catalog`

响应：

```json
{
  "protocolVersion": 1,
  "host": {
    "protocolVersion": 1,
    "timezone": "Asia/Shanghai",
    "fields": {},
    "events": {},
    "aggregations": {},
    "providers": {},
    "expression": { "functions": [], "methods": [] },
    "channels": [],
    "decisionLevels": [
      { "id": "REJECT", "label": "拒绝" },
      { "id": "PENDING", "label": "待定" },
      { "id": "PASS", "label": "通过" }
    ],
    "labelRule": { "pattern": "^[a-z0-9_]+$", "maxLength": 32, "maxCount": 10 }
  }
}
```

上例省略了字段、事件、统计方式、取值方和通道的具体目录项。完整种子数据在 `server/fixtures/host.json`：下单、登录两个示例事件；累计/趋势/静态等目录；`REJECT`、`PENDING`、`PASS` 三级决策；Asia/Shanghai 时区。`providers` 使用引擎指南 3.1 的数据形式（`config` 数组和 `outputType`）。

SDK 启动时严格比较 `protocolVersion` 与 `engine.PROTOCOL_VERSION`，再调用 `engine.validateHost(host)`。目录不合法时 Provider 显示内联错误，不渲染业务页面。

## 2. 变量

### `GET /api/variables`

查询参数：

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `page` / `pageSize` | integer | 分页 |
| `q` | string | 名称或编码关键字，不区分大小写 |
| `kind` | string | `aggregate` / `trend` / `lookup` / `expression` / `script` |

响应 `Paged<VariableRow>`：

```json
{
  "items": [{
    "code": "order_amount", "name": "下单金额", "kind": "aggregate",
    "outputType": "number", "referencedBy": 0,
    "updatedBy": "reference", "updatedAt": "2026-01-01T00:00:00.000Z"
  }],
  "total": 1, "page": 1, "pageSize": 20
}
```

`referencedBy` 由引擎依赖分析计算，等于直接引用它的变量数 + 策略数。趋势的 `outputType` 为 `number/enum`。

### `GET /api/variables/_definitions`

返回全部 `VariableDefinition[]`，按编码排序，不含记录元数据。供 SDK 校验上下文使用。

### `POST /api/variables`

请求体为 `VariableDefinition`：

```json
{
  "version": 1, "code": "order_count", "name": "下单次数", "description": "",
  "kind": "aggregate",
  "spec": {
    "events": ["order"], "precondition": null, "groupBy": ["user"],
    "function": "count", "window": { "type": "near", "count": 1, "unit": "day" },
    "maxLag": { "count": 1, "unit": "hour" }
  }
}
```

成功返回 `201` 和：

```json
{
  "definition": { "version": 1, "code": "order_count", "name": "下单次数", "description": "", "kind": "aggregate", "spec": {} },
  "createdAt": "2026-01-01T00:00:00.000Z",
  "updatedAt": "2026-01-01T00:00:00.000Z",
  "updatedBy": "reference"
}
```

（此处 `spec` 为缩写，实际为请求保存的完整 spec。）

### `GET /api/variables/{code}`

返回 `VariableRecord`，不存在返回 `404`。

### `PUT /api/variables/{code}`

请求体为完整 `VariableDefinition`。成功返回更新后的 `VariableRecord`。

服务端锁定规则（均返回 `422`，问题码 `lockedField`）：

- 编码、种类不可变。
- 累计原窗口为 `unbounded`：只能改名称、描述。
- 累计原窗口不是 `unbounded`：不能改为 `unbounded`。
- 静态：`provider`、`config` 不可变。
- 表达式：`spec.event` 不可变。

### `DELETE /api/variables/{code}`

成功返回 `204`，无响应体。被变量或策略引用返回 `409`，`error` 指明引用方；不存在返回 `404`。

### `POST /api/variables/_script-tests`

请求体 `{ "definition": VariableDefinition }`，只接受 `kind = "script"`。先校验定义，再使用 QuickJS 运行全部脚本测试。返回 `TestResult[]`：

```json
[{ "index": 0, "pass": true, "value": 3 }]
```

失败项可含 `reason`（`missingInput` / `runtimeError` / `typeMismatch` / `timeout` / `mismatch` / `noScriptRuntime`）与 `detail`。定义不合法返回 `422`；测试不通过仍返回 `200` 和逐条结果，由页面显示，不在此路由转为 `testsFailed`。

### `GET /api/variables/{code}/log`

查询 `page`、`pageSize`。返回 `Paged<LogEntry>`，按记录倒序：

```json
{ "at": "2026-01-01T00:00:00.000Z", "actor": "reference", "action": "create", "summary": "创建变量 order_count" }
```

`action ∈ create | update | remove | status | priority`。变量不存在返回 `404`。

## 3. 策略

### `GET /api/strategies`

查询参数：`page`、`pageSize`、`q`（名称或编码）、`event`、`status`。按 `(event, priority 升序, code 字典序)` 排序。响应 `Paged<StrategyRow>`：

```json
{
  "items": [{
    "code": "large_order", "name": "大额订单", "event": "order", "mode": "normal",
    "status": "draft", "priority": 1, "transitions": ["trial", "online"],
    "updatedBy": "reference", "updatedAt": "2026-01-01T00:00:00.000Z"
  }],
  "total": 1, "page": 1, "pageSize": 20
}
```

### `GET /api/strategies/_definitions`
查询参数：`event`（可选，省略时返回全部）。返回完整策略定义 `Strategy[]`；策略编辑器与事件模拟用它一次取得同事件策略，避免逐条请求。引擎不可用时返回 503 envelope。
### `POST /api/strategies`

请求体为完整 `Strategy`。**请求中的 `status` 被忽略，创建后一律保存为 `draft`**；`priority` 使用请求值。返回 `201` 和 `StrategyRecord`：

```json
{
  "strategy": {},
  "transitions": ["trial", "online"],
  "createdAt": "2026-01-01T00:00:00.000Z",
  "updatedAt": "2026-01-01T00:00:00.000Z",
  "updatedBy": "reference"
}
```

`transitions` 由宿主返回，SDK 只据此渲染状态按钮。

### `GET /api/strategies/{code}`

返回 `StrategyRecord`；不存在返回 `404`。

### `PUT /api/strategies/{code}`

请求体为完整 `Strategy`。`event`、`code`、`mode` 必须与已存值相同，否则返回 `422`。请求中的 `status`、`priority` 被忽略，只能通过专用接口修改。运行中的策略允许编辑，保存后按新配置运行。

### `PUT /api/strategies/{code}/status`

请求体 `{ "status": "online" }`。允许流转：

| 当前 | 可转到 |
| --- | --- |
| `draft` | `trial`, `online` |
| `trial` | `online`, `offline` |
| `online` | `offline` |
| `offline` | `trial`, `online` |

不允许的流转返回 `409`。目标为 `trial` / `online` 时，以新状态校验该事件全部策略，不通过返回 `422` 且不修改。成功返回 `StrategyRecord`。

### `PUT /api/strategies/{code}/priority`

请求体 `{ "priority": 10 }`，整数 1–9999（数学上为整数的数值亦可）。按新优先级校验该事件全部策略；不通过返回 `422` 且不修改。成功返回 `StrategyRecord`。

### `DELETE /api/strategies/{code}`

成功返回 `204`。`trial`、`online` 返回 `409`，须先下线；不存在返回 `404`。

### `GET /api/strategies/{code}/log`

查询 `page`、`pageSize`，返回形状同变量日志。状态与优先级变更分别记录 `status`、`priority`。不存在返回 `404`。

## 4. 保存门禁与影响面

1. 创建/更新变量调用 `validate_variable`；表达式、脚本还调用 `run_variable_tests`。任何测试失败返回 `422`：

   ```json
   { "error": "变量校验或测试未通过", "issues": [{ "code": "testsFailed", "path": ["spec", "tests"], "params": {} }] }
   ```

2. 创建/更新策略，以“候选策略 + 同事件全部已保存策略”调用 `validate_decision_set`。
3. 更新变量成功后并不立即提交：按已保存定义计算传递依赖闭包，用更新后的定义对全部受影响变量调用 `validate_variable`，对引用它们的策略所在事件调用 `validate_decision_set`；任一问题都使整个写入回滚并返回 `422`。
4. 修改状态/优先级时同样先校验后写入；优先级范围取自引擎 `PROTOCOL_CONSTANTS.limits.strategyPriority`。

**问题路径**：写接口返回的问题，路径一律相对于**本次写入的请求体**（例如策略的 `["outputs", "decision"]`、字段的 `["dataType"]`；字段或事件条目本身的问题落在 `["code"]`）。写入波及的**其他**定义的问题加前缀 `["affected", "<其编码>", ...]`，其后的路径相对该定义。客户端据此把前者标在表单字段上、把后者列入问题列表，不需要知道宿主内部如何组织校验集合。
5. 编码重复返回 `409`；校验期间数据被并发修改返回 `409`（问题码 `staleData`，刷新后重试）；结构、锁定、引擎校验、测试失败返回 `422`；资源不存在返回 `404`。

## 5. 模拟试跑

### `POST /api/simulation`

```json
{
  "eventCode": "order",
  "eventRecord": { "user": "u-1", "amount": 100, "channel": "app", "region": "CN", "createdAt": "2026-01-01T00:00:00Z" },
  "snapshotVariables": {},
  "decidedAt": "2026-01-01T00:00:00Z",
  "includeDraft": true,
  "pluginMode": "asConfigured"
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `eventCode` | 是 | 宿主目录中的事件 |
| `eventRecord` | 是 | 扁平 JSON 对象 |
| `snapshotVariables` | 否 | 手填累计/趋势/静态变量取值；缺省项仍由宿主填固定样例 |
| `decidedAt` | 否 | 缺省为服务器当前 UTC 时间，响应与事件记录统一为 UTC RFC 3339 |
| `includeDraft` | 否 | 默认 `false`；`true` 时把 draft 状态改为 trial 再编译，快照保留改后状态 |
| `pluginMode` | 否 | `asConfigured`（默认）/ `allLazy` / `allEager` |

返回并持久化 `TraceDetail`：

```json
{
  "eventCode": "order",
  "eventId": "sim-<uuid>",
  "eventRecord": {},
  "result": {
    "protocolVersion": 1, "setVersion": "<sha256>", "eventCode": "order", "eventId": "sim-<uuid>",
    "decidedAt": "2026-01-01T00:00:00.000Z",
    "hit": true, "decision": "PASS", "labels": [], "incomplete": false,
    "strategies": [], "variables": [], "frequencyMarks": []
  },
  "strategies": [],
  "variables": []
}
```

`strategies` 与 `variables` 是决策时的定义快照。`result` 完整形状以引擎指南 7.5 为准。

参考宿主没有真实计算方或取值方。未手填时，按 `plan.variables` 提供：

- 累计：`{ status: "ok", value: 0, watermark: decidedAt, includesCurrent: false, definitionHash }`；`distinct` 另带 `currentSeen: false`；`top_n` 的 `value` 为 `[]`（元素形如 `{ value, count }`），另带 `currentCount: 0`；`last`、`max`、`min`、`avg` 使用 `{ status: "none", watermark, definitionHash }`（还没有数据，只能带这三个键）。`avg` 有数据时不传 `value`，而是传 `sum` 与 `count`（`count ≥ 1`），以便引擎把当前事件并入平均值。
- 趋势序列算法：长度 n 的全 0 `series`；环比/同比：`current: 0, previous: 0`；其余公共键同累计。
- 静态：按解析后的输出类型给示例值（`string ""`、`number 0`、`boolean false`、`array []`、`enum` 第一个选项、`date "1970-01-01"`、`datetime "1970-01-01T00:00:00Z"`），`{ status: "ok", value }`。
- `definitionHash` 使用 `plan.variables` 中的值。
- 这些形状是引擎尚未公开的规则，参考宿主只在 `server/engine_rules.py` 保存一份（见 [引擎接口请求](ENGINE-REQUESTS.md)）。

**频控**：宿主按 `plan.frequency` 查询每条频控策略的键值在其窗口内是否已执行过，作为 `frequencyExecuted` 传给引擎；被跳过的策略结论为 `skipped`、原因 `frequency`。实时接入（`/api/demo/ingest`）把结果中的 `frequencyMarks` 写入 `frequency_marks` 表，到窗口结束前同一键值不再执行；模拟试跑读取频控状态但不写入，不消耗真实流量的频控额度。

插件不执行真实调用，按 `server/fixtures/plugins.json` 返回固定答复；没有 fixture 的插件返回失败，策略按引擎语义记为报错。引擎每次暂停后宿主恰好回复每个 `requestId` 一次，直到 `done`。

## 6. 事件回溯

### `GET /api/trace/events`

时间范围必填，最长 3 天，按决策时间倒序。

| 参数 | 说明 |
| --- | --- |
| `page` / `pageSize` | 分页 |
| `from` / `to` | 带时区 RFC 3339，`from < to`；SDK 发送的 `to` 包含其整秒（`.999`），因此跨度须短于 3 天 |
| `eventCode` / `eventId` / `decision` | 精确匹配 |
| `hit` / `incomplete` | boolean |

响应 `Paged<EventRow>`：

```json
{
  "items": [{
    "eventId": "sim-...", "eventCode": "order", "decidedAt": "2026-01-01T00:00:00.000Z",
    "hit": true, "decision": "PASS", "incomplete": false, "hitCount": 1
  }],
  "total": 1, "page": 1, "pageSize": 20
}
```

`hitCount` 为结论 `hit` 的 online 策略数（不含 trialHit）。

### `GET /api/trace/events/{eventId}`

返回保存的完整 `TraceDetail`；不存在返回 `404`。查看器只展示，不触发新的决策。

## 7. 错误 envelope

除 499（客户端已断开，无响应体）外，所有非 2xx 响应均为：

```json
{ "error": "人类可读错误", "issues": [{ "code": "type", "path": ["spec"], "params": { "expected": "object" } }] }
```

`issues` 在 422 响应中始终存在，其他状态可按契约省略。`Issue.path` 为字符串/整数数组，`params` 永远为对象。422 用于请求形状、校验、锁定、测试和影响面问题；404 用于不存在；409 用于重复编码、引用冲突、非法删除/状态操作，以及校验期间数据被并发修改（`staleData`）；408 表示操作被取消或超时；500 为不含内部堆栈的通用错误。客户端主动断开时服务端返回 499。参考宿主未实现鉴权，`actor` 固定为 `reference`。

## 8. 数据与运行

- 数据库默认 `server/data.sqlite3`，可通过环境变量 `AXCDECISION_DB` 指定路径。
- 首次启动写入宿主目录；后续使用数据库中的目录。修改种子文件不会覆盖已有数据库。
- Demo 启动命令：`npm run demo`。先构建 `dist-app`，再由 `uvicorn server.app:app --host 127.0.0.1 --port 8766` 同时提供页面和 `/api`；无需单独启动前端服务器。
- 依赖及版本：`server/requirements.txt`。Python 引擎包需从 `AxcDecisionEngine` 构建或安装同版本 wheel。
- 长任务在客户端断开后取消，停止完成预算为 2 秒；取消后不会写入事件。请求体上限 1 MiB，事件记录 64 KiB，手填快照 256 KiB。
- 脚本测试与模拟的异常输入返回 422；未预期内部异常返回不含堆栈的通用 500。
- 不实现：鉴权、真实累计/趋势计算方、真实取值方、AI 模型调用、真实插件调用。

## 9. SDK 嵌入与运行

SDK 只提供浏览器侧能力。下表是 SDK 与宿主的职责划分，SDK 不替宿主做表中右列的任何决定：

| SDK 负责 | 宿主负责 |
| --- | --- |
| `DecisionProvider`：校验引擎与宿主目录、加载变量定义、提供上下文 | 初始化引擎 WASM 与（使用插件时）Eval WASM |
| 变量、策略、模拟、回溯页面与编辑器 | 实现 HTTP API（可直接用 `createHttpClient` 对接第 1–8 章路由）、鉴权、持久化、决策执行 |
| `createHttpClient`、协议类型、`adaptDecisionEngine` | 路由：通过 `NavProvider` 把变量、策略的打开与返回映射到自己的路由；不提供时页面在原地打开记录，并隐藏跨页链接 |
| 页面布局样式（`styles.css`） | Semi CSS、语言包（`LocaleProvider`）、主题（`body[theme-mode]`）、React Query 缓存（可选共享） |

### 最小接入

```tsx
import { LocaleProvider } from '@douyinfe/semi-ui';
import zhCN from '@douyinfe/semi-ui/lib/es/locale/source/zh_CN';
import initEngine, * as engineModule from '@axclogo/decision-engine/web';
import { createHttpClient } from '@axclogo/decision-workbench/client';
import { adaptDecisionEngine } from '@axclogo/decision-workbench/core';
import { DecisionProvider } from '@axclogo/decision-workbench/provider';
import { VariablesPage } from '@axclogo/decision-workbench/variables';
import '@douyinfe/semi-ui/dist/css/semi.min.css';
import '@axclogo/decision-workbench/styles.css';

// 在渲染之外创建一次：每次渲染新建 client 会导致 Provider 重复校验目录。
await initEngine();
const engine = adaptDecisionEngine(engineModule);
const client = createHttpClient({ base: '/api/decision/studio', credentials: 'include' });

export const DecisionVariables = () => (
  <LocaleProvider locale={zhCN}>
    <DecisionProvider client={client} engine={engine}>
      <VariablesPage />
    </DecisionProvider>
  </LocaleProvider>
);
```

- `adaptDecisionEngine(module)` 接收已初始化的引擎模块（web、node 或 bundler 入口均可），检查必需函数、`PROTOCOL_CONSTANTS` 与协议版本，返回类型化引擎；缺失时抛出指明缺失项的错误。它不负责初始化 WASM。
- 根入口不导出页面。子路径入口：`/provider`、`/variables`、`/strategies`、`/simulation`、`/trace`、`/client`、`/core`、`/nav`、`/styles.css`，按需引入即可，各页面入口互不依赖。
- `VariablesPage`、`StrategiesPage`、`TraceEventsPage` 默认 `presentation="overlay"`：列表常驻，新建/编辑用 UIKit `Dialog`，查看与回溯用 UIKit `Drawer`。需要整页编辑时传 `presentation="inline"`。
- peer 依赖：`react`、`react-dom`、`@douyinfe/semi-ui`、`@douyinfe/semi-icons`、`@tanstack/react-query`、`@axclogo/uikit`，以及 UIKit 编辑器共用的 `@codemirror/*`（必须与 UIKit 使用同一份实例，SDK 不打包它们；`state`、`view`、`language` 的 peer 版本与 UIKit 锁定的版本一致）。`@axclogo/eval` 为可选 peer，仅在使用插件策略时需要。

### 页面属性与路由
| 页面 | 属性 | 说明 |
| --- | --- | --- |
| `VariablesPage` | `code` | 打开该变量的编辑器；宿主每次改变它时页面跟随。新建只由页面内的“新建”按钮发起，任何合法编码都可编辑 |
| `StrategiesPage` | `code`、`event` | `code` 同上；`event` 为列表的事件筛选，宿主改变它时页面跟随，用户随后仍可改选 |
| `SimulationPage` | `eventCode` | 预选事件；宿主改变它时页面跟随，用户随后仍可改选 |
| `TraceEventsPage` | `eventId` | 打开该事件的回溯；宿主改变它时页面跟随 |

`NavProvider` 的值为 `DecisionNav = { variable(code?), strategy(code?) }`：页面打开记录时调用 `variable(code)` / `strategy(code)`，关闭时不带参数调用，宿主据此同步 URL。页面先在原地打开记录再通知宿主，宿主路由不回传 `code` 也能正常使用。回溯中的策略名称通过 `strategy(code)` 跳转。

### 自定义 client
后端路由与第 1–8 章一致时直接用 `createHttpClient`。常见差异只需改选项：

| 差异 | 选项 |
| --- | --- |
| 路由前缀不同 | `base: '/gateway/decision'` |
| 鉴权、租户请求头 | `headers: () => ({ Authorization: token() })`，每次请求读取 |
| Cookie 会话 | `credentials: 'include'` |
| 网关统一包一层，例如 `{ code, msg, data }` | `decode`：返回载荷或抛出 `HttpError(status, message, issues)` |

```ts
import { createHttpClient, HttpError } from '@axclogo/decision-workbench/client';
const client = createHttpClient({
  base: '/gateway/decision',
  decode: async response => {
    const body = await response.json();
    if (body.code !== 0) throw new HttpError(body.code, body.msg, body.data?.issues);
    return body.data;
  },
});
```

不走 HTTP 时自行实现 client。Provider 只调用 `catalog.get` 与 `variables.definitions`，其余方法按所嵌页面实现即可，清单见 `clientRequirements`（`/core` 导出）：

| 页面 | 需要的方法 |
| --- | --- |
| `VariablesPage` | `variables.list/get/create/update/remove/runScriptTests/log` |
| `StrategiesPage` | `strategies.list/get/definitions/create/update/setStatus/setPriority/remove/log` |
| `SimulationPage` | `simulation.run`、`strategies.definitions` |
| `TraceEventsPage` | `trace.events/detail` |

缺少方法时页面直接抛错并列出全部缺失项，例如 `VariablesPage 需要宿主 client 实现：variables.list、…`，不会静默显示空列表。

### `DecisionProvider` 可选项

| 属性 | 作用 |
| --- | --- |
| `queryClient` | 共享宿主的 React Query 缓存；不传时 SDK 自建 |
| `messages` | 按问题码覆盖提示文案 |
| `assistTransport` | 变量编辑器的 AI 辅助；不传时不显示 |
| `pluginServices` | AI、模型、脚本插件调用的宿主服务；未提供的插件不可用 |
| `pluginEvaluator` | 插件策略的求值器：宿主初始化 `@axclogo/eval/web` 后传入 `createPluginEvaluator(evalModule)`（来自 `@axclogo/uikit/decision-plugins`）。不传时策略只能使用条件，插件选项禁用并提示 |

宿主在 SDK 之外修改了字段、事件等目录数据后，调用 `useRefreshCatalog()` 返回的函数，Provider 会重新拉取并校验目录、刷新全部 SDK 查询，无需重新挂载。

### 运行时约定

- 回溯中每个策略的 `trace` 是引擎产出的 AxcEval `ConditionReport`：普通策略为 `{ type: 'condition', report }`，分支策略为 `{ type: 'branches', reports }`（按顺序，仅含已求值的分支），插件策略为 `{ type: 'plugin', pre, post }`。回溯页原样交给 UIKit `StrategyExecutionReport` 展示，不在前端重新求值。
- 策略编辑器与事件模拟通过 `GET /strategies/_definitions?event=` 一次取得同事件的完整策略，用于执行顺序与整体校验。
- `adaptDecisionEngine` 检查引擎导出与协议版本；Provider 启动时比较宿主目录的协议版本并执行 `validateHost`；失败时显示内联错误和重试入口。SDK 的页面只通过引擎会话访问引擎：会话把引擎的异常（例如未写完的草稿）转为 `engineFailure` 问题，页面不会因此崩溃。

## 10. 字段、事件、实时接入与命中日志

本章描述完整链路 Demo 的字段管理、事件管理、轻量实时接入与策略命中日志。完整操作见 [`DEMO.zh-CN.md`](./DEMO.zh-CN.md)。

以下路由同样挂在 `/api` 下，沿用 camelCase、RFC 3339 时间和第 7 章错误 envelope。字段/事件目录返回全量列表并由 Demo 客户端分页；命中日志使用服务端分页。目录保存后重新参与 `validateHost`，不能只在页面上增删。

### 10.1 字段管理

字段定义与宿主目录 `host.fields` 的数据形状一致；`code` 是目录键，`options` 仅用于 `enum`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/host/fields` | 查询全部字段 |
| `POST` | `/api/host/fields` | 创建字段，返回 `201` 和字段定义 |
| `GET` | `/api/host/fields/{code}` | 返回单条字段定义 |
| `PUT` | `/api/host/fields/{code}` | 更新字段名称、类型或选项，返回字段定义 |
| `DELETE` | `/api/host/fields/{code}` | 删除未被引用的字段，返回 `204` |

`GET /api/host/fields` 返回 `{ items, total }`，Demo 数据量小，使用客户端分页：

```json
{
  "items": [
    { "code": "coupon_amount", "label": "优惠金额", "dataType": "number" },
    { "code": "coupon_type", "label": "优惠类型", "dataType": "enum", "options": ["full_reduction", "discount"] }
  ],
  "total": 2
}
```

列表项只包含 `code`、`label`、`dataType` 和可选的 `options`，不含记录元数据或引用统计。

创建/更新请求体为字段定义：

```json
{ "code": "coupon_amount", "label": "优惠金额", "dataType": "number" }
```

`POST` 与 `PUT` 成功时直接返回保存后的字段定义，不包装 `definition` 或记录元数据：

```json
{ "code": "coupon_amount", "label": "优惠金额", "dataType": "number" }
```

约束：`code` 创建后不可变，重复返回 `409`；目录不接受的类型或枚举选项返回 `422`。更新字段前必须校验全部引用方；类型或枚举选项变更会破坏已有定义时返回 `422`，不保存。被引用字段删除返回 `409`，不存在返回 `404`。

### 10.2 事件管理

事件定义与宿主目录 `host.events` 的数据形状一致，`fields` 是字段编码数组，顺序即接入表单与事件记录的展示顺序。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/host/events` | 查询全部事件 |
| `POST` | `/api/host/events` | 创建事件，返回 `201` 和事件定义 |
| `GET` | `/api/host/events/{code}` | 返回单条事件定义 |
| `PUT` | `/api/host/events/{code}` | 更新事件名称与字段列表，返回事件定义 |
| `DELETE` | `/api/host/events/{code}` | 删除未被引用的事件，返回 `204` |

`GET /api/host/events` 返回 `{ items, total }`，Demo 使用客户端分页：

```json
{
  "items": [{
    "code": "order", "label": "下单",
    "fields": ["user", "amount", "coupon_amount", "channel", "region", "createdAt"]
  }],
  "total": 1
}
```

列表项只包含 `code`、`label` 和 `fields`，不含记录元数据或引用统计。创建/更新请求体为事件定义：

```json
{
  "code": "order",
  "label": "下单",
  "fields": ["user", "amount", "coupon_amount", "channel", "region", "createdAt"]
}
```

`POST` 与 `PUT` 成功时直接返回保存后的事件定义，不包装 `definition` 或记录元数据。`code` 创建后不可变；字段必须存在且不可重复。删除字段或改变类型前必须检查引用；事件仍被变量或策略引用时删除返回 `409`。保存后重新校验宿主目录及受影响定义，失败返回 `422` 并保持原数据。

### 10.3 轻量实时接入

```http
POST /api/demo/ingest
Content-Type: application/json
```

请求体：

```json
{
  "eventCode": "order",
  "eventRecord": {
    "user": "u-1", "amount": 1200, "channel": "app", "region": "CN",
    "createdAt": "2026-12-23T10:00:00Z"
  },
  "decidedAt": "2026-12-23T10:00:01Z",
  "includeDraft": false
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `eventCode` | 是 | 已保存的事件编码 |
| `eventRecord` | 是 | 扁平 JSON 对象（不超过 64 KiB）；参考宿主不按目录校验字段类型 |
| `decidedAt` | 否 | 缺省为服务器当前 UTC 时间；响应与 trace 统一使用 UTC RFC 3339 |
| `includeDraft` | 否 | 默认 `false`；`true` 时把 draft 状态改为 trial 再编译，快照保留改后状态 |

接入服务端校验请求形状，调用轻量模拟计算模块准备变量快照，再执行决策。`includeDraft = false` 时执行 `trial` 与 `online` 策略；`includeDraft = true` 时另把 draft 策略按模拟试跑语义作为 trial 编译并执行。`trial` 命中记为 `trialHit`。成功返回 `200` 和完整 `TraceDetail`，形状与 `POST /api/simulation` 一致，并持久化事件、逐策略结果与命中日志。宿主生成 `sim-<uuid>` 形式的 `eventId`，同一事件结果可通过 `/api/trace/events/{eventId}` 回溯。

```json
{
  "eventCode": "order",
  "eventId": "sim-<uuid>",
  "eventRecord": { "user": "u-1", "amount": 1200 },
  "result": {
    "protocolVersion": 1, "setVersion": "<sha256>", "eventCode": "order", "eventId": "sim-<uuid>",
    "decidedAt": "2026-12-23T10:00:01.000Z",
    "hit": true, "decision": "PENDING", "labels": ["high_value"], "incomplete": false,
    "strategies": [], "variables": [], "frequencyMarks": []
  },
  "strategies": [],
  "variables": []
}
```

（`result.strategies`、`result.variables` 等为缩写，实际返回完整执行结果。）

模拟计算只提供可重复、进程内或 SQLite 保存的轻量变量快照，不依赖 Flink/Redis。它不表示真实窗口状态，也不保证分布式语义。请求不合法或事件不存在返回 `422`；计算期间目录或变量定义被修改返回 `409`（`staleData`，重试即可）。事件、实时变量状态与 trace 在同一事务中提交，避免出现“已决策但无记录”；命中日志从事后 trace 投影查询。

### 10.4 策略命中日志

```http
GET /api/strategies/{code}/hits
```

查询参数：

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `page` / `pageSize` | integer | 分页 |

不支持时间、事件或来源筛选。响应 `Paged<StrategyHit>`，按 `decidedAt` 倒序：

```json
{
  "items": [{
    "eventId": "sim-<uuid>", "eventCode": "order",
    "decidedAt": "2026-12-23T10:00:01.000Z",
    "decision": "PENDING", "conclusion": "hit", "branch": null,
    "outputs": { "labels": ["high_value"], "decision": "PENDING", "interrupt": true }
  }],
  "total": 1, "page": 1, "pageSize": 20
}
```

行结构固定为 `StrategyHit = { eventId, eventCode, decidedAt, decision, conclusion, branch, outputs }`，不含策略编码、来源或不完整标记。`branch` 为分支策略命中的零基分支序号；普通策略为 `null`，Else 分支为 `"else"`。`decision` 是该事件的最终决策等级；该策略自身的输出在 `outputs`（其中 `outputs.decision` 为这条策略给出的等级）。仅返回 `hit` / `trialHit`，未命中、报错、跳过和频控跳过不进入该列表，但仍保存在完整 trace 中。条件树需进入 `/api/trace/events/{eventId}` 查看。策略不存在返回 `404`。

