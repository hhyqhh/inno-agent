# Agent Instructions

## 核心原则

- 修改行为前先定位原因:结合源码、日志和运行时证据,区分已确认原因与待验证假设;用户未明确要求修改代码时只调查不修改。
- 单一所有者、单一写入路径:每份持久化状态(会话 sidecar、trace、workspace-activity、各类注册表)只允许一个组件写;不为已有职责新建平行的辅助实现。
- 保留与任务无关的本地改动;不顺手修复范围外的问题、不重构无关代码,除非用户明确要求。
- 修复 bug 时在注释中说明原因和依据;发现设计缺陷先与用户对齐,不持续堆兜底分支。

## 命令与仓库结构

以下命令从仓库根目录执行(npm workspaces):

| 用途             | 命令                                    |
| ---------------- | --------------------------------------- |
| 统一校验门禁     | `npm run verify`（`-- --profile quick\|full\|ci`） |
| 代码检查（Biome）| `npm run lint`                          |
| 构建(后端+前端)  | `npm run build`                         |
| 单元测试         | `npm test`                              |
| 集成测试         | `npm run test:integration`              |
| 单个测试文件     | `npx vitest run <path>`                 |
| 样式/翻译/死码检查 | `npm run check:css-budget` / `check:translations` / `knip` |
| 后端服务         | `npm run dev:server`                    |
| 前端开发         | `npm run web:dev`                       |
| 一键重启开发环境 | `bash restart-dev.sh`                   |

- `apps/inno-agent/src/`:后端(Node16 ESM,相对导入带 `.js` 扩展名)。入口 `server.ts` / `cli.ts` / `runtime.ts`(运行期路径统一在 `runtime.ts` 管理,不硬编码);子目录包括 `server/`(Hono HTTP 应用 `http-app.ts`、`hono-helpers.ts`、`route-schemas.ts` 与 `server/routes/` 路由域)、`chat/`(SSE 映射与流注册表)、`agent/`(pi-runner 会话编排与工具装配)、`memory/`(l1/l2/l3 三层记忆,l3 用 sqlite)、`channels/`(飞书/微信渠道)、`scheduler/`、`checkins/`、`content-source/`、`presets/`、`workspace/`、`terminal/`、`office/`(LibreOffice UNO / PDF 渲染)、`skill-generator/`、`mcp/`、`telemetry/`(`@earendil-works/pi-telemetry` 进程内本地埋点,接入 `/api/diagnostics` 与 `server.log`)、`shared/`(`define-inno-tool.ts` 等跨模块共享契约)、`storage/`(file-store,唯一的 JSON/JSONL IO 层,无对外依赖)、`utils/`(path-safety、process-fallback 等)。
- `apps/inno-agent/web/src/`:React 前端。状态管理基于 Zustand(`stores/`,`chat-store` 按职责拆分为 `chat-*.ts` 子模块);新组件放在 `react/`;共享控件在 `react/ui/`,统一从 `react/ui/index.ts` 导入;常规样式优先使用 Tailwind v4 工具类与语义 token,保留的全局/富文本/第三方覆写样式在 `app.css` / `themes.css` / `styles/*.css`(受 `npm run check:css-budget` 预算约束)。
- `electron/`:桌面壳(main.js / preload.cjs);`apps/showcase/`:案例回放站。
- `DESIGN.md`:全局 GUI 设计规范(Tokens、共享控件、动效与文案红线)。修改 `web/src/` 下任何界面前先读它,具体页面交互细节按需查阅 `docs/features/` 下对应规格;复用 `react/ui/index.ts` 与语义 token,不在业务组件手写按钮/输入/菜单样式,不新增裸色值和一次性字号,light/dark 两套主题都要验证。UI 改动涉及视觉、交互或组件变更,或涉及跨模块性能约束与公开状态流转的重量级改动时,与用户确认后同步更新对应专题文档。
- `CLAUDE.md` 与 `docs/`:AI 助手精简工作入口及专题文档索引(`docs/README.md`)。按需阅读 `docs/architecture/`、`docs/features/`、`docs/deployment/`;不要在根目录文档中堆砌或重复已有专题详情,不写入易腐烂的静态测试数/文件行数,一次性审查报告只留在 PR 评论或只读归档 `docs/archive/`。

## 实现与验证

- 代码改动完成后自动执行 `npm run build`,失败则修复后重跑,并如实报告最终结果。
- 行为有改动时补对应测试(`*.test.ts` 与源码同目录);报告真实测试结果,不把失败写成通过,未执行的验证如实说明。
- 请求路径与其他热路径禁止同步文件 API(`readFileSync` / `writeFileSync` / `spawnSync` / 递归 `rmSync` / 逐文件 `copyFileSync` 循环);使用 `fs/promises`,或将工作移出请求路径。
- JSON/JSONL 读写统一走 `storage/file-store.ts`(热路径必须选用其中的 `*Async` API),不直接调 node:fs;路径拼接必须经过 `utils/path-safety.ts` 的 safeJoin 系列。
- 跨模块依赖保持单向:后端由 `architecture.test.ts` 守卫(`storage` 不依赖任何兄弟模块;`memory` / `agent` / `channels` / `scheduler` 不得依赖 `server/`;新的跨模块共享逻辑放 `shared/` 或 `utils/`,不放 `server/`);前端由 `web/src/web-boundaries.test.ts` 守卫(`api/`、`stores/`、`react/ui/`、`react/` 单向分层)。
- HTTP 请求体校验(`server/route-schemas.ts`)与后端 Agent 工具参数定义统一使用 `@earendil-works/pi-schema`(域工具通过 `shared/define-inno-tool.ts` 的 `defineInnoTool` / `toolObj` 与 `@earendil-works/pi-ai` 的 `StringEnum` 声明),不再直接引入 `typebox`。
- 新增 SSE 端点必须带心跳、监听 `res` 的 close 与 error 并在断开时清理订阅和定时器;新增 WebSocket 端点必须在关闭时释放对应资源。
- 修改持久化文件时确认并发安全:同一文件的读-改-写只保留一条写入路径,Web 请求与渠道 dispatcher 不得各自直写同一 sidecar。
- 高频窗口/分栏几何尺寸(如 `--inno-workspace-width`、`--inno-chat-reserved-width`、`--sidebar-content-w`)通过 CSS 变量直接写入 DOM 节点,禁止接入 Zustand React selector 订阅(`use*Store`)或作为高频 props 触发全树重渲染;缩放过程使用防抖/非持久化写入(`persist = false`),避免逐像素同步写 `localStorage`。
- 业务组件避免新增会同步读取布局属性(`getComputedStyle` / `getBoundingClientRect` / `scrollWidth` / `scrollHeight`)的 `window` `resize` 监听器;自适应测量应使用布局后 `ResizeObserver`,并在 `isLiveLayoutResizing()` 或 `[data-window-expanding]` 期间防抖或推迟状态更新。

## 日志与留痕

- 统一使用 `src/logger` 导出的 `logger` 或 `createLogger("<module>")`(`debug` / `info` / `warn` / `error` / `fatal`),不直接用 `console.log`。
- `debug` 用于高频诊断(流式 chunk、逐条工具事件),生产不落盘;`info` 用于进程与会话生命周期、一次性初始化;`warn` 用于可恢复异常与降级;`fatal` 仅用于进程无法继续的故障。
- 日志不写入凭据、用户内容明文或含用户名的本机绝对路径(记录本机路径时用 `sanitizeHomePath`,敏感字段由 `logger.ts` 的 `redact` 兜底脱敏)。
- 主链路入口通过 `runWithLogContext` 绑定 `requestId` / `sessionId` / `channel` / `turnId` / `runId`,下游日志自动继承上下文,不在业务层重复拼接字符串前缀。
- 改代码时的补日志准则:修 bug 定位根因后检查现有日志能否复原现场,不足则补 1~2 条带上下文的 `warn`/`debug`;新增关键状态流转、外部依赖或降级分支在边界打点;普通 UI/CRUD 小改不额外加日志,禁止残留临时调试日志。
- 过程与取舍写进 commit message 与关键代码注释(说明 why / 根因),不在仓库内新建流水账式的修改日志文档;按天轮转的运行日志默认保留 30 天(可通过 `LOG_RETENTION_DAYS` 调整)。
