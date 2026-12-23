# Changelog

## 未发布

### 变更

- 界面按 UIKit 规范统一：变量、策略、字段、事件、命中日志与事件回溯列表改用 UIKit `DataCrudTable`（工具栏、筛选面板、刷新、行内图标操作、分页），删除改用标准确认弹窗。
- 日期与日期时间字段改用 Semi `DatePicker`，不再使用浏览器原生输入；值仍按宿主时区解释。
- 表单控件统一 `size="small"`，校验错误标红并以 Tooltip 展示，不再增加行高；字段、事件弹窗使用 Dialog 自带的保存/取消按钮。
- 页面内不再重复渲染页面级标题，由宿主外壳提供；提示条改为带边框的卡片样式。

## 0.1.0

### 新增

- 决策引擎 WebUI SDK 子路径入口：Provider、变量、策略、模拟、回溯、HTTP client、核心类型与导航上下文。
- FastAPI + SQLite 参考宿主，实现 UI 指南第 6 章全部路由和统一错误 envelope。
- 服务端变量/策略保存门禁、编辑锁定、状态与优先级流转、传递影响面校验及变更记录。
- QuickJS 脚本测试运行时，固定插件 fixtures、模拟变量样例、模拟结果与完整 trace 持久化。
- 中文宿主 HTTP 协议文档 `docs/API.zh-CN.md` 与 SDK 嵌入、引擎对象适配说明。
- 接入本地 `@axclogo/decision-engine@1.0.0` 与 `@axclogo/uikit@0.15.0`，Demo 使用真实 WASM、FastAPI 与 SQLite。
- UIKit `ConditionSimulationResult` 回溯展示、条件/插件附加问题标红、插件纯配置模式。
- 真实引擎 fixtures、Python 宿主集成测试与首次启动示例数据。
- 审计修复：提交防重、异步请求作废、脚本测试/保存/模拟取消、JSON 无效草稿保留、表单可访问关联。
- 宿主移除全局数据库锁，校验移出写事务；增加并发冲突检测、请求大小限制、真实急停与通用错误 envelope。
- 共享 HTTP 契约、Playwright 真实 WASM 浏览器验收、覆盖率门禁与空项目装包检查。
- `npm run demo` 单端口启动：FastAPI 同时提供构建后的 Demo 页面与 `/api`。
- 完整链路 Demo：字段/事件目录 CRUD 与 SQLite 持久化、轻量实时计算接入、策略命中日志和事件回溯贯通。
- Demo 交互规范：字段、事件、变量、策略新建/编辑使用 UIKit Dialog，记录查看与执行回溯使用 UIKit Drawer；SDK 页面保留默认内联模式。

### 当前限制

- 宿主必须安装与后端同版本的引擎并注入已初始化实例，否则 SDK/参考宿主无法工作。
- 参考宿主不包含鉴权、真实计算方/取值方、真实插件或 AI 模型调用。
