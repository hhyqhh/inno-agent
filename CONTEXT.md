# Inno Agent 领域词汇表（CONTEXT.md）

本文件是仓库内产品概念、运行时实体、记忆层级与界面术语的**单一裁决来源**。代码命名、架构文档与用户可见文案出现术语歧义时，以本表为准（UI 排版与具体中文文案红线另见 [DESIGN.md](./DESIGN.md)）。

---

## 1. 运行时与进程模型

| 规范术语 | 精确含义 | 避免混用 |
| --- | --- | --- |
| **Execution Mode（执行模式）** | 服务端统一采用 `worker-pool` 多进程池（`WorkerPoolExecutor` + `TurnOrchestrator`），提供按会话隔离的并发执行与崩溃恢复（旧 `in-process` 单队列模式已退役） | 把已退役的 `in-process` 单队列当成现行模式 |
| **Master（主控进程）** | 运行 `server-app.ts` 的唯一控制面进程，持有 HTTP/SSE、WebSocket 终端、`StateDb`、`ChannelRegistry`、`CronScheduler`、`PiMcpAdapterHub` 与 `UnoSidecar`；也是所有持久化 Sidecar 与 `state.db` 的唯一写入者 | — |
| **Agent Worker（代理工作进程）** | 由 `WorkerPoolExecutor` 通过 `child_process.fork()` 派生的隔离执行子进程（`worker-entry.ts`），按 `sessionId` 亲和调度并执行 turn 与会话内工具 | 子代理（Subagent）——那是模型工具级概念 |
| **HostRpc** | Worker 通过 IPC 回调 Master 执行宿主机共享资源（`uno`、`channel`、`host_tool`、`mcp`、`config`、`skills`、`l2`、`l3`、`mcp_status`）的唯一代理通道 | 直接在 Worker 重连或直写共享资源 |
| **TurnOrchestrator（轮次编排器）** | Web、IM 渠道与 Cron 调度共用的轮次调度与事件归一化入口（`turn-orchestrator.ts`） | 各路由/渠道各自维护一套编排循环 |
| **StateDb（本地状态库）** | 位于 `<dataDir>/state.db` 的统一 SQLite 数据库（`storage/state-db.ts`），承载 `StreamRegistry` 轮次账本、崩溃恢复记录、`operation_ledger`、会话元数据缓存与工作区访问记录；**不是第四层记忆** | L4 记忆 |
| **Session Reload（会话重载）** | 热刷新配置或技能后等待当前 turn 结算再重建 Worker/运行时上下文（不中断正在运行的轮次） | 进程整重启（Process Restart） |
| **Extension Reload（扩展重载插件）** | 工具注册绑定会话启动基线；在现行 `worker-pool` 模式下，变更 `office-engine`、`computer-use`、`codemode`、`literatureReview` 等扩展配置会经 `markWorkersStale()` 回收空闲/待退役 worker，`/api/plugins` 返回 `activation: "session-reload"` 与 `restartRequired: false`（`mcp.enabled` 经 `McpHub.reload()` 重载） | 假定切换开关无需重建会话即可在已运行回合内生效 |

---

## 2. 三层记忆与学习状态引擎

| 规范术语 | 精确含义 | 避免混用 |
| --- | --- | --- |
| **L1 Learner Profile（学习者画像）** | `<dataDir>/learner/` 下的个人学习目标、概念状态、误区与偏好（`profile.json` + `events.jsonl`）；对学习者开放且可手动纠正 | 聊天摘要 |
| **Learning Evidence（学习证据）** | 由 `record_learning_evidence` 写入的结构化不可变学习事件（区分 `exposure` / `recognition` / `guided_recall` / `free_recall` / `application` / `transfer` / `self_report` / `manual_override`） | 讲解完成即视为掌握 |
| **Learner State Projection（学习状态投影）** | 基于不可变 `events.jsonl` 与时间 `asOf` 推导的当前状态（`mastery`、`retrievability`、`stability_days`、`state_label`），可由事件账本确定性重建 | 模型直写的 `mastery_delta` 分数 |
| **Teaching Entry Gate / Prerequisite Resolver** | 教学前最小前置知识门控（`teaching-entry-gate.ts`、`prerequisite-resolver.ts`）：判断直接讲解、低成本诊断、最短前置补教或误区修复，并在完成后恢复原任务 | 无限上溯学科图谱 |
| **L2 Native Wiki（原生 Wiki 知识库）** | `<dataDir>/l2/` 下人类可读、Agent 可查询的 Markdown 知识库，结合 BM25 与 `graphology` 知识图谱检索，支持显式前置关系边 | 向量黑盒库 |
| **L3 Session Recall（跨对话召回）** | `<dataDir>/l3/` 下基于 Pi 会话 JSONL 构建的 SQLite FTS5 索引与相关性阈值门控召回；在 `worker-pool` 模式下收敛至 Master 于 `turn:done` 后写入 | 实时 UI 全文检索（`/api/search` 直接读源文件） |

---

## 3. 工作区、技能、插件与扩展

| 规范术语 | 精确含义 | 避免混用 |
| --- | --- | --- |
| **Workspace（工作区）** | 由 `WorkspaceRegistry` 管理的目录实体（含 `Temp Workspace` 临时工作区与只读关联的 `Linked Workspace`），是 Agent 文件操作与命令执行的默认边界 | 仅指当前进程 CWD |
| **Preset（预设工作区）** | 从内置或 Content Hub 实例化出的开箱即用学习工作区模板（含 `preset.json`、`agent.md` 与可选 `.skills/`） | 全局 Skill |
| **Global Skill（全局技能）** | 位于 `<skillsDir>/<name>/SKILL.md` 的跨工作区共享技能 | 工作区私有技能 |
| **Workspace Skill（工作区技能）** | 位于 `<workspace>/.skills/<name>/SKILL.md` 的工作区专属技能，随每轮 `before_agent_start` 动态注入 | `agent.md`（工作区背景与偏好，非技能包） |
| **Content Hub（内容中心）** | 远程技能库与预设分发源，支持 `github` 与自托管 `bundle`（`scripts/content-hub-server/`）两种传输 | 插件市场 |
| **Bundled Plugin（捆绑扩展插件）** | 随后端内置分发并在运行时加载的上游扩展插件：已编译产物插件（`pi-smart-compact`、`pi-web-access`、`pi-subagents`）走原生 ESM 加载，其余 TS-only 插件（`@juicesharp/rpiv-todo`、`@gotgenes/pi-permission-system`、`@injaneity/pi-computer-use`、`pi-mcp-adapter`、`pi-sandbox`、`pi-literature-review`）经 `jiti` 加载 | 核心内置工具（`defineInnoTool`） |
| **Generative UI（生成式卡片）** | 模型在 Markdown 正文中输出的 `openui-lang` 围栏程序，由 Web 端使用 `@openuidev/intelligent-ui-library`（经 `ThemeProvider` 对齐 `--inno-*` 变量）渲染为可交互卡片；受 `plugins.generativeUi.enabled` 与 `origin === "web"` 双重门控（对所有模型通用，插件开启时提示兼容性与 Token 开销），且高权限组件（`HtmlView` / `Image`+`YouTube` / `Form`）默认关闭按需开启 | Artifact（泛指的围栏预览壳）、Mermaid/ECharts 等静态图表围栏 |
| **Plugin Readiness（插件就绪）** | 插件在当前执行模式、配置基线与宿主环境（如系统依赖/权限授权）下真正可被当前会话调用 | `enabled: true`（仅表示配置开关已开） |

---

## 4. 权限、沙箱与交互语义

| 规范术语 | 精确含义 | 避免混用 |
| --- | --- | --- |
| **Permission Layer（权限层）** | `pi-permission-system` + `PermissionBridge` 策略网关（`default` / `auto` / `yolo` 三档），控制调用前是否弹出审批卡片；无头场景对 `ask` 采取 fail-closed 拒绝 | OS 沙箱 |
| **OS Sandbox（沙箱层）** | `--sandbox` 启用的内核级文件系统与网络隔离（macOS `sandbox-exec` / Linux `bubblewrap` + Node 层路径策略），审批通过不能绕过沙箱边界 | 权限模式 |
| **Steer（轮中插话）** | 向正在运行中的 turn 注入中途引导指令（`POST /api/chat/:sessionId/:turnId/steer`），区别于新建下一轮排队消息 | 覆写分支 |
| **BTW（随便问问）** | 基于最近会话摘要的无状态侧边问答（`/api/btw/*`），不污染主会话 JSONL 上下文；仅用户显式触发 `bring-back` 时才作为助手通知回写主对话 | 主对话分叉 |
| **Conversation Branch（对话分支编辑）** | `branch-before-message` 在指定用户消息前分叉会话树并重新生成，旧分支留在 JSONL 树中但脱离当前活动上下文 | 物理删除历史 |
| **Preview / Editor / Save Backup** | 工作区文件的只读预览（`@silurus/ooxml` / LibreOffice PDF / PPTX SVG）、原地编辑器（`WordEditor` / `XlsxEditor` / `PptxEditor`）以及生成 `原名 - 备份.*` 副本的「保存备份」 | 覆盖式自动另存 |
