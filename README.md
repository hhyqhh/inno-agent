# InnoAgent Base (`innoagent-base`)

面向**智能教育场景**的可扩展 AI Agent 前后端开发底座（Web + Electron 桌面端 + CLI），基于 [PI SDK](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) 构建且不修改 SDK 内核。

> 本项目基于 [Inno Agent (`hhyqhh/inno-agent`)](https://github.com/hhyqhh/inno-agent) 裁剪提炼为通用 Agent 底座，去除了面向个人/特定场景的业务模块（IM 渠道、定时任务、L1/L2 学习记忆、文献综述等），完整保留通用前后端核心基础设施与可扩展装配边界。

`innoagent-base` 沉淀了通用 Agent 应用中高频复用的工程基础设施（流式 Markdown 渲染、SSE 对话与任务追踪、多模型路由、Office/文档读写与预览、工作区文件与内置终端、Skills/MCP 扩展、权限确认与交互式问卷）。

---

## 核心能力（开箱即用）

- **流式对话与富文本渲染**
  - 基于 SSE 的完整多轮对话链路：思考过程（Thinking）、工具执行 Trace 时间线、消息队列与打断（Steer/Abort）、会话分支编辑与重发、`/btw` 旁白追问。
  - 成熟的流式 Markdown 渲染：代码高亮、KaTeX 数学公式、Mermaid 流程图、ECharts 图表、SVG 及 HTML 产物预览。
  - 交互式 Agent 协作组件：`ask_user_question` 结构化问卷弹窗、工具权限审批弹窗（`default` / `auto` / `yolo` 三档策略）。
- **多模型与上下文管理**
  - 支持任意 OpenAI-compatible（`openai-completions` / `openai-responses`）与 Anthropic（`anthropic-messages`）接口，支持 UI 实时切换模型与思考强度（Reasoning Effort）。
  - 内置 Smart Compact 自动/手动（`/compact-now`）上下文压缩与上下文用量统计。
- **Office 与文档能力**
  - 内置 Word（DOCX 原地编辑）、Excel（IronCalc）、PPT（PPTist）在线预览与编辑。
  - 集成 LibreOffice UNO 引擎托管安装与 `office_*` 工具链（文档创建、结构大纲读取、原子编辑、排版渲染检查）、文档解析（`parse_document`）及 OCR（`ocr_image`）。
- **工作区与内置终端**
  - 多工作区隔离、文件树浏览、拖拽上传与关联工作区只读引用。
  - 基于 `node-pty` + `xterm.js` 的工作区内置终端（WebSocket PTY）与运行记录追踪（`/api/terminal`、`/api/runs`）。
- **Skills、MCP 与插件体系**
  - 支持全局 Skills 管理（远程技能库拉取/导入、本地上传、开关、编辑）、工作区 `agent.md` + `.skills/` 定制、以及 `/skill-create` 技能生成工作流；远程技能仓库默认对接 GitHub Hub，可在「设置 → 外部集成」切换为私有仓库或自托管内容源（`scripts/content-hub-server/`）。
  - 内置 MCP（Model Context Protocol）管理页（支持 stdio / HTTP 配置）与插件管理页（Office 引擎、Codemode、Computer Use、Web Access 等）。
- **通用记忆扩展框架（含 L3 跨会话检索）**
  - 提供解耦的 `AgentCapabilityFactory` 扩展接口，默认内置基于 SQLite 的 **L3 跨会话检索**（`/recall` 与自动召回）。
  - 预留清晰扩展槽位，方便各业务团队按需接入自定义 L1 用户/师生画像或 L2 领域知识库。
- **Web + Electron 双端形态**
  - React 19 + Tailwind CSS 4 + Vite 前端工程与亮/暗双主题设计系统（见 [DESIGN.md](./DESIGN.md)）。
  - 内置 Electron 桌面端壳（macOS / Windows 打包脚本、原生窗口栏与搜索窗）。

---

## 快速开始

### 前置条件

- **Node.js >= 22.19.0**（使用内置 `node:sqlite`）
- （可选）**Python 3**：用于 PPTX 预览转换
- （可选）**LibreOffice**：用于高保真 Word/PPT 渲染及 `office_*` 后端编辑，也可在应用内「插件」页一键托管安装

### 1. 安装依赖

```bash
npm install
```

### 2. 初始化本地配置

```bash
mkdir -p runtime/config runtime/data runtime/skills workspace
cp config.example.json runtime/config/config.json
```

编辑 `runtime/config/config.json`，填入可用的模型 `providers` 与 `apiKey`（也可启动后在界面「设置 → 模型」中配置）。

### 3. 启动开发环境

**方式一：一键脚本（推荐）**

```bash
bash restart-dev.sh
```

**方式二：前后端分终端启动**

```bash
# 终端 1：构建并启动后端服务（默认 :3000）
npm run build
npm run dev:server -- --home ./runtime --workspace ./workspace --port 3000

# 终端 2：启动前端 Vite 开发服（默认 :5173，自动代理 /api -> :3000）
npm run web:dev
```

浏览器访问 **http://localhost:5173**。

### 4. 运行 Electron 桌面端

```bash
npm run build
npm run electron
```

---

## 仓库结构

```text
.
├── apps/
│   └── inno-agent/              # 后端包 (name: innoagent-base)
│       ├── src/
│       │   ├── agent/           # PI SDK 编排、工具装配、插件加载、多进程 Worker 池
│       │   ├── bootstrap/       # AgentCapabilityFactory 默认装配入口（二次开发核心扩展点）
│       │   ├── chat/            # SSE 流式映射与流注册表
│       │   ├── mcp/             # MCP Hub 与配置管理
│       │   ├── memory/l3/       # L3 SQLite 跨会话记忆检索
│       │   ├── office/          # LibreOffice UNO 引擎与文档渲染管线
│       │   ├── server/          # HTTP 框架、路由分发 (route-dispatch.ts) 与路由域 (routes/)
│       │   ├── shared/          # 前后端共享类型、会话解析与斜杠命令
│       │   ├── skill-generator/ # 技能生成工具
│       │   ├── storage/         # 统一 JSON/JSONL/SQLite 存储层 (file-store.ts, state-db.ts)
│       │   ├── terminal/        # PTY 终端会话与运行记录管理
│       │   ├── utils/           # 路径安全、日志脱敏、子进程环境隔离
│       │   ├── workspace/       # 多工作区注册表与文件操作
│       │   ├── runtime.ts       # 运行时路径与环境变量单一真源
│       │   ├── config.ts        # 配置加载、归一化与持久化
│       │   ├── server.ts        # HTTP/WS 服务入口
│       │   └── cli.ts           # CLI TUI 入口
│       └── web/                 # 前端包 (name: innoagent-base-web)
│           └── src/
│               ├── api/         # HTTP/SSE 客户端封装
│               ├── stores/      # 轻量状态管理（app/chat/sessions/workspace/settings/skills/mcp/plugins）
│               ├── react/       # React 19 页面与业务组件
│               │   ├── ui/      # 共享设计系统控件（统一从 react/ui/index.ts 导入）
│               │   ├── chat/    # 对话流、输入框、Trace、Markdown 渲染
│               │   ├── sidebar/ # 侧边栏导航（对话 / 工作区 / Skills / 插件 / 设置）
│               │   ├── office/  # Word / Excel / PPT 预览与编辑
│               │   ├── terminal/# 内置终端与运行记录面板
│               │   └── settings/# 设置弹窗（常规 / 模型 / 记忆 / 集成 / MCP / 实验室 / 关于）
│               └── i18n/        # 中英文国际化文案
├── electron/                    # Electron 桌面壳
├── scripts/                     # 构建、LibreOffice/PPTist 准备与桌面打包脚本
├── docs/                        # 架构设计、UI 规范与部署专题文档
├── config.example.json          # 配置模板
├── .env.example                 # 环境变量模板
├── DESIGN.md                    # 全局 GUI 设计规范
└── AGENTS.md                    # 开发约束与模块边界说明
```

---

## 二次开发指南

各业务方向基于 `innoagent-base` 开发自己的智能教育 Agent 时，推荐沿着以下扩展点进行，尽量保持与底座核心解耦：

### 1. 零代码快速定制（工作区级）
在任意工作区根目录放置 `agent.md`（领域系统提示词）和 `.skills/<skill-name>/SKILL.md`（领域工作流技能），底座会在每轮对话自动注入上下文并挂载私有技能；也可以通过 `/skill-create` 对话生成技能（详见 [docs/features/skill-generator.md](./docs/features/skill-generator.md)）。

### 2. 注册自定义 Agent 工具、记忆层与动态 Prompt（后端）
- **能力注入入口**：修改 [apps/inno-agent/src/bootstrap/default-capabilities.ts](./apps/inno-agent/src/bootstrap/default-capabilities.ts)（实现 [AgentCapabilityFactory](./apps/inno-agent/src/agent/capabilities.ts)）：
  - `tools`：注册业务领域工具（如题库检索、学情分析、作业批改、自定义 L1/L2 记忆读写工具）。
  - `getSystemContextSections()`：每轮动态拼入系统上下文（如当前学生/教师画像、课程大纲）。
  - `getTurnRecallSections(input)`：按本轮输入动态召回关联知识片段。
  - `onAgentEnd(sessionId)`：每轮对话结束后的异步后处理钩子（如状态更新、增量索引）。
- **基础系统提示词**：调整 [apps/inno-agent/src/agent/system-prompt.ts](./apps/inno-agent/src/agent/system-prompt.ts)。
- **内置斜杠命令**：在 [apps/inno-agent/src/shared/inno-slash-commands.ts](./apps/inno-agent/src/shared/inno-slash-commands.ts) 注册自定义 `/command`。

### 3. 新增后端 HTTP 路由
1. 在 `apps/inno-agent/src/server/routes/` 新建路由处理模块（遵守 [AGENTS.md](./AGENTS.md) 中的异步 I/O 与路径安全约束）。
2. 在 [apps/inno-agent/src/server/route-dispatch.ts](./apps/inno-agent/src/server/route-dispatch.ts) 的 `RouteHandlers` 与 `ROUTE_SPECS` 中声明前缀及是否依赖 Agent 就绪。
3. 在 [apps/inno-agent/src/server-app.ts](./apps/inno-agent/src/server-app.ts) 接入该路由处理器。

### 4. 新增前端页面与侧边栏入口
1. 在 [apps/inno-agent/web/src/stores/app-store.ts](./apps/inno-agent/web/src/stores/app-store.ts) 的 `AppPage` 与 `VALID_PAGES` 中加入新页面 ID。
2. 在 [apps/inno-agent/web/src/react/FeaturePage.tsx](./apps/inno-agent/web/src/react/FeaturePage.tsx) 与 [page-prefetch.ts](./apps/inno-agent/web/src/react/page-prefetch.ts) 注册懒加载页面。
3. 在 [SidebarRail.tsx](./apps/inno-agent/web/src/react/sidebar/SidebarRail.tsx) 和 [SessionSidebar.tsx](./apps/inno-agent/web/src/react/SessionSidebar.tsx) 添加导航入口。
4. UI 样式请遵循 [DESIGN.md](./DESIGN.md)，复用 `apps/inno-agent/web/src/react/ui/index.ts` 中的基础控件与语义 CSS 变量。

---

## 运行时路径与环境变量

运行时路径统一由 [apps/inno-agent/src/runtime.ts](./apps/inno-agent/src/runtime.ts) 解析，优先级为：**CLI 参数 > 环境变量 > 默认目录 `~/.innoagent-base`**。

| CLI 参数 | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `--home` | `INNOAGENT_BASE_HOME` | `~/.innoagent-base` | 运行时根目录 |
| `--config-dir` | `INNOAGENT_BASE_CONFIG_DIR` | `<home>/config` | 配置目录（`config.json`、`mcp-adapter.json` 等） |
| `--config` | `INNOAGENT_BASE_CONFIG_FILE` | `<configDir>/config.json` | 主配置文件路径 |
| `--data` / `--data-dir` | `INNOAGENT_BASE_DATA_DIR` | `<home>/data` | 数据目录（`sessions/`、`l3/`、`runs/`、`log/` 等） |
| `--skills` / `--skills-dir` | `INNOAGENT_BASE_SKILLS_DIR` | `<home>/skills` | 全局 Skills 目录 |
| `--workspace` / `--workspace-dir` | `INNOAGENT_BASE_WORKSPACE_DIR` | 当前工作目录 | 默认工作区目录 |
| `--host` | `INNOAGENT_BASE_HOST` | `127.0.0.1` | HTTP 服务监听地址 |
| `--port` | `INNOAGENT_BASE_PORT` | `3000` | HTTP 服务端口 |
| `--eager` / `--no-eager` | `INNOAGENT_BASE_EAGER_BOOT` | `false`（桌面端 `1`） | 是否启动时即刻初始化运行时 |
| - | `INNOAGENT_BASE_API_TOKEN` | 空 | 非回环地址部署时的 Bearer Token 鉴权密钥 |
| - | `INNOAGENT_BASE_EXECUTION_MODE` | `in-process` | 执行模式：`in-process` 或 `worker-pool` |
| - | `INNOAGENT_BASE_LIBREOFFICE_PATH` | 自动探测 | 自定义 LibreOffice (`soffice`) 路径 |
| - | `INNOAGENT_BASE_PRECOMPRESS` | `0` | 设为 `1` 时构建前端同步生成 `.br`/`.gz` 预压缩产物 |

更多环境变量示例见 [.env.example](./.env.example)。

---

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run build` | 并行构建后端 TypeScript 与前端 Vite 产物 |
| `npm test` | 运行全量 Vitest 测试（Node 后端 + jsdom 前端） |
| `npm run lint` | 运行 Biome 静态检查 |
| `npm run dev:server` | 启动后端服务（默认 `:3000`） |
| `npm run web:dev` | 启动前端 Vite 开发服（默认 `:5173`） |
| `bash restart-dev.sh` | 一键构建并重启本地前后端开发环境 |
| `npm run start` | 启动 CLI TUI 模式 |
| `npm run electron` | 本地启动 Electron 桌面端 |
| `npm run electron:build` | 打包 macOS 桌面端安装包 |
| `npm run electron:build:win` | 打包 Windows 桌面端安装包 |

---

## 进阶文档

- [AGENTS.md](./AGENTS.md) — 工程硬约束、模块依赖边界与日志规范
- [DESIGN.md](./DESIGN.md) — GUI 设计系统与主题规范
- [docs/README.md](./docs/README.md) — 架构设计、功能规格与部署文档总索引
