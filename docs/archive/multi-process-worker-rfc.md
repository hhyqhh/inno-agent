# 多进程并发内核与编排瘦身设计

状态：Implemented & Converged (Milestone 1–4 均已合入主干，旧 `in-process` 单队列路径与 `server/queue-guard.ts` 已彻底退役，服务端统一运行于 `worker-pool`；现行规范以 [agent-and-plugins.md](./agent-and-plugins.md) 与 [protocol.md](./protocol.md) 为准)

> **实现核实说明**：原规划中的 Milestone 4（Master 共享 `PiMcpAdapterHub`，位于 `apps/inno-agent/src/mcp/mcp-hub.ts`）已在 `server/agent-runtime-bootstrap.ts` 中落地启用；随后 `InProcessAgentExecutor`、`resolveExecutionMode()` 与 `server/queue-guard.ts` 已退役移除，全仓服务端统一收敛至 `WorkerPoolExecutor` + `TurnOrchestrator`。本文档保留作架构演进背景与决策记录。

目标版本：Inno Agent 多进程内核（Phase 1：多会话互不阻塞）

适用范围：`apps/inno-agent/src/agent/`、`apps/inno-agent/src/chat/`、`apps/inno-agent/src/server.ts`、`apps/inno-agent/src/server/routes/chat.ts`、`apps/inno-agent/src/scheduler/job-runner.ts`、`apps/inno-agent/src/memory/l3/`、`electron/`

参考基线：
- **编排与并发模型**：`MiniMax-AI/minimax-code`（`packages/local-runtime-v2`、`packages/protocol`、`packages/mcode-tools-host`）
- **云端多用户契约对齐**：`hhyqhh/inno-agent-server`（`pi-durable` 会话寻址、三参数工具内核、SSE/审批/提问契约）

---

## 1. 背景与现状根因

当前 `inno-agent`（本地/Electron 全能力版）无法实现多会话并发，瓶颈不在 HTTP 层，而在内核执行层的四处全局单例耦合：

1. **全局单 Runtime + 全局串行队列**：`apps/inno-agent/src/agent/pi-runner.ts` 维护模块级单实例 `_runtime: AgentSessionRuntime` 和全局单槽 `_promptQueue`。所有 Web 会话、飞书/微信渠道消息、定时任务共享同一串行槽位，跨会话必须 `switchToSession()` 切上下文。
2. **单槽交互桥接**：`agent/question-bridge.ts` 与 `agent/permission-bridge.ts` 仅允许全局挂起 1 个 `binding` 和 1 个 `pending`，任何会话等待用户回答或审批都会阻塞全局队列（迫使 `server/queue-guard.ts` 维护队头解锁补丁）。
3. **千行上帝文件与重复编排**：
   - `agent/pi-runner.ts` 混合了全局可变状态、无状态会话文件操作、模型同步与 Prompt 执行；
   - `agent/inno-extension.ts` 单函数 `createInnoExtension` 串行加载多处 `createJiti(..., { moduleCache: false })` 插件并混杂工作区上下文、路径守卫与业务工具；
   - `server/routes/chat.ts`、`server.ts`（渠道）与 `scheduler/job-runner.ts` 各自维护一套轮次编排和事件映射。
4. **多进程放大效应**：若直接多进程化而不先收口 `jiti` 重复转译与重型外部依赖（Office UNO `soffice`、L3 SQLite 写索引），每个子进程会重复冷启动并引发端口/文件锁冲突。

---

## 2. 战略定位与外部对照

### 2.1 与 `inno-agent-server` 的双形态协同（路线 A）

`hhyqhh/inno-agent-server` 已基于 `@earendil-works/pi-durable` + Better Auth + PostgreSQL + S3 实现云端多租户并发（移除了宿主机 bash/PTY/MCP/subagents/computer-use）。

本仓库定位为 **Electron 桌面端 / 本地全能力版**（保留 `pi-coding-agent` 生态：bash、PTY 终端、Office UNO、MCP、subagents、computer-use、OS 沙箱、本地 JSONL），通过 **Master 控制面 + `fork` Agent Worker Pool** 实现多会话真并发，同时向 `inno-agent-server` 对齐 4 项契约，确保工具逻辑与前端 UI 可双向复用：

1. **显式会话寻址**：彻底移除“全局当前会话”假设，所有执行/取消/分支/审批/提问操作显式携带 `sessionId`、`turnId`、`clientRequestId`。
2. **纯工具内核与 PI 壳分离**：领域工具核心逻辑写成不依赖全局单例的纯 async 函数 `(params, ctx)`（携带 `callId`、`abortSignal`、`workspaceRoot`、`hostRpc`），外层只包极薄的 `defineTool` 适配器，方便未来迁入 `inno-agent-server` 的 `pi-durable` 三参数 ABI。
3. **内存隔离模型运行时**：借鉴 `inno-agent-server` 的 `durable-models.ts`，Worker 进程由 Master 通过 IPC 注入解析后的配置并在内存中构建隔离的 `ModelRuntime`，不读写共享 `models.json`/`auth.json`。
4. **SSE 与交互事件契约一致**：保持现有 `POST /api/chat/stream`、`GET /api/chat/events/:id`、审批卡与提问卡语义，前端零改造即可同时对接本地多进程与云端服务。

### 2.2 对 `MiniMax-AI/minimax-code` 的源码级借鉴

对照 `MiniMax-AI/minimax-code` 的真实模块布局，本次重构落地 4 项设计，同时明确不照搬的部分：

| `minimax-code` 源码参考 | 本仓库映射模块 | 核心借鉴点 |
| :--- | :--- | :--- |
| `packages/protocol/src/runtime.ts` | `agent/worker-protocol.ts` + `agent/turn-events.ts` | 独立的强类型协议层与统一错误码（`TIMEOUT`/`ABORTED`/`CONFLICT`/`RUNTIME_UNAVAILABLE`），明确区分 `STREAM_RESP` / `ACTION_REQUIRED`（`PERMISSION` \| `USER_QUESTION`） / `TURN_TERMINAL` |
| `packages/local-runtime-v2/src/service/turn-system/queue.dispatcher.ts` | `agent/turn-orchestrator.ts` + `agent/worker-pool.ts` | Per-session 独立队列、`quiesceSession(sessionId)` / `resumeSession(sessionId)` 静默原语（用于安全删除/分支编辑/配置重建） |
| `packages/local-runtime-v2/src/service/permission/` & `questionnaire/` | `agent/permission-bridge.ts` & `agent/question-bridge.ts` | 独立的多槽交互路由服务，按 `(sessionId, turnId, requestId/questionId)` 寻址与超时回收 |
| `packages/mcode-tools-host/` | `agent/worker-host-rpc.ts` | 宿主机共享资源统一代理（Worker 不直连重型外设，经 HostRpc 回调 Master） |

**明确不照搬**：不拆分当前单仓库为 20+ monorepo 包；不替换 `@earendil-works/pi-coding-agent` SDK 内核；Phase 1 不新增 Bunny 多工作线 UI 或新的 QuickJS 沙箱（沿用现有 `plugins.codemode` 开关）。

---

## 3. 目标与非目标

### 3.1 目标

- **跨会话真并发**：Web 多标签页、飞书/微信渠道、Cron 定时任务在不同会话上并行执行，任一会话等待 LLM、长工具、提问或审批时绝不阻塞其他会话。
- **同会话严格串行**：同一 `sessionId` 内保持 FIFO 串行，配合 `quiesceSession` 保护 JSONL 写入、分支编辑与删除安全。
- **故障与内存隔离**：单个 Agent Worker 崩溃或 OOM 不拖垮 Master 进程、HTTP/SSE 服务及其他活跃会话。
- **桌面端友好与可部署扩展**：Electron 桌面端默认控内存、秒级冷启动、4.5s 内级联清理子进程树；通过环境变量即可扩展并发上限用于服务端/Docker 单租户部署。
- **内核瘦身**：拆薄 `pi-runner.ts`、`inno-extension.ts`、`routes/chat.ts`，消除 9 处重复 `jiti` 实例。
- **零风险回滚**：提供 `INNO_EXECUTION_MODE=in-process|worker-pool` 开关，CLI 与单测可无缝走 `in-process`。

### 3.2 非目标

- Phase 1 不在当前仓库实现多租户认证（Better Auth / PG / S3），由 `inno-agent-server` 承担。
- Phase 1 不实现单会话内多子任务并行编排（Bunny Coordinator / git worktree 隔离留作 Phase 3）。
- Phase 1 不重写 `pi-mcp-adapter` 为自研 `McpHub`（见 5.3 节取舍，列为 Milestone 4 增强项）。
- 不修改 L1/L2 记忆算法、非 Chat 路由和前端 Store/UI。

---

## 4. 目标架构与模块拓扑

### 4.1 进程拓扑

```text
[Web UI / Electron / 飞书微信渠道 / CronScheduler]
                         │
                         ▼
┌──────────────────────────────────────────────────────────┐
│  Master 主进程 (server.ts — 唯一控制面 & 唯一状态写入者)   │
│  ├─ HTTP / SSE / Terminal WS / StreamRegistry            │
│  ├─ TurnOrchestrator (Web / Channel / Scheduler 统一编排) │
│  ├─ WorkerPool (Per-Session Queue + Warm Pool + LRU)     │
│  ├─ 多槽 QuestionBridge / PermissionBridge (含缓存)       │
│  ├─ WorkerHostRpc (UnoSidecar / Channel / L3 索引)       │
│  └─ Sidecar 唯一写入: session-metadata / trace / activity│
└──────────────┬───────────────────────────┬───────────────┘
               │ Node IPC (JSON-RPC)       │
               ▼                           ▼
┌──────────────────────────┐  ┌──────────────────────────┐
│  Agent Worker #1 (fork)  │  │  Agent Worker #2 (fork)  │
│  ├─ PiSessionRuntime     │  │  ├─ PiSessionRuntime     │
│  ├─ 4 独立 Extension     │  │  ├─ 4 独立 Extension     │
│  ├─ 单例 PluginLoader    │  │  ├─ 单例 PluginLoader    │
│  └─ 独立 CWD / Sandbox   │  │  └─ 独立 CWD / Sandbox   │
└──────────────────────────┘  └──────────────────────────┘
```

### 4.2 模块目录规划

```text
apps/inno-agent/src/
├── agent/
│   ├── executor.ts                  # AgentExecutor 门面（in-process / worker-pool 切换）
│   ├── turn-orchestrator.ts         # 统一轮次编排（Web / Channel / Scheduler 共用）
│   ├── turn-events.ts               # NormalizedTurnEvent 与 ProtocolErrorCode
│   ├── worker-protocol.ts           # Master ↔ Worker 强类型 IPC 消息契约
│   ├── worker-pool.ts               # Per-session 队列、quiesce/resume、Warm Pool、回收与收割
│   ├── worker-host-rpc.ts           # Master 侧 HostRpc 分发（uno / channel / l3 / mcp-status）
│   ├── worker-entry.ts              # 子进程入口（初始化 PiSessionRuntime + IPC 桥接）
│   ├── pi-session-runtime.ts        # 实例化运行时（无模块级全局单例，原 pi-runner 核心）
│   ├── session-file-ops.ts          # 无状态 session 文件操作（create/branch/persist）
│   ├── plugin-loader.ts             # 共享 jiti 单例 + 并行/按需插件加载器
│   ├── extensions/                  # 原 inno-extension.ts 拆为 4 个独立短小扩展
│   │   ├── workspace-context.ts     # agent.md / 关联工作区 / 技能指纹 / before_agent_start
│   │   ├── workspace-guard.ts       # 路径越界守卫 + open 命令拦截
│   │   ├── domain-tools.ts          # L1/L2/L3、Document、OCR、Practice、Office/Channel(HostRpc)
│   │   └── bundled-plugins.ts       # todo / web-access / permission / computer-use / literature-review
│   ├── question-bridge.ts           # Map 多槽路由
│   └── permission-bridge.ts         # Map 多槽路由 + Master 侧 allow_session 缓存
└── server/routes/
    └── chat.ts                      # 瘦身为薄 HTTP/SSE 适配层
```

### 4.3 留在 Master vs 下沉到 Worker 的职责边界

- **留在 Master（不占 Worker）**：
  - 旁路补全：`completePromptOnce`、`completeSideQuestion`、`streamSideQuestion`（`/api/btw/ask`、自动起标题）。
  - 元数据与只读查询：`createEmptySessionFile`、`getAvailableModels`、`listSlashCommands`、`getLoadedSkills`。
  - 所有 Sidecar 持久化：`session-metadata-store`、`workspace-activity-store`、`trace-store`、`attachments-store`（严格遵守单一写入者原则）。
  - 长连接与重资源：`ChannelRegistry`、`CronScheduler`、`TerminalSessionManager`、`UnoSidecar`、`StreamRegistry`。
- **下沉到 Worker（按 `sessionId` 亲和调度）**：
  - `turn:run`（流式/非流式 Prompt 执行）、`turn:compact`（手动压缩）、`turn:abort`。
  - 需操作活跃会话内存树的 `session:op`（如 `branchSessionBeforeUserMessage`）。
  - 领域工具执行（bash、文件读写、OCR、Document、Practice 等）。

---

## 5. 关键机制设计

### 5.1 Master ↔ Worker IPC 协议（`worker-protocol.ts`）

使用 Node `child_process.fork()` 原生 IPC 通道，消息全部为可序列化强类型联合体：

**Master → Worker**：
- `worker:init`：`{ workerId, config, paths }`
- `turn:run`：`{ turnId, sessionId, sessionPath, cwd, prompt, images?, channelHint, clientRequestId, mode: "prompt" | "compact" }`
- `turn:abort`：`{ turnId, reason }`
- `session:op`：`{ reqId, op: "branch" | "persist_pending" | "persist_cancelled", sessionPath, payload }`
- `bridge:question_response`：`{ questionId, result }`
- `bridge:permission_response`：`{ requestId, decision }`
- `config:sync`：`{ config, revision }`
- `host_rpc:result`：`{ rpcId, ok, data?, error? }`
- `worker:shutdown`：`{ reason, graceMs }`

**Worker → Master**：
- `worker:ready`：`{ workerId, pid, startupMs }`
- `turn:event`：`{ turnId, sessionId, sessionPath, event: NormalizedTurnEvent }`
- `turn:done`：`{ turnId, sessionId, sessionPath, outcome: PromptRunOutcome }`
- `session:op_result`：`{ reqId, ok, data?, error? }`
- `bridge:question_ask`：`{ turnId, sessionId, questionId, params, toolCallId? }`
- `bridge:permission_ask`：`{ turnId, sessionId, requestId, details }`
- `host_rpc:call`：`{ rpcId, sessionId, turnId, service: "uno" | "channel" | "l3" | "mcp_status", method, params }`
- `worker:fatal`：`{ workerId, message, stack? }`

### 5.2 调度与生命周期策略（`worker-pool.ts`）

| 参数 | Electron 桌面端默认 | 服务端 / Docker 推荐（via env） | 环境变量 |
| :--- | :--- | :--- | :--- |
| 执行模式 | `worker-pool` | `worker-pool`（CLI/单测 `in-process`） | `INNO_EXECUTION_MODE` |
| 最大并发 Worker 数 | `3` | `Math.min(cpus, 8)` | `INNO_MAX_WORKERS` |
| 预热空闲 Worker 数 | `1` | `2` | `INNO_WARM_WORKERS` |
| 空闲回收 TTL | `300_000`（5 分钟） | `900_000`（15 分钟） | `INNO_WORKER_IDLE_TTL_MS` |
| 单 Worker 堆上限 | `1024 MB` | 按容器内存配置 | `INNO_WORKER_MAX_OLD_SPACE_MB` |

调度规则：
1. **Per-Session 串行队列 + `quiesceSession`**：每个 `sessionId` 拥有独立 FIFO 队列。删除会话、分支编辑或强制重建前调用 `quiesceSession(sessionId)`，等待在途 turn 结束并阻塞新入队；若操作中止则 `resumeSession(sessionId)` 恢复。
2. **会话亲和复用**：分配 Worker 时优先复用上一次服务同一 `sessionId` 的空闲 Worker（免 `switchSession` 开销）；其次取预热空闲 Worker；再次在未达 `maxWorkers` 时 `fork` 新 Worker；满载时进入等待队列。
3. **崩溃隔离与恢复**：监听 Worker `exit`/`disconnect`；若存在运行中 turn，立即以 `RUNTIME_UNAVAILABLE` 终止该 turn 并推送终端 SSE 事件、清理对应 `pending` 提问/审批；池管理器按需补充预热 Worker。
4. **配置热同步**：`PUT /api/settings/*` 触发 `config:sync` 广播。空闲 Worker 立即 reload；忙碌 Worker 标记 `stale`，在当前 turn 结束后平滑重建或 reload。

### 5.3 共享资源、并发安全与 MCP 取舍

1. **Office UNO（一步到位代理回 Master）**：
   - 给 `createOfficeTools(getWorkspaceDir, unoCaller?)` 注入 `UnoCaller` 接口。
   - Master 保留唯一 `UnoSidecar` 实例；Worker 中 `office_*` 工具通过 `host_rpc: uno.call` 转发到 Master 执行，消除多 `soffice` 进程内存爆炸与 UNO 端口冲突。
2. **L3 SQLite（读写分离 + WAL）**：
   - `src/memory/l3/sqlite-store.ts` 打开连接时强制启用 `PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;`。
   - **写入收敛到 Master**：Worker 侧禁用 `agent_end` 中的 L3 回填写入，改为 Master 收到 `turn:done` 后由单一队列异步触发 `indexSessionFile`，根治多进程 `SQLITE_BUSY`。Worker 仅执行只读召回（或经 `host_rpc: l3.recall` 代理）。
3. **Channel 工具回调**：
   - `send_file_to_channel` 等依赖 `ChannelRegistry` 的工具通过 `host_rpc: channel.*` 转发回 Master 执行。
4. **MCP 策略（MVP 取舍）**：
   - `mcp.enabled` 默认关闭，且 `pi-mcp-adapter` 封装了多源配置合并与认证流程。
   - **Phase 1（MVP）**：允许 Worker 在 `mcp.enabled === true` 时受控加载 `pi-mcp-adapter`，状态快照通过 `host_rpc: mcp_status.report` 上报 Master 聚合给 `GET /api/mcp`，依靠桌面端 `maxWorkers = 3` + 5 分钟空闲回收控资源。
   - **Milestone 4（后续增强）**：按需在 Master 侧实现共享 `McpHub` + Worker 侧 `mcp-proxy` 扩展，直接挂载到既有 `HostRpc` 通道。
5. **多槽 Bridge 与审批缓存**：
   - `QuestionBridge` / `PermissionBridge` 改为 `Map<turnId, TurnBinding>` 与 `Map<id, PendingEntry>`。
   - `allow_session` 审批缓存统一放在 Master 侧维护（按 `sessionId` 或全局作用域），Worker 发起 `bridge:permission_ask` 时 Master 先查缓存命中则直接放行，避免换 Worker 后重复弹窗。
   - 退役 `server/queue-guard.ts` 中为全局单队列打的队头解锁补丁。

### 5.4 Electron 桌面端专项约束（关键避坑）

1. **`ELECTRON_RUN_AS_NODE=1` 透传**：
   - Electron 主进程通过 `ELECTRON_RUN_AS_NODE=1` 拉起 `server.js`（此时 `process.execPath` 指向 Electron 可执行文件）。
   - Master 调用 `fork(workerEntryPath)` 时**必须显式透传 `ELECTRON_RUN_AS_NODE: "1"`**（当 `process.env.ELECTRON_RUN_AS_NODE` 或 `process.versions.electron` 存在时），否则打包版会弹出新的 Electron GUI 窗口。
2. **4.5s 优雅退出窗口与进程树收割**：
   - `electron/main.js` 在 `before-quit` 最多等待后端 **4.5s**。
   - Master 在 `createGracefulShutdownHandler` 中收到 `SIGTERM`/`SIGINT` 后：立即向所有 Worker 发送 `worker:shutdown`（宽限 `2000ms`），超时未退出则对 Worker 及其子进程组发送 `SIGKILL`，确保在 3s 内释放全部子进程，不残留孤儿进程（bash / sandbox / subagent）。
3. **ASAR 打包路径校验**：
   - 确认 `apps/inno-agent/dist/agent/worker-entry.js` 在 Electron ASAR 内可被 `fork` 正常解析（与 `electron/main.js` 加载 `dist/server.js` 一致），并在打包态做真机冒烟验证。

---

## 6. 渐进实施里程碑

每个里程碑均可独立合并、独立通过 `npm run build` 与 `npm test`，并支持通过 `INNO_EXECUTION_MODE=in-process` 秒级回滚。

### Milestone 1：去全局单例与内核瘦身（单进程等价重构）
- **改动范围**：
  - `question-bridge.ts`、`permission-bridge.ts` 升级为 `Map` 多槽路由 + 补齐并发单测。
  - 新增 `plugin-loader.ts`（统一 `jiti` 单例 + 并行/按需加载）；将 `inno-extension.ts` 拆入 `agent/extensions/` 4 个独立扩展。
  - `office-tools.ts` 抽出 `UnoCaller` 注入接口。
  - 将 `pi-runner.ts` 拆为无状态 `session-file-ops.ts` + 实例化的 `PiSessionRuntime`（保留兼容门面）。
  - 新增 `turn-events.ts` 与 `turn-orchestrator.ts`，统一 Web / Channel / Scheduler 编排并瘦身 `routes/chat.ts`。
- **验收标准**：`npm run build` 与全量 `npm test` 100% 通过，对外 HTTP/SSE 与 CLI 行为零回归。

### Milestone 2：多进程 Worker Pool 与 HostRpc 打通
- **改动范围**：
  - 新增 `worker-protocol.ts`、`worker-host-rpc.ts`、`worker-entry.ts`、`worker-pool.ts`、`executor.ts`。
  - 接入 Per-session 队列、`quiesceSession`/`resumeSession`、Warm Pool、空闲回收、崩溃恢复。
  - L3 SQLite 启用 `WAL + busy_timeout`，写索引收敛到 Master `turn:done`。
  - 清理 `server/queue-guard.ts` 全局队头阻塞补丁。
- **验收标准**：
  - 新增多进程集成测试：会话 A 阻塞在 `ask_user_question` 或长工具调用时，会话 B（Web / Channel / Cron）并发完成不受阻塞；
  - 新增故障恢复测试：强杀单个 Worker 仅影响当前 turn，Master 及其他会话正常，后续请求自动拉起新 Worker。

### Milestone 3：Electron 桌面端适配与配置热同步
- **改动范围**：
  - `worker-pool.ts` 补齐 `ELECTRON_RUN_AS_NODE=1` 透传与 2s 级联子进程树收割，接入 `server.ts` 优雅退出链路。
  - 接入 `PUT /api/settings/*` 的 `config:sync` 广播与忙碌 Worker `stale` 平滑重建。
  - 核查 `electron/main.js`、`electron/server-process.js` 与 `package.json` 打包配置，完成 Electron 开发态与打包态真机验证。
- **验收标准**：Electron 启动、多会话并发对话、切换模型/权限设置、退出应用全流程无僵尸进程残留，且关闭耗时 < 3s。

### Milestone 4（后续按需）：Master 共享 `McpHub`
- 当多会话重度使用 MCP 时，在 Master 侧实现 `mcp/mcp-hub.ts`，Worker 侧挂 `extensions/mcp-proxy.ts` 复用既有 `HostRpc` 通道，消除多 Worker 重复拉起 stdio MCP Server 的开销。
