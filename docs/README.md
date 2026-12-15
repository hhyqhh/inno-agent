# InnoAgent Base 文档中心

按读者与用途分类索引，各专题保持单一真源（Single Source of Truth）：

## 入口与全局契约
- [README.md](../README.md) — 底座定位、快速启动、二次开发接入指南与环境变量说明
- [AGENTS.md](../AGENTS.md) — 全局开发硬约束、模块边界与文档规范
- [CLAUDE.md](../CLAUDE.md) — AI 助手精简工作入口、命令速查与路径表
- [DESIGN.md](../DESIGN.md) — 全局 GUI Design System（Tokens、共享控件、动效、术语红线）

## 架构设计（`docs/architecture/`）
- [agent-and-plugins.md](./architecture/agent-and-plugins.md) — PI Extension、Runner、可插拔能力、插件集成（Permissions / Computer Use / Web Access / Smart Compact / Codemode / MCP / Sandbox）与 Office UNO 管线
- [storage-and-memory.md](./architecture/storage-and-memory.md) — 存储层（`file-store`）、可扩展记忆框架与 L3 SQLite 跨会话检索、远程技能库 Content Hub
- [server-and-web.md](./architecture/server-and-web.md) — HTTP 组合根、Workspace、Terminal、React/Store/Vite 插件与日志
- [multi-process-worker-rfc.md](./architecture/multi-process-worker-rfc.md) — 多进程并发内核与编排瘦身设计

## 特性与 UI 规格（`docs/features/`）
- [permissions-and-sandbox.md](./features/permissions-and-sandbox.md) — 三档权限模式与 OS 沙箱配置
- [skill-generator.md](./features/skill-generator.md) — 四模式 Skills 生成器
- [reasoning-effort.md](./features/reasoning-effort.md) — 按模型思考强度配置与兼容性
- [context-usage.md](./features/context-usage.md) — 对话上下文用量统计契约
- [word-editor.md](./features/word-editor.md) — DOCX 原地编辑（EigenPal）与字体解析
- [desktop-workbench.md](./features/desktop-workbench.md) — 桌面工作台外框、窗口缩放、侧栏与超拖全屏
- [workspace-and-office-editors.md](./features/workspace-and-office-editors.md) — 起始页、最近文件、Open With 与 Excel/PPT 保存链路
- [chat.md](./features/chat.md) — 欢迎页、时间线、问卷恢复与模型/工作区选择器

## 部署与发版（`docs/deployment/`）
- [system-dependencies.md](./deployment/system-dependencies.md) — 构建与运行时系统依赖（Node、Python、LibreOffice、原生模块）
- [electron-and-mac-release.md](./deployment/electron-and-mac-release.md) — Electron 桌面运行机制与 macOS 签名公证说明
- [docker-and-ci.md](./deployment/docker-and-ci.md) — Docker 镜像与 GitHub Actions 门禁
