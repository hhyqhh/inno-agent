# 运行时通信与交互协议（Protocol）

> 本文档是 Inno Agent 前后端流式对话、断线重放、交互桥梁（提问/审批）及 Master ↔ Agent Worker IPC 协议的**单一真源**。接口结构体与校验规则以代码中的 `apps/inno-agent/src/server/route-schemas.ts`、`apps/inno-agent/src/agent/worker-protocol.ts` 和 `apps/inno-agent/web/src/types/chat.ts` 为最终依据。

---

## 1. HTTP 边界、安全与探测端点

由 `apps/inno-agent/src/server/http-app.ts`（`createHttpApp`）统一装配：

1. **无鉴权存活探针**：`GET /health`、`GET /healthz`（绕过 Host/Origin 校验，限 GET）；当桌面端传入 `INNO_DESKTOP_BOOT_NONCE` 时，`/health` 仅在携带合法 `Authorization: Bearer` 凭据时回显 `bootNonce`，用于防止本机端口抢占。
2. **Host/Origin DNS 重绑定守卫**：`createSecurityGuard` 拦截非法 Host / Origin（其余所有路由均经过）。
3. **无 Token 就绪与状态探针**：`GET /readyz`（`?strict=1` 校验 `agentReady`）、`GET /api/health`。
4. **认证与方法门禁（`/api/*`）**：
   - `createApiTokenGuard` 校验 `INNO_API_TOKEN`（默认要求 `Authorization: Bearer`；query `?token=` 仅限 `GET`/`HEAD` 且命中 SSE/WS/raw/download 白名单端点；桌面端由 `electron/server-process.js` 为每次启动生成随机回环密钥）；
     浏览器原生终端连接使用 `/api/terminal/sessions/:id/ws`，安装进度使用 `/api/plugins/office-engine/install/stream`，子代理事件使用 `/api/subagents/:sessionId/stream`。这些具体路径接受查询令牌，普通 REST 请求和写操作仍需认证头。Electron 只为可信主框架的回环 HTTP、WS 请求注入认证头。
   - `apiHeadMethodGuard` 仅放行 `HEAD` 至 `/api/workspace/raw`、`/api/workspace/download-folder`、`/api/workspace/word-preview`，其余 `HEAD` 返回 `404`。
5. **诊断端点（即使启动未完成也可达）**：
   - `GET /api/diagnostics`（支持 `?format=prometheus`）；
   - `GET/POST /api/diagnostics/bundle`（导出脱敏日志、诊断快照与可选客户端日志）。
6. **高流量写校验**：统一使用 `@earendil-works/pi-schema`（`apps/inno-agent/src/server/route-schemas.ts` 的 `openObj`）。
7. **工作区私有技能 CRUD（`apps/inno-agent/src/server/routes/workspace-private-skills.ts`）**：
   - `GET /api/workspace/skills?workspaceId=`：返回 `<workspace>/.skills/` 下的结构化技能列表（`key / displayName / description / icon / format / path / updatedAt`，兼容 `<key>/SKILL.md` 与存量单文件 `<key>.md`）；
   - `POST /api/workspace/skills`：新建 `.skills/<key>/SKILL.md`（key 限定 `/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/`）；
   - `PATCH /api/workspace/skills/:key`：更新元信息、8 款预设图标或改 key（存量单文件编辑后自动规范为 `<key>/SKILL.md`）；
   - `GET /api/workspace/skills/:key/content?workspaceId=` / `PUT /api/workspace/skills/:key/content`：读取 `SKILL.md` 原文与目录树、保存完整 `SKILL.md` 内容（单文件自动规范为 `<key>/SKILL.md`）；
   - `DELETE /api/workspace/skills/:key?workspaceId=`：安全删除对应私有技能目录或单文件；变更均触发 `scheduleSkillsReload()`。

---

### 可选请求体与参数错误

- `POST /api/plugins/office-engine/check`、`POST /api/sessions` 和 `POST /api/sessions/:id/showcase-export` 接受 JSON 对象。没有选项时可以省略请求体或发送 `{}`。显式发送 `null`、数组、字符串、数字或布尔值会返回 `400`，不会触发引擎检查、会话创建或案例导出。为兼容旧客户端，这三个接口仍把无法解析的 JSON 视为空选项。请求体超限返回 `413` 并关闭连接。
- `POST /api/settings/model` 缺少提供方或模型 ID 时返回 `400`。配置中找不到对应模型时返回 `404`，保留当前模型和默认配置。
- `POST /api/workspace/rename` 的源路径或目标路径解析为工作区根目录时返回 `400`，不会创建目标父目录。

### 文件保存与冲突处理

- `GET /api/workspace/file` 的文本响应和 `GET /api/wiki/page` 返回原始内容的 SHA-256 摘要 `contentHash`。保存时将打开文件时的摘要作为 `expectedContentHash` 提交。版本不匹配返回 `409 FILE_CHANGED`，编辑器保留草稿。
- `PUT /api/workspace/file` 的 JSON 请求必须且只能提供字符串 `content` 或 `contentBase64` 之一。显式 `content: ""` 表示清空文件。二进制流仍使用 `application/octet-stream`。仅提供 `expectedUpdatedAt` 时校验修改时间，摘要优先。成功响应携带新摘要，`createOnly` 碰到同名文件时返回 `409 FILE_EXISTS`。
- `PUT /api/wiki/page` 接受可选的 `expectedContentHash`，带摘要保存成功后返回新摘要。两类端点继续支持旧客户端省略版本条件，此时无法检测打开后、提交前发生的编辑。

## 2. 对话流式主链路与断线重放

### 2.1 提交与订阅

| 端点 | 用途 | 关键语义 |
| --- | --- | --- |
| `POST /api/chat/stream` | 发起一轮流式对话或 `/compact-now` | 必填 `prompt`、`sessionId`、`clientRequestId`；若该会话已有活跃 turn 返回 `409` |
| `POST /api/jobs/:id/run/stream` | 手动流式执行定时 Agent 任务 | 复用同一 `TurnOrchestrator` + `StreamRegistry` 流契约（`stream_state` 起步、互动策略 `interactive`）；拒绝提醒类任务（`400`），断线重连走 `GET /api/chat/events/:id`，中止走 `POST /api/chat/:sessionId/:turnId/abort`，并在 `executeJob()` 结算后关闭 SSE |
| `GET /api/chat/events/:id` | 订阅或断线重连 SSE 流 | 查询参数 `turnId` 与非负整数 `after`；按 `after` 重放 `StreamRegistry` 内存环形历史并接续实时推送，在 `done` / `error` / `aborted` 后结束连接 |
| `POST /api/chat` | 非流式同步问答 | 无头调用；遇到 `ask` 权限或提问卡按 fail-closed 策略处理 |

长轮次会合并历史中的连续增量。若 `after` 落在一个仍保留的合并块中，服务端只重放其未消费的文本、思考内容或工具参数，沿用块末尾的 `eventId`。内存历史仍有容量和保留时间上限。

### 2.2 `StreamEventEnvelope` 与 `ChatStreamEvent`

每条 SSE 事件均包裹为 `StreamEventEnvelope`：

```text
{ eventId, sessionId, turnId, clientRequestId, traceId, occurredAt, event }
```

其中 `event.type` 由 `pi-sse-mapper.ts`（`piEventToSseEvent`）与 `TurnOrchestrator` 归一化产生：

- **队列与状态**：`stream_state`（`queued` | `running`）
- **生成流**：`text_start` / `text_delta` / `text_end`、`thinking_start` / `thinking_delta` / `thinking_end`
- **工具参数流**：`tool_call_start` / `tool_call_delta` / `tool_call_end`
- **工具执行**：`tool_start` / `tool_update` / `tool_end`（输出经 `sanitizeDisplayToolResult` 处理）
- **工作区与技能**：`workspace_change`（`created` / `modified` / `deleted`）、`skill_loaded`、`skill_invoked`
- **交互桥梁**：`question`、`question_resolved`、`permission_request`、`permission_resolved`
- **轮中控制与系统过程**：`turn_steered`、`turn_steer_cancelled`、`system_event`（模型流中非终态错误不直接发 `error`，仅在最终 `finishTurn()` 时终止）
- **终态事件（关闭 SSE）**：`done`（含 `persisted: true`、`finalMessageCount`、`finalSessionRevision`）、`error`、`aborted`

> **Showcase 兼容契约**：`apps/showcase` 直接复用 `apps/inno-agent/web/src` 的真实前端组件与 store，并通过 mock SSE 产出同构 `ChatStreamEvent`。修改上述事件字段或 `ChatMessage` / `ChatToolRecord` 结构属于跨端破坏性变更，必须同步更新 `apps/showcase`。

### 2.3 轮中操作与崩溃恢复

- **Steer / Abort**：`POST /api/chat/:sessionId/:turnId/steer`、`DELETE /api/chat/:sessionId/:turnId/steer/:steerId`、`POST /api/chat/:sessionId/:turnId/abort`、`POST /api/chat/abort`（手动定时任务与普通对话共用同一 `turnId` 中止路径；旧 `POST /api/jobs/run/stop` 已下线）。
- **状态与排队查询**：`GET /api/chat/queue`、`GET /api/chat/status/:sessionId`。
- **重启恢复**：`StateDb`（`state.db`）通过 `TurnLedgerAdapter` 记录 turn 生命周期；服务重启执行 `recoverInterruptedTurns()` 将未结算 turn 标为 `interrupted`，并在历史会话中恢复待回答卡片（冷启动恢复卡片通过重新提交新 turn 消费持久化状态）。

### 2.4 OpenUI tool results

`render_openui` 复用现有工具事件。前端按 `toolCallId` 聚合 `tool_call_delta.argsDelta`，从参数 `code` 生成只读预览。`tool_call_end` 与 `tool_start` 仍是草稿阶段。只有成功的 `tool_end` 携带 `result.details.ok === true` 和非空的 `result.details.code` 时，才启用卡片交互。拒绝时返回 `ok: false` 和错误分类，模型从 `result.content` 读取简短诊断。中断、缺少结果或校验失败都不会把参数直接当作最终程序。

事件回放沿用同一逻辑。没有事件记录时，`parseSessionContent` 从 PI 的 `toolResult.details` 还原程序，按 `contentOffset` 放回正文。为避免 `StreamRegistry` 裁剪结果，提交时对 JSON 转义后的程序预留元数据空间，过大的卡片会收到精简提示。参见[生成式卡片](../features/generative-ui.md)。

---

## 3. 提问与权限多槽桥梁

`QuestionBridge`（`question-bridge.ts`）与 `PermissionBridge`（`permission-bridge.ts`）：

- **多槽并发**：统一传入 `concurrent: true`，以 `Map<turnId, TurnBinding>` 与 `Map<id, Pending>` 支持多会话并发挂起。
- **应答端点**：`POST /api/chat/question-response` 与 `POST /api/chat/permission-response` 校验 `sessionId`、`turnId` 与 `questionId`/`requestId` 归属。
- **权限决策策略（Fail-Closed）**：
  - 决策枚举：`allow_once` | `allow_session` | `deny`；
  - 缺少绑定 turn、超时或取消一律返回 `deny`（附带可供 Agent 自我纠正的说明）；
  - `allow_session` 仅在 Master 进程内存中按 `(sessionId, surface, value)` 缓存，重启后重新询问；跨重启幂等记录落 `state.db` 的 `operation_ledger`（`PermissionBridgePersistence` / `QuestionBridgePersistence`）。

---

## 4. Master ↔ Agent Worker IPC 协议

Master（`WorkerPoolExecutor`）与子进程（`worker-entry.ts`）通过 Node `child_process.fork()` 原生 IPC 通道交换强类型标签联合消息（`worker-protocol.ts`）：

| 方向 | 消息类型 | 职责 |
| --- | --- | --- |
| **Master → Worker** | `worker:init` | 注入 `workerId`、`config`、`paths`、`sandbox`、`disableLocalMcp` 及 Master 托管的 `remoteTools` / `mcpTools` 描述符 |
| **Master → Worker** | `turn:run` | 执行 `mode: "prompt" \| "compact"`，携带 `turnId`、`sessionId`、`sessionPath`、`workspaceSnapshot`、`targetModel`、`logContext` |
| **Master → Worker** | `turn:abort` / `turn:steer` / `turn:cancel_steer` | 中止当前运行或投递/撤销轮中 steer |
| **Master → Worker** | `session:op` | 阻塞/按需操作活跃会话：`branch`、`append_notification`、`persist_pending`、`persist_cancelled`、`reload`、`context_usage` |
| **Master → Worker** | `bridge:question_response` / `bridge:permission_response` | 将 UI 应答回传阻塞中的 Worker 工具调用 |
| **Master → Worker** | `subagent:rpc` | 向托管对应会话的 Worker 代理 `pi-subagents` 受控 RPC（`ping` / `status` / `steer` / `interrupt` / `stop` / `cost`；禁 `spawn` / `manage`） |
| **Master → Worker** | `config:sync` / `host_rpc:result` / `worker:shutdown` | 广播最新配置（更新模型/代理/LibreOffice 路径；扩展注册类配置变更则由 Master `markWorkersStale()` 淘汰空闲 worker 并标记忙碌 worker 为 `stale`，下个会话自动生效）、回传 HostRpc 结果、优雅退出信号 |
| **Worker → Master** | `worker:ready` / `worker:fatal` | 报告子进程就绪耗时或不可恢复异常 |
| **Worker → Master** | `turn:event` / `turn:done` | 转发归一化事件；流式 `turn:event` 可附带节流后的内存 `contextUsage` 快照，`turn:done` 附带 `status`、`ProtocolErrorCode` 与最终 `contextUsage` 快照 |
| **Worker → Master** | `turn:steer_result` / `turn:cancel_steer_result` / `session:op_result` / `config:sync_result` | 返回异步控制及带 `reqId` 的 `config:sync`（`ok` / `error`）操作结果 |
| **Worker → Master** | `subagent:rpc_result` / `subagent:event` | 返回经路径脱敏与 64 KB 裁剪的 `subagent:rpc` 结果及轻量生命周期提示（`async_started` / `child_status` / `async_complete` / `process_terminal` / `foreground_lifecycle`） |
| **Worker → Master** | `bridge:question_ask` / `bridge:permission_ask` | 请求 Master 向对应 `(sessionId, turnId)` 推送提问或审批卡片 |
| **Worker → Master** | `host_rpc:call` | 代理调用 Master 共享服务：`uno`、`channel`、`host_tool`、`mcp`、`config`、`skills`（含 `extractSessionTrace`）、`l2`（`search` / `indexPageByPath` / `reconcile`）、`l3`（`recall` / `searchLexical`）、`mcp_status` |

### 并发与生命周期约定

- **同会话串行、跨会话并发**：每个 `sessionId` 拥有独立 FIFO 队列；删除会话、分支编辑前先执行 `quiesceSession(sessionId)` 排空在途轮次，结束后再 `resumeSession(sessionId)`。
- **协议扩展纪律**：新增 Master ↔ Worker 跨进程能力优先通过通用 `host_rpc:call` 通道接入，避免持续扩张顶层 `MasterToWorkerMessage` / `WorkerToMasterMessage` 判别联合。
- **Electron 停机预算**：`INNO_DESKTOP=1` 时，`electron/server-process.js` 退出强杀上限为 `4.5s`；Master 分层预留 `serverCloseTimeoutMs = 1.5s`、`exitDeadlineMs = 2.2s`、Worker 宽限 `1.2s`，并在 `fork` 时透传 `ELECTRON_RUN_AS_NODE=1`。

---

## 5. IM 渠道事件投影

`turn-events.ts` 中的 `piEventToChannelStreamEvent` 将原始 PI 事件投影为更窄的渠道流式事件，供 Feishu / WeChat / QQ 的 `PersonalChannelDispatcher` 消费：

- `text_delta`、`thinking_delta`、`tool_start`、`tool_end`（截断摘要）、`error`。
- IM 渠道与 Cron 定时任务在无头模式下不弹出交互审批卡片，命中 `ask` 规则直接拒绝。
