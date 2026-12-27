# Inno Agent

基于 PI SDK 的个人学习 Agent，支持多渠道交互（CLI / Web UI / 飞书 / 微信）、三层记忆系统（L1 学习者画像 + L2 Wiki 知识库 + L3 会话记录及跨对话检索）、定时任务调度、Practice Lab 网页终端。

> 本文档聚焦后端开发与运行细节。项目整体介绍、架构和定位见仓库根目录的 [README.md](../../README.md)。

## 前置条件

- Node.js >= 22.19.0
- 已 `npm install` 并 `npm run build`（在仓库根目录执行）
- `runtime/config/config.json` 已配置（参考 `config.example.json`，至少填好一个 provider 的 `apiKey`）

## 安装

```bash
# 安装依赖（在仓库根目录通过 npm workspaces 统一安装）
npm install
```

## 启动

### 开发模式（推荐）

需要两个终端：

```bash
# 终端 1：启动后端（先编译再运行）
npm run build && npm run server
# 后端监听 http://localhost:3000

# 终端 2：启动前端开发服务器
npm run web:dev
# 前端监听 http://localhost:5173，自动代理 /api 到后端
```

浏览器打开 **http://localhost:5173**

### 开发后重启

如果修改后刷新浏览器没有生效，先停掉旧的前后端进程：

```bash
pkill -f "node dist/server.js"
pkill -f "vite"
```

然后重新启动两个终端：

```bash
# 终端 1：后端
npm run build
npm run server

# 终端 2：前端
npm run web:dev
```

重启规则：

- 修改 `src/server.ts` 或后端 API：需要 `npm run build` 后重启后端。
- 修改 `web/vite.config.ts`：需要重启前端开发服务器。
- 只修改 `web/src/` 下的前端组件或样式：通常 Vite 会热更新，刷新页面即可。
- 上传接口、Wiki API、代理没有生效：优先完整重启前后端。

可以用下面的命令确认服务是否正常：

```bash
curl http://localhost:3000/health
curl http://localhost:5173/api/wiki/pages
```

### 生产模式

```bash
# 并行编译后端与前端（自动产出 web/dist/ 并由后端托管）
npm run build && npm run server
```

浏览器打开 **http://localhost:3000**

### CLI 模式

```bash
npm run build && npm start
```

### 沙箱模式

通过 `--sandbox` 启用 OS 级沙箱（基于 [pi-sandbox](https://github.com/carderne/pi-sandbox)），对 Agent 执行的 bash 命令和文件操作进行权限控制。

前置要求：安装 `ripgrep`（`brew install ripgrep`）。

```bash
# CLI + 沙箱
npm run sandbox -- --home ./runtime --workspace ./workspace

# Server + 沙箱
npm run server:sandbox -- --home ./runtime --workspace ./workspace --port 3000

# 也可以直接传 --sandbox 标志
npm run start -- --sandbox
npm run server -- --sandbox
```

沙箱默认关闭，仅在传 `--sandbox` 时启用。启用后：

- bash 命令通过 `sandbox-exec`（macOS）/ `bubblewrap`（Linux）进行 OS 级隔离
- 文件读写/编辑操作按照策略检查路径权限
- 被拦截时弹出交互式提示，可选择允许本次/本项目/全局

沙箱配置文件：

- 全局：`<configDir>/sandbox.json`（即 `runtime/config/sandbox.json`）
- 项目级：`<workspaceDir>/.pi/sandbox.json`（优先级更高）

配置示例：

```json
{
  "enabled": true,
  "network": {
    "allowedDomains": ["github.com", "*.github.com"]
  },
  "filesystem": {
    "denyRead": ["/Users", "/home"],
    "allowRead": [".", "~/.config"],
    "allowWrite": [".", "/tmp"],
    "denyWrite": [".env", "*.pem", "*.key"]
  }
}
```

## 项目结构

```text
src/                  # 后端 (Node.js ESM)
├── cli.ts            # CLI 入口
├── server.ts         # 进程入口与优雅退出调度
├── server-app.ts     # ServerApp 组合根（Hono HTTP + WS + Bootstrap）
├── runtime.ts        # 运行时路径解析（CLI flag > env > 默认）
├── agent/            # AgentExecutor (in-process / worker-pool)、TurnOrchestrator、extensions/*、工具定义
├── server/           # Hono 路由域（routes/*）、http-app.ts、StateDb 桥接与 sidecar 存储
├── channels/         # 飞书 / 微信 / QQ 渠道与调度投递
├── scheduler/        # 定时任务与延迟执行
├── checkins/         # 今日学习计划与打卡记录
├── mcp/              # MCP 配置与 Master 共享 PiMcpAdapterHub
├── memory/           # L1 学习者画像 + L2 Wiki 知识库 + L3 会话 FTS5 索引
├── office/           # LibreOffice UNO sidecar、Word PDF 预览与系统字体解析
├── terminal/         # Practice Lab WebSocket 终端与运行记录
└── storage/          # file-store.ts（原子 JSON/JSONL）与 state-db.ts（统一 SQLite 状态库）

<skillsDir>/          # 运行时 Skills 目录（默认 ~/.inno-agent/skills/，--home ./runtime 时为 runtime/skills/）

web/                  # 前端 (React 19 + Tailwind 4 + Vite 8)
├── src/
│   ├── api/          # 纯 TS fetch 封装（无框架依赖）
│   ├── stores/       # Zustand v5 状态管理
│   ├── react/        # React 组件（共享原语在 react/ui/index.ts）
│   ├── platform/     # Electron 桌面桥接与分层守卫测试
│   ├── i18n/         # zh-CN / en 国际化词条
│   ├── styles/       # 受 CSS 预算门禁约束的样式分片
│   ├── types/        # 共享类型（含 ChatStreamEvent 协议类型）
│   └── utils/        # 工具函数
└── index.html
```

> 本地并发模式提示：服务端默认走 `INNO_EXECUTION_MODE=in-process` 兼容路径；若需开启多会话并发 Worker Pool，可带 `INNO_EXECUTION_MODE=worker-pool` 启动（Electron 桌面端默认开启）。完整开发约束见 [后端 AGENTS.md](./AGENTS.md) 与 [前端 AGENTS.md](./web/AGENTS.md)。

## API 端点总览

完整 SSE 事件信封、Worker IPC 与交互桥接语义见 [docs/architecture/protocol.md](../../docs/architecture/protocol.md)。以下列出按领域拆分的 HTTP / WebSocket 路由入口（`src/server/routes/`）：

| 域 / 路由文件 | 代表路径 | 说明 |
|------|------|------|
| **探针与诊断** (`http-app.ts`) | `GET /health`、`/healthz`、`/readyz`、`GET /api/diagnostics`、`GET/POST /api/diagnostics/bundle` | 健康/就绪检查、Prometheus 指标与脱敏诊断包导出 |
| **对话与流式** (`chat.ts`, `chat-stream.ts`) | `POST /api/chat`、`/api/chat/stream`、`GET /api/chat/events/:id`、`POST /api/chat/question-response`、`/api/chat/permission-response`、`POST /api/chat/:sessionId/:turnId/{steer,abort}` | 流式/非流式对话、断线重放、提问/审批回调、轮中插话与中止 |
| **随便问问** (`btw.ts`) | `GET/PUT /api/btw/state/:sessionId`、`POST /api/btw/ask`、`/api/btw/ask/stream`、`/api/btw/bring-back` | 无状态侧边问答与显式回写主对话 |
| **会话管理** (`sessions.ts`) | `GET/POST /api/sessions`、`GET/PATCH/DELETE /api/sessions/:id`、`GET /api/sessions/:id/context-usage`、`POST /api/sessions/:id/branch-before-message`、`POST /api/sessions/:id/showcase-export` | 会话 CRUD、上下文用量、分支编辑、标题生成与 Showcase 导出 |
| **工作区与文件** (`workspaces.ts`, `workspace-files.ts`, `workspace-preview.ts`) | `GET/POST /api/workspaces`、`GET /api/workspace/{tree,file,office-preview,pptx-preview,download-folder}`、`PUT /api/workspace/file`、`POST /api/workspace/{upload,create,rename,delete,move}` | 工作区切换/授权、目录树、文件读写上传、Office 预览与目录打包 |
| **L2 Wiki** (`wiki.ts`) | `GET /api/wiki/{pages,page,reviews,graph,stats}`、`PUT/DELETE /api/wiki/page`、`POST /api/l2/raw/upload` | Wiki 页面读写、知识图谱与原始材料上传 |
| **L1 学习者画像** (`learner.ts`) | `GET/PATCH /api/learner/profile`、`POST/PATCH/DELETE /api/learner/profile/goals*`、`PATCH /api/learner/profile/{knowledge,misconceptions}/*`、`GET /api/learner/{state,review-queue,concepts/:id/evidence,prerequisites/:id}`、`POST /api/learner/{evidence,prerequisite-assessment,rebuild}` | 画像、目标、证据状态投影、复习队列、前置门控与误区管理 |
| **技能与预设** (`skills.ts`, `presets.ts`, `commands.ts`) | `GET/POST/PATCH/DELETE /api/skills*`、`GET/POST /api/skill-library*`、`GET /api/presets`、`/api/preset-library`、`GET /api/commands` | 本地/工作区技能管理、Content Hub 发现导入、预设与斜杠命令 |
| **插件、MCP 与设置** (`plugins.ts`, `mcp.ts`, `settings*.ts`, `fonts.ts`) | `GET/PUT /api/plugins*`、`GET/PUT/PATCH/DELETE /api/mcp*`、`GET/PUT/POST/DELETE /api/settings*` | 插件状态/LibreOffice 安装、MCP 服务管理、模型/渠道/主题/字体设置 |
| **调度与打卡** (`jobs.ts`, `checkins.ts`) | `GET/POST/PATCH/DELETE /api/jobs*`、`POST /api/jobs/:id/run{/stream}`、`GET/POST /api/checkins*` | Cron 定时任务、流式执行、应用内提醒与今日打卡 |
| **渠道、练习实验室与搜索** (`channels.ts`, `practice.ts`, `search.ts`, `terminal-ws.ts`) | `GET/POST /api/channels*`、`POST /api/bridge/messages`、`POST /api/terminal/sessions*`、`WS /api/terminal`、`GET /api/runs*`、`GET /api/search` | 飞书/微信/Bridge、WebSocket PTY 终端、运行记录与直读文件检索 |

## 定时任务运行时

后端启动时会加载 `<dataDir>/jobs/jobs.json` 并补齐旧任务的运行状态字段：

- `nextRunAt`：根据 cron 和 timezone 计算的下一次触发时间。
- `lastStatus` / `lastError`：最近一次运行状态。
- `runCount` / `failureCount`：累计执行和失败次数。

每次任务执行都会追加一条 JSONL 记录到 `<dataDir>/jobs/runs.jsonl`，包含 run id、开始/结束时间、耗时、触发来源、错误信息和输出摘要。任务可以由后台 cron 自动触发，也可以通过 `/api/jobs/:id/run` 或 agent 工具 `run_scheduled_job` 手动触发。
