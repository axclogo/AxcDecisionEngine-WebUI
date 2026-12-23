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
3. 更新变量成功后并不立即提交：计算传递依赖闭包，对全部受影响变量调用 `validate_variable`，对引用它的策略所在事件调用 `validate_decision_set`。问题加上 `["affected", "<被影响编码>", ...]` 前缀后返回 `422`，整个事务回滚。
4. 修改状态/优先级时同样先校验后写入。
5. 编码重复返回 `409`；结构、锁定、引擎校验、测试失败返回 `422`；资源不存在返回 `404`。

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

- 累计：`{ status: "ok", value: 0, watermark: decidedAt, includesCurrent: false, definitionHash }`；`last` 使用 `{ status: "none", watermark, definitionHash }`；`top_n` 的 `value` 为 `[]`。
- 趋势序列算法：长度 n 的全 0 `series`；环比/同比：`current: 0, previous: 0`；其余公共键同累计。
- 静态：按解析后的输出类型给零值（`string ""`、`number 0`、`boolean false`、`array []`，其他类型为空字符串），`{ status: "ok", value }`。
- `definitionHash` 使用 `plan.variables` 中的值。

插件不执行真实调用，按 `server/fixtures/plugins.json` 返回固定答复；没有 fixture 的插件返回失败，策略按引擎语义记为报错。引擎每次暂停后宿主恰好回复每个 `requestId` 一次，直到 `done`。

## 6. 事件回溯

### `GET /api/trace/events`

时间范围必填，最长 3 天，按决策时间倒序。

| 参数 | 说明 |
| --- | --- |
| `page` / `pageSize` | 分页 |
| `from` / `to` | 带时区 RFC 3339，`from < to` |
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

所有非 2xx 响应均为：

```json
{ "error": "人类可读错误", "issues": [{ "code": "type", "path": ["spec"], "params": { "expected": "object" } }] }
```

`issues` 在 422 响应中始终存在，其他状态可按契约省略。`Issue.path` 为字符串/整数数组，`params` 永远为对象。422 用于请求形状、校验、锁定、测试和影响面问题；404 用于不存在；409 用于重复编码、引用冲突、非法删除/状态操作；408 表示操作被取消或超时；500 为不含内部堆栈的通用错误。客户端主动断开时服务端返回 499。参考宿主未实现鉴权，`actor` 固定为 `reference`。

## 8. 数据与运行

- 数据库默认 `server/data.sqlite3`，可通过环境变量 `AXCDECISION_DB` 指定路径。
- 首次启动写入宿主目录；后续使用数据库中的目录。修改种子文件不会覆盖已有数据库。
- Demo 启动命令：`npm run demo`。先构建 `dist-app`，再由 `uvicorn server.app:app --host 127.0.0.1 --port 8766` 同时提供页面和 `/api`；无需单独启动前端服务器。
- 依赖及版本：`server/requirements.txt`。Python 引擎包需从 `AxcDecisionEngine` 构建或安装同版本 wheel。
- 长任务在客户端断开后取消，停止完成预算为 2 秒；取消后不会写入事件。请求体上限 1 MiB，事件记录 64 KiB，手填快照 256 KiB。
- 脚本测试与模拟的异常输入返回 422；未预期内部异常返回不含堆栈的通用 500。
- 不实现：鉴权、真实累计/趋势计算方、真实取值方、AI 模型调用、真实插件调用。

## 9. SDK 嵌入与运行

SDK 只提供浏览器侧能力：宿主负责初始化引擎、实现 HTTP Client、提供持久化与决策执行。npm tarball 不包含 `server/`；参考宿主可单独获取源码。

```tsx
import { createRoot } from 'react-dom/client';
import { QueryClient } from '@tanstack/react-query';
import { createHttpClient } from '@axclogo/decision-workbench/client';
import { DecisionProvider } from '@axclogo/decision-workbench/provider';
import { VariablesPage } from '@axclogo/decision-workbench/variables';
import '@axclogo/decision-workbench/styles.css';

// 宿主先初始化同版本 WASM，并显式适配 PROTOCOL_VERSION / PROTOCOL_CONSTANTS。
const client = createHttpClient({ base: '/api/decision/studio' });
const queryClient = new QueryClient();

createRoot(document.getElementById('root')!).render(
  <DecisionProvider client={client} engine={engine} queryClient={queryClient}>
    <VariablesPage code="new" />
  </DecisionProvider>,
);
```

根入口不导出页面。子路径入口包括 `/provider`、`/variables`、`/strategies`、`/simulation`、`/trace`、`/client`、`/core`、`/nav` 和 `/styles.css`。宿主通过 `NavContext` 将列表与编辑器跳转映射到自己的路由，并复用已初始化的 WASM 实例和 React Query `QueryClient`。

`VariablesPage`、`StrategiesPage` 和 `TraceEventsPage` 支持可选 `presentation="overlay"`：新建/编辑使用 UIKit `Dialog`，查看与回溯使用 UIKit `Drawer`。默认 `inline` 保持既有嵌入行为；Demo 使用 `overlay`。

当前 `AxcDecisionEngine` 导出 `protocolVersion()` / `protocolConstants()` 函数，而 SDK 接收属性形式的 `PROTOCOL_VERSION` / `PROTOCOL_CONSTANTS`。宿主必须显式适配：

```ts
await initEngine();
const engine = {
  ...rawEngine,
  PROTOCOL_VERSION: rawEngine.protocolVersion(),
  PROTOCOL_CONSTANTS: rawEngine.protocolConstants(),
} as unknown as DecisionEngine;
```

Provider 启动时检查全部必需导出、比较协议版本并执行 `validateHost`；失败时显示内联错误和重试入口。`tests/mock-engine.ts` 是明确标注的 DEMO 引擎，仅供内存浏览器验收，不进入 SDK 发布包，不能替代真实引擎。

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
| `eventRecord` | 是 | 扁平 JSON 对象，按事件目录校验字段与类型 |
| `decidedAt` | 否 | 缺省为服务器当前 UTC 时间；响应与 trace 统一使用 UTC RFC 3339 |
| `includeDraft` | 否 | 默认 `false`；`true` 时把 draft 状态改为 trial 再编译，快照保留改后状态 |

接入服务端校验事件记录，调用轻量模拟计算模块准备变量快照，再执行决策。`includeDraft = false` 时仅执行 `online` 策略；`includeDraft = true` 时同时包含 draft 与 trial 策略，并将 draft 按模拟试跑语义作为 trial 编译。成功返回 `200` 和完整 `TraceDetail`，形状与 `POST /api/simulation` 一致，并持久化事件、逐策略结果与命中日志。宿主生成 `sim-<uuid>` 形式的 `eventId`，同一事件结果可通过 `/api/trace/events/{eventId}` 回溯。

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

模拟计算只提供可重复、进程内或 SQLite 保存的轻量变量快照，不依赖 Flink/Redis。它不表示真实窗口状态，也不保证分布式语义。请求不合法或事件不存在返回 `422`。事件、实时变量状态与 trace 在同一事务中提交，避免出现“已决策但无记录”；命中日志从事后 trace 投影查询。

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

行结构固定为 `StrategyHit = { eventId, eventCode, decidedAt, decision, conclusion, branch, outputs }`，不含策略编码、来源或不完整标记。`branch` 为分支策略命中的零基分支序号；普通策略为 `null`，Else 分支为 `"else"`。`outputs` 为该策略命中输出的完整对象。仅返回 `hit` / `trialHit`，未命中、报错、跳过和频控跳过不进入该列表，但仍保存在完整 trace 中。最终事件等级与条件树需进入 `/api/trace/events/{eventId}` 查看。策略不存在返回 `404`。

