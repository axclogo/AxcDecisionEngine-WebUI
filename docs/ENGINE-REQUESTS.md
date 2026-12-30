# 引擎接口请求

WebUI 的原则是：引擎拥有的规则只存在于引擎。下面这些规则引擎已经在执行，但还没有公开，WebUI 只好各保留一份临时副本：

- 浏览器 SDK：`src/core/engine-rules.ts`（每一条都由 `tests/core/engine-rules.test.ts` 对照真实引擎验证）
- 参考宿主：`server/engine_rules.py`

引擎公开对应接口后，WebUI 删除副本并改为调用引擎。以下内容可以直接作为给引擎团队的需求说明。

---

## 给 AxcDecisionEngine 团队的需求

背景：WebUI（`@axclogo/decision-workbench`）在编辑器里需要在用户提交前给出引导（可选项、上限、默认值），在模拟试跑里需要构造引擎接受的快照。下列规则目前只能从引擎行为反推后复制，引擎一改，WebUI 就会悄悄过期。请在 WASM（`@axclogo/decision-engine`）与 Python（`axc_decision_engine`）两个目标上同时公开，并在 `protocol.d.ts` 中给出类型。

### 1. 带类型的 `PROTOCOL_CONSTANTS`

现状：`protocol.d.ts` 把 `PROTOCOL_CONSTANTS` 声明为 `JsonObject`，WebUI 自行声明了 `ProtocolConstants` / `ProtocolLimits` 类型。
请求：在 `protocol.d.ts` 导出 `ProtocolConstants` 类型（`timeUnits`、`windowTypes`、`trendAlgorithms`、`trendCategories`、`seriesPoints`、`outputTypes`、`limits`、`celReserved`），并把常量声明为该类型。

### 2. 时间单位与窗口规则

| 规则 | WebUI 当前副本 | 建议公开形式 |
| --- | --- | --- |
| 每个时间单位的秒数（month=30 天、quarter=90 天、year=365 天） | `TIME_UNIT_SECONDS` / `UNIT_SECONDS` | `PROTOCOL_CONSTANTS.unitSeconds: Record<TimeUnit, number>` |
| `current` / `previous` 窗口可用的单位（`NaturalUnit`） | `NATURAL_UNITS` | `PROTOCOL_CONSTANTS.naturalUnits` |
| `previous` 窗口不接受 `maxLag` | `windowTakesMaxLag` | 随下一条一起公开 |
| `maxLag` 的上限（窗口时长；趋势为比较周期或点间隔；须严格小于上限） | `maxLagLimit` | `maxLagLimit(def): number \| null`（秒） |

### 3. 趋势规则

| 规则 | WebUI 当前副本 | 建议公开形式 |
| --- | --- | --- |
| 趋势范围可用的统计方式（`count`、`sum`、`distinct`） | `TREND_FUNCTIONS` | `PROTOCOL_CONSTANTS.trendFunctions` |
| 哪些算法读序列（`half`、`slope`、`streak`）、哪些读两期（`mom`、`yoy`） | `trendUsesSeries` | `PROTOCOL_CONSTANTS.trendAlgorithmInputs: Record<TrendAlgorithm, "series" \| "periods">` |
| 序列点数 = `range / interval` 四舍五入 | `seriesPointCount` / `series_points` | `seriesPointCount(spec): number` |

### 4. 频控窗口

| 规则 | WebUI 当前副本 | 建议公开形式 |
| --- | --- | --- |
| 频控窗口单位（`minute`、`hour`、`day`），最长 30 天 | `FREQUENCY_UNITS`、`FREQUENCY_MAX_SECONDS` | `PROTOCOL_CONSTANTS.frequency: { units, maxSeconds }` |

### 5. 默认值与快照形状

| 规则 | WebUI 当前副本 | 建议公开形式 |
| --- | --- | --- |
| 某输出类型下引擎接受的示例值（enum 取第一个选项，日期可解析） | `sampleValue` / `sample_value` | `sampleValue(output): JsonValue` |
| 源变量（累计、趋势、静态）“尚无数据”的快照形状：`last`/`max`/`min`/`avg` 为 `none`；`distinct` 带 `currentSeen`；`top_n` 带 `currentCount`；序列趋势为长度 n 的 `series`；两期趋势为 `current`/`previous` | `emptySnapshot` / `empty_snapshot` | `emptySnapshot(def, watermark): JsonObject`，或在 `plan()` 的 `variables[]` 中直接返回每个变量的空快照 |
| 有数据时的 `ok` 形状（`avg` 为 `sum` + `count`，其余为 `value`） | `okSnapshotBody` | `snapshotShape(def): JsonSchema`（供编辑器生成表单） |

### 6. 报告类型与 Eval 对齐

现状：`protocol.d.ts` 中的 `ConditionReport` 是宽松声明（`matched?: boolean`），而引擎实际嵌入的是 `@axclogo/eval` 的精确联合类型 `EvaluatedConditionReport | SkippedConditionReport`。WebUI 在 `src/core/report.ts` 的一处做类型转换。
请求：`protocol.d.ts` 直接 `export type { ConditionReport, ReportNode, PluginReport } from "@axclogo/eval/report"`（或复制其精确定义），保证与 Eval 一致。

### 7. 草稿上的中止

现状：对某些未完成的草稿，`validateVariable` 等函数会抛出异常而不是返回问题（WebUI 在 `src/core/session.ts` 统一把异常转为 `engineFailure` 问题）。表达式语法错误已经正确地返回 `expressionSyntax`。
请求：所有校验类函数对任何 JSON 输入都只返回 `Issue[]`，不抛异常；`variableDependencies`、`strategyDependencies`、`buildCatalog` 对无效输入抛出时使用结构化的 `EngineInputError`。

### 验收方式

WebUI 的 `tests/core/engine-rules.test.ts` 逐条比较副本与引擎行为。引擎公开上述接口后，WebUI 删除 `src/core/engine-rules.ts` 与 `server/engine_rules.py` 中对应的条目，这些测试改为直接测试 WebUI 对新接口的使用。
