# 完整链路 Demo 使用指南（中文）

本文带你用一条订单路径走完：**字段管理 → 事件管理 → 变量管理 → 策略管理 → 实时接入 → 策略命中日志 → 事件回溯**。

## 1. Demo 是什么，不是什么

完整链路 Demo 是 `@axclogo/decision-workbench` 的独立运行形态：前端工作台 + FastAPI 参考宿主 + SQLite。它适合验证协议、配置交互、真实引擎决策和结果追溯，不是生产风控系统。

| 边界 | Demo 行为 |
| --- | --- |
| SDK | 提供 React 页面、Provider、HTTP Client、协议类型和导航上下文；不直接访问数据库，不实现实时任务 |
| 参考宿主 | 提供 REST API、保存门禁、SQLite 持久化、脚本运行时和决策执行 |
| 引擎 | 浏览器 WASM 负责校验、依赖分析与条件目录；宿主 Python 引擎负责决策 |
| 实时计算 | 用轻量模拟模块为一次接入请求准备变量快照，然后调用真实引擎 |
| 外部依赖 | 不接 Flink、Redis、消息队列或真实插件服务；插件返回固定 fixture |

### 交互规范

- 字段、事件、变量、策略的新建和编辑统一使用 UIKit `Dialog`。
- 字段、事件、变量、策略的 Record 查看，以及事件回溯和命中详情统一使用 UIKit `Drawer`。
- 列表保留删除、状态流转等行内操作；弹窗和抽屉支持 Escape、焦点恢复与遮罩关闭。
- 这也是 SDK 页面的默认展示方式（`presentation="overlay"`）；嵌入宿主需要整页编辑时传 `presentation="inline"`。

### 页面与接口的对应关系

| Demo 页面 | 复用 SDK | 宿主接口 |
| --- | --- | --- |
| 字段管理 | 不直接复用，目录通过 Provider 注入 | `/api/host/fields` |
| 事件管理 | 不直接复用，目录通过 Provider 注入 | `/api/host/events` |
| 变量管理 | `/variables`、`VariableClient` | `/api/variables` |
| 策略管理 | `/strategies`、`StrategyClient` | `/api/strategies` |
| 实时接入 | Demo 页复用 `EventField` 渲染，不属于 SDK 公共页 | `/api/demo/ingest` |
| 策略命中日志 | Demo 页使用宿主自己的 client 与 SDK 协议类型 | `/api/strategies/{code}/hits` |
| 事件回溯 | `/trace`、`TraceClient` | `/api/trace/events` |

SDK 消费者可以只嵌入变量或策略页面；字段、事件和实时接入属于宿主能力，不应为了 Demo 菜单扩张 SDK 的公共协议。

### 一条请求怎么走

```mermaid
sequenceDiagram
    participant U as 浏览器工作台
    participant A as FastAPI 参考宿主
    participant D as 轻量计算模拟
    participant E as Python 决策引擎
    participant S as SQLite
    U->>A: 维护字段/事件/变量/策略
    A->>E: 校验目录、依赖与决策集
    A->>S: 保存定义与状态
    U->>A: POST /api/demo/ingest
    A->>D: 更新累计/趋势/静态变量快照
    A->>E: 编译、规划并执行策略
    E-->>A: 逐策略结论与完整 trace
    A->>S: 同一事务写入事件与实时状态
    A-->>U: TraceDetail
    U->>A: 查询策略命中日志 / 事件回溯
```

### 完整链路能力

- **配置与执行**：字段管理、事件管理、变量管理、策略管理、模拟试跑和事件回溯。
- **实时与追溯**：`POST /api/demo/ingest` 接入事件并执行真实引擎决策，`GET /api/strategies/{code}/hits` 查询策略命中日志。
- **本地运行**：SQLite 持久化和 `npm run demo` 单端口启动。

接口定义见 [API 文档第 10 章](API.zh-CN.md#10-字段事件实时接入与命中日志)。

## 2. 启动与数据

### 环境

- Node.js >= 22.18.0
- Python 3.9+
- 同版本 `AxcDecisionEngine` wheel 与前端包
- 同级目录 `AxcUIKit-TypeScript`（需为 `0.16.0` 对应版本）、`AxcDecisionEngine/dist/package`

```sh
npm install --install-links

uv venv .venv --python 3.13
uv pip install --python .venv/bin/python ../AxcDecisionEngine/dist/wheels/axc_decision_engine-1.0.0-*.whl
uv pip install --python .venv/bin/python -r server/requirements.txt

npm run demo
```

打开 **http://127.0.0.1:8766**。同一个端口提供页面与 `/api`，无需另开前端服务器。

### SQLite 与示例数据

- 默认数据库：`server/data.sqlite3`；可用 `AXCDECISION_DB` 指定其他路径。
- 首次启动写入宿主目录和 `server/fixtures/demo.json` 中的示例变量、策略。
- 已有数据库不会被种子文件覆盖。重复执行启动命令不会重置数据。
- 需要从干净数据开始时，先停止服务，备份并按需移走数据库文件及其 `-wal`、`-shm` 文件，再启动。不要删除仍需保留的业务演示记录。

示例策略 `high_value_order` 在金额 `>= 1000` 时命中，输出 `PENDING` 与 `high_value` 标签；`order_received` 对其他非负金额订单输出 `PASS`。使用新数据库首次初始化时，种子策略保存为 `online`，可直接参与默认实时接入；已有数据库不会被种子文件覆盖，状态以数据库中保存的值为准。

## 3. 完整操作流程

下面以“优惠金额参与大额订单判断”为例，按工作台导航依次完成配置、接入与追溯。

### 3.1 字段管理：先定义数据

**目标**：新增数值字段 `coupon_amount`（优惠金额）。

1. 打开字段管理，查看已有字段：`user`、`amount`、`channel`、`region`、`createdAt` 等。
2. 新建字段：
   - 编码：`coupon_amount`
   - 名称：`优惠金额`
   - 类型：`number`
3. 保存，确认列表出现该字段。
4. 刷新页面，确认字段仍存在。这验证的是 SQLite 持久化，不是浏览器内存。

**验收点**：字段类型和名称保存成功；重复编码会被拒绝；已被事件、变量或策略引用的字段不能随意改类型或删除。

对应接口：`POST /api/host/fields`、`GET /api/host/fields`，完整定义见 [字段管理](API.zh-CN.md#101-字段管理)。

### 3.2 事件管理：声明业务输入

**目标**：让 `order` 事件包含 `coupon_amount`。

1. 打开事件管理，编辑 `order`。
2. 在字段列表中保留 `user`、`amount`、`channel`、`region`、`createdAt`，加入 `coupon_amount`。
3. 保存并刷新，确认事件字段列表已更新。

**验收点**：事件只能选择已存在的字段；字段顺序决定接入表单与事件记录的展示顺序；仍被变量或策略引用的事件不能直接删除。

对应接口：`POST /api/host/events`、`PUT /api/host/events/{code}`，完整定义见 [事件管理](API.zh-CN.md#102-事件管理)。

### 3.3 变量管理：把业务计算写成定义

**目标**：新增表达式变量 `payable_amount`，计算 `amount - coupon_amount`。

1. 打开变量管理，新建变量：
   - 编码：`payable_amount`
   - 名称：应付金额
   - 种类：表达式
   - 关联事件：`order`
   - 表达式：`amount - coupon_amount`
2. 使用表达式测试验证正常值，例如 `amount = 1200`、`coupon_amount = 200` 时结果为 `1000`。
3. 保存，查看依赖信息，确认依赖事件 `order` 与字段 `amount`、`coupon_amount`。

也可以查看种子的 `order_count_30d`（累计）、`order_amount_half`（趋势）和 `risk_score`（静态），了解不同变量种类的配置方式。**查看定义不等于 Demo 已具备真实历史计算能力**：累计、趋势与静态变量在模拟试跑中仍使用 fixture 快照。

**验收点**：表达式测试通过后才能保存；变量被策略引用后不能直接删除；变量更新会触发传递影响面校验。

对应接口：`POST /api/variables`（表达式测试在浏览器引擎中运行；只有脚本测试调用 `POST /api/variables/_script-tests`），协议见 [变量](API.zh-CN.md#2-变量)。

### 3.4 策略管理：配置、试跑并上线

**目标**：新增策略 `large_coupon_order`，当应付金额 `>= 1000` 时进入人工审核。

1. 新建策略：
   - 编码：`large_coupon_order`
   - 名称：大额优惠订单
   - 关联事件：`order`
   - 模式：普通
   - 条件：`payable_amount >= 1000`
   - 输出：决策 `PENDING`、标签 `large_coupon_order`
   - 命中后中断：开启
   - 优先级：设置为 `5`，确保先于会中断执行的 `high_value_order`（优先级 `10`）
2. 保存。新策略初始为 `draft`。
3. 在模拟试跑中选择 `order`，填写：

   ```json
   {
     "user": "u-demo",
     "amount": 1200,
     "coupon_amount": 200,
     "channel": "app",
     "region": "CN",
     "createdAt": "2026-12-23T10:00:00Z"
   }
   ```

   选择包含草稿策略；此时 `payable_amount` 由宿主按模拟链路计算。若当前宿主只对累计/趋势/静态提供 fixture，表达式仍由真实引擎计算。
4. 确认该策略命中，结果为 `PENDING`，并产生一条模拟事件记录。
5. 返回策略列表，将 `large_coupon_order` 从 `draft` 上线为 `online`。默认只有 `trial` 与 `online` 策略参与实时接入，`draft` 不参与。

**验收点**：保存时校验当前策略与同事件策略组成的决策集；状态流转由服务端 `transitions` 决定；上线后刷新列表，状态仍为 `online`。

对应接口：`POST /api/strategies`、`PUT /api/strategies/{code}/status`，协议见 [策略](API.zh-CN.md#3-策略)。

### 3.5 实时接入：提交一条事件

**目标**：用同一组订单数据走真实接入路径，而不是模拟试跑。

在工作台的实时接入页选择 `order`，填入与上面一致的字段并提交；也可以直接调用接口：

```sh
curl -X POST http://127.0.0.1:8766/api/demo/ingest \
  -H 'Content-Type: application/json' \
  -d '{
    "eventCode": "order",
    "eventRecord": {
      "user": "u-demo",
      "amount": 1200,
      "coupon_amount": 200,
      "channel": "app",
      "region": "CN",
      "createdAt": "2026-12-23T10:00:00Z"
    },
    "decidedAt": "2026-12-23T10:00:01Z",
    "includeDraft": false
  }'
```

接口返回完整 `TraceDetail`，其中 `eventId` 为 `sim-<uuid>`，`result.hit = true`、`result.decision = "PENDING"`。改变 `amount` 或 `coupon_amount` 再提交，可验证未命中路径。默认 `trial` 与 `online` 策略参与决策；将 `includeDraft` 改为 `true`，可让 draft 策略也参与本次接入决策。

**验收点**：

- 接入返回的是真实引擎执行结果，不是页面写死的答案。
- `includeDraft = false` 时执行 `trial` 与 `online` 策略；`includeDraft = true` 时另把 draft 策略作为 trial 执行。
- 事件与结果写入 SQLite；刷新页面后，事件回溯和命中日志仍可查询。
- 同一事件的结果可从接口响应取得，也可通过事件 ID 重新追溯。

接口与响应字段见 [轻量实时接入](API.zh-CN.md#103-轻量实时接入)。

### 3.6 策略命中日志：从策略维度核对

1. 打开 `large_coupon_order` 的命中日志，使用 `page`、`pageSize` 翻页查找。
2. 找到刚才的实时事件，核对：
   - 事件 ID：`sim-<uuid>`
   - 事件编码：`order`
   - 结论：`hit`
   - 策略输出：决策 `PENDING`、标签 `large_coupon_order`
3. 从命中记录进入事件回溯，查看条件树、变量取值与其他策略结论。

命中日志接口只支持分页，不支持按时间、事件或来源筛选；列表项也不重复返回策略编码，因为编码已包含在请求路径中。

命中日志只记录 `hit` / `trialHit`。未命中、报错、跳过和频控跳过不会出现在该列表，但仍保留在完整 trace 中。

对应接口：`GET /api/strategies/{code}/hits`，查询与行结构见 [策略命中日志](API.zh-CN.md#104-策略命中日志)。

### 3.7 持久化验收：重启后再看一次

1. 停止 Demo 进程。
2. 使用同一数据库路径重新执行 `npm run demo`。
3. 依次检查字段 `coupon_amount`、事件 `order`、变量 `payable_amount`、策略 `large_coupon_order` 及其 `online` 状态。
4. 查询刚才的事件回溯与策略命中日志，确认结果仍在。

SQLite 保存的是定义、状态、事件记录、执行快照和日志。重启验证只能证明本地持久化，不能证明生产级可靠性。

## 4. 实时计算模拟边界

### 轻量模块做什么

实时接入采用逐请求处理：

1. 校验请求形状：事件编码存在、`eventRecord` 是不超过 64 KiB 的对象（不按目录校验字段类型）。
2. 由轻量模拟模块生成本次决策所需的变量快照。
3. 使用真实引擎编译并执行策略：默认执行 `trial` 与 `online`，`includeDraft = true` 时另把 draft 作为 trial 执行。
4. 将事件、定义快照、逐策略结果、变量取值与命中日志写入 SQLite。
5. 返回 `TraceDetail`，供页面和后续回溯使用。

模拟模块的价值是让“接入 → 决策 → 命中 → 追溯”在本地连续跑通，而不是演示如何运维一个流计算平台。

### 明确不做的事

| 能力 | Demo 边界 |
| --- | --- |
| 流式消费 | 没有 Kafka/Pulsar 等消息队列；每次 HTTP 请求独立处理 |
| 窗口状态 | 不维护真实滑动/会话窗口：只裁剪 `near` 窗口，`current`、`previous` 与不限窗口累计全部历史；趋势只支持次数与求和 |
| 前置条件与延迟 | 快照模块不过滤变量前置条件，也不模拟 `maxLag` 数据延迟；策略条件仍由真实引擎执行 |
| Exactly-once | 不提供跨服务幂等、事务消息或端到端恰好一次保证 |
| 乱序与迟到 | 不实现 watermark、allowed lateness 或乱序重算 |
| 背压与扩容 | 单进程同步处理，无分区、并行度或水平扩容 |
| 故障恢复 | 依赖本地进程与 SQLite；进程中断后的任务续跑不在范围内 |
| 频控状态 | 频控标记存于单机 SQLite：实时接入写入，窗口内同一键值不再执行；模拟试跑读取但不消耗。不提供跨实例一致性 |
| 外部服务 | 插件为固定 fixture，不调用真实模型、HTTP 或风控服务 |

因此，模拟变量快照只适合验证协议和执行路径，**不能用于判断真实历史风险、容量或延迟**。模拟试跑与实时接入都通过 `includeDraft` 控制是否包含草稿；模拟试跑还支持手填快照，实时接入使用轻量模拟模块准备快照。

## 5. 生产替换点

生产化不是替换 React 页面，而是逐层替换 Demo 宿主背后的基础设施。尽量保持 API 与协议形状稳定，SDK 通过 Client 对接，不需要复制引擎规则。

| Demo 组件 | 生产替换 | 必须补齐的语义 |
| --- | --- | --- |
| `POST /api/demo/ingest` | 消息队列 + 接入服务 | 鉴权、schema 演进、限流、重试、幂等键、死信 |
| 轻量变量快照 | Flink 等流计算 + Redis/OLAP 取值服务 | 窗口状态、watermark、迟到数据、水位、回补、版本一致性 |
| 单机 SQLite | PostgreSQL/MySQL 等共享存储 | 事务隔离、迁移、备份、审计、保留期、多租户 |
| 同步 Python 引擎执行 | 决策执行服务 | 超时预算、隔离、并发控制、降级、版本灰度 |
| SQLite 频控标记表 | Redis 或专用频控服务 | 原子性、TTL、跨实例一致性、故障策略 |
| 插件 fixture | 真实模型/HTTP/脚本服务 | 权限、超时、熔断、重试、调用预算、数据脱敏 |
| 事件与命中日志表 | 日志管道 + OLAP/检索引擎 | 大吞吐写入、分层存储、索引、采样与归档 |
| `reference` 操作人 | 宿主身份与权限系统 | 用户鉴权、角色权限、审批、操作审计 |

### 推荐替换顺序

1. **先固定协议**：以 [API 文档](API.zh-CN.md) 为契约，补充鉴权、幂等与错误码，不改变 camelCase 和 `TraceDetail` 语义。
2. **替换计算与存储**：接入真实流计算和取值服务，让变量快照携带水位、定义哈希与计算版本。
3. **替换执行链路**：将接入、决策、频控和插件调用服务化，明确超时与降级策略。
4. **完善可观测性**：为接入、决策、变量计算和日志写入增加指标、trace、告警与回放工具。
5. **再做容量与可靠性验证**：覆盖乱序、重复、热点、依赖故障、数据回补与版本回滚。

前端 SDK 不直接依赖 Flink 或 Redis。生产宿主只要保持 Client 协议与引擎版本适配，现有变量、策略、模拟与回溯页面即可继续复用。

## 6. 常见问题

### 访问实时接入或命中日志返回 404

检查请求路径是否为 `/api/demo/ingest`、`/api/strategies/{code}/hits`，以及路径中的策略编码是否存在。`404` 不能解释为“没有命中”。

### 实时接入没有命中新策略

检查策略状态与 `includeDraft`：默认 `false` 只执行 `trial` 与 `online` 策略；需要 draft 策略参与时设为 `true`。

### 接入请求返回 422

检查事件编码是否存在、`eventRecord` 是否为对象，以及时间是否为带时区的 RFC 3339。时间使用带时区的 RFC 3339 字符串，例如 `2026-12-23T10:00:01Z`。

### 重启后数据消失

检查两次启动是否使用同一 `AXCDECISION_DB`，或是否在未备份的情况下替换了默认数据库。页面刷新不会重置 SQLite。

### 累计/趋势结果看起来不像真实业务数据

这是预期行为。Demo 使用轻量快照与 fixture，不读取真实历史订单。需要真实统计时，按[生产替换点](#5-生产替换点)接入计算与取值服务。

### 模拟试跑与实时接入结论不同

先比较策略状态和 `includeDraft`：只有双方参与决策的策略集合一致，结论才具备直接可比性。再比较事件字段、决策时间和变量快照；模拟试跑与实时接入的变量来源不同，不应默认结果完全一致。
