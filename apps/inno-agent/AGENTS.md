# 后端开发规范（apps/inno-agent）

本文件补充根目录 [AGENTS.md](../../AGENTS.md)，约束 `apps/inno-agent/src/` 下全部后端代码与测试。

---

## 1. 技术栈与选型白名单

> **禁止重复造轮子**：优先复用仓库已有能力；存量收口与棘轮门禁规则见 [migration-roadmap.md](../../docs/guidelines/migration-roadmap.md)。

| 类别 | 当前选型 | 约束说明 |
| --- | --- | --- |
| 运行时与编译 | Node.js >= 22.19.0 + TypeScript（`Node16` ESM） | `strict: true`、`noUnusedLocals: true`，产物输出至 `dist/` |
| Agent SDK | `@earendil-works/pi-ai` / `pi-coding-agent` / `pi-schema` / `pi-telemetry`（`^1.12.0`） | 全仓与上游扩展已统一解析到单一 `pi-ai@1.x` 版本，不修改 `@earendil-works/pi-*` 内核源码 |
| HTTP 与校验 | `hono` + `@hono/node-server` + `@earendil-works/pi-schema` | 请求体校验统一在 `src/server/route-schemas.ts`（`openObj`），不直接引入 `typebox` |
| 本地状态库 | `node:sqlite`（`src/storage/state-db.ts`、`src/memory/l3/sqlite-store.ts`） | 仅 Node 内置 SQLite；`L3` 使用 WAL，且在 `worker-pool` 下收敛到 Master 写入 |
| 文件存储 | `src/storage/file-store.ts` | 唯一 JSON/JSONL 原子读写与跨进程锁入口；热路径仅用 `*Async` API |
| 日志与埋点 | `pino` + `pino-caller`（`src/logger.ts`）+ `@earendil-works/pi-telemetry`（`src/telemetry/local-telemetry.ts`） | Biome 强制禁用 `console.*`（`cli.ts` 除外） |
| 其它已有依赖 | `ws`、`node-pty`、`undici`、`cron-parser`、`graphology`、`graphology-communities-louvain`、`@llamaindex/liteparse`、`sharp`、`@hyzyla/pdfium`、`@larksuiteoapi/node-sdk`、`@tavily/core`、`@openuidev/lang-core`（仅纯 JS 语法解析与校验，禁止引入 React/UI 库）、`yaml`、`jiti` | 同类需求优先复用，不额外引竞品库 |

---

## 2. 模块边界与依赖方向

后端单向依赖由 `src/architecture.test.ts` 的声明式策略表（`BACKEND_ARCHITECTURE_POLICY`）自动守卫，违者单测必挂：

- `storage/` 与 `telemetry/` 为叶子层；`shared/` 与 `utils/` 仅依赖基础层，**严禁**反向 `import` 领域或服务模块。
- 领域模块（`memory/`、`agent/`、`channels/`、`scheduler/`、`checkins/`、`office/`、`terminal/`、`workspace/`、`presets/`、`content-source/`、`mcp/`、`skill-generator/`）**严禁**反向 `import` `server/`、`server-app.ts` 或 `server.ts`；跨模块共享契约放 `shared/` 或 `utils/`。
- 禁止反向边：`config.ts -> scheduler/`、`runtime.ts -> office/`、`agent/ -> scheduler/`、`scheduler/ -> checkins/`、`content-source/ -> presets/`。
- **Node16 ESM 导入纪律**：所有相对路径 `import` 必须带 `.js` 扩展名（如 `import { foo } from "./bar.js"`）。

---

## 3. 请求路径、I/O 与跨平台安全

- **禁止同步文件/进程 API**：`biome.json` 的 `noRestrictedImports` 与 `src/server/routes/no-sync-fs.test.ts` 严禁在 `src/server/` 请求路径使用 `readFileSync`、`writeFileSync`、`rmSync`、`copyFileSync` 或 `spawnSync`。统一使用 `node:fs/promises` 与 `file-store.ts` 的 `*Async` 接口。
- **路径安全**：一切工作区、技能、上传与预览路径拼接必须通过 `src/utils/path-safety.ts`（`safeJoin*` / `resolveContainedPath*`）与符号链接 containment 校验；逻辑路径（如 L2 wiki）使用 `memory/l2/wiki-paths.ts` 正斜杠约定，避免 Windows 反斜杠错位。
- **子进程执行**：优先使用 `spawn` / `execFile` 参数数组，避免直接拼接 shell 字符串；兼顾 macOS / Windows / Linux（如 Windows `.cmd`/进程树终止与 macOS 路径差异）。

---

## 4. Agent 工具、Worker Pool 与持久化边界

- **工具定义契约**：内置域工具统一用 `src/shared/define-inno-tool.ts`（`defineInnoTool` + `toolObj` + `InnoToolAnnotations` 声明 `readOnly` / `idempotent` / `destructive` / `external`）与 `@earendil-works/pi-ai` 的 `StringEnum` 声明参数；工具核心逻辑抽为不依赖模块级全局单例的纯 async 函数（如 `executeParseDocument` / `executeTavilySearch` / `executeOcrImage` / `executeCreatePracticeLab` / `executeL3Recall`），以便同时兼容 `worker-pool` Worker 与云端 `inno-agent-server`。
- **统一 `worker-pool` 执行模型**：服务端统一经 `agent-runtime-bootstrap.ts` 启动 Master 轻量无会话运行时（`initStandaloneRuntime`）+ `PiMcpAdapterHub` + `WorkerPoolExecutor`（旧 `in-process` 单队列与 `queue-guard.ts` 已退役）。新功能（尤其是并发、交互 Bridge、上下文用量、配置同步）必须遵循 [docs/architecture/protocol.md](../../docs/architecture/protocol.md) 的多进程契约。
- **Worker 与 `HostRpc`**：Worker 进程禁止直连重型共享宿主机资源（LibreOffice UNO、Channel 投递、Master `PiMcpAdapterHub`、L3 写索引、持久化配置）；一律经 `WorkerHostRpc`（`worker-host-rpc.ts`）代理回 Master，并透传 MCP 工具 `exposure`/`namespace` 元数据支持 `tool_search` 与 `codemode` 渐进加载。
- **Hook 上下文隔离与压缩缓存规则**：UI/Hook 系统提示（`extensions/hook-context-isolation.ts`）经 `pi.on("context")` 从模型上下文剔除而不污染对话历史；压缩前后的工具声明与前缀排序由 `extensions/compaction-cache-policy.ts` 守卫以保持 KV 缓存命中。
- **停机与连接清理**：新增 SSE 端点必带心跳且监听 `close`/`error` 释放订阅与定时器；新增 WebSocket/子进程/定时器须接入 `createGracefulShutdownHandler`（桌面端 `INNO_DESKTOP=1` 停机总预算 < 4.5s）。
- **配置与路径单一入口**：路径解析仅走 `src/runtime.ts`（CLI flag > env > 默认值）；`config.json` 读写仅走 `src/config.ts` / `ConfigStore.mutate`。
