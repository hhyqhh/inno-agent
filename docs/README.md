# Inno Agent 文档中心

按读者与用途分类索引，各专题保持单一真源（Single Source of Truth）：

## 入口与全局契约
- [README.md](../README.md) / [README.zh-CN.md](../README.zh-CN.md) — 项目概览、特性介绍与快速运行
- [QUICKSTART.md](../QUICKSTART.md) — 5 分钟本地部署指南
- [AGENTS.md](../AGENTS.md) — 全局开发硬约束、模块边界与文档规范
- [CLAUDE.md](../CLAUDE.md) — AI 助手精简工作入口、命令速查与路径表
- [DESIGN.md](../DESIGN.md) — 全局 GUI Design System（Tokens、共享控件、动效、术语红线）

## 架构设计（`docs/architecture/`）
- [agent-and-plugins.md](./architecture/agent-and-plugins.md) — PI Extension、Runner、插件集成（Permissions / Computer Use / Web Access / Literature Review / Smart Compact / Codemode / MCP / Sandbox）与 Office UNO 管线
- [memory-and-scheduler.md](./architecture/memory-and-scheduler.md) — 存储层（`file-store`）、L1/L2/L3 三层记忆、Cron 调度与 Channels
- [server-and-web.md](./architecture/server-and-web.md) — HTTP 组合根、Workspace、Terminal、React/Store/Vite 插件与日志
- [learner-state-v2-rfc.md](./architecture/learner-state-v2-rfc.md) — 学习状态引擎 v2 设计草案（`Draft`）
- [multi-process-worker-rfc.md](./architecture/multi-process-worker-rfc.md) — 多进程并发内核与编排瘦身设计草案（`Draft`）

## 特性与 UI 规格（`docs/features/`）
- [permissions-and-sandbox.md](./features/permissions-and-sandbox.md) — 三档权限模式与 OS 沙箱配置
- [skill-generator.md](./features/skill-generator.md) — 四模式 Skills 生成器
- [reasoning-effort.md](./features/reasoning-effort.md) — 按模型思考强度配置与兼容性
- [context-usage.md](./features/context-usage.md) — 对话上下文用量统计契约
- [word-editor.md](./features/word-editor.md) — DOCX 原地编辑（EigenPal）与字体解析
- [desktop-workbench.md](./features/desktop-workbench.md) — 桌面工作台外框、窗口缩放、侧栏与超拖全屏
- [workspace-and-office-editors.md](./features/workspace-and-office-editors.md) — 起始页、最近文件、Open With 与 Excel/PPT 保存链路
- [LITERATURE_REVIEW.md](./LITERATURE_REVIEW.md) — 可选文献检索、开放获取 PDF 与带页码引用问答（远程 Embedding 配置与隐私说明）
- [chat-and-notebook.md](./features/chat-and-notebook.md) — 欢迎页、时间线、问卷恢复、模型面板与知识图谱

## 部署与发版（`docs/deployment/`）
- [system-dependencies.md](./deployment/system-dependencies.md) — 构建与运行时系统依赖（Node、Python、LibreOffice、原生模块）
- [electron-and-mac-release.md](./deployment/electron-and-mac-release.md) — Electron 桌面运行机制与 macOS 签名公证流程
- [docker-and-ci.md](./deployment/docker-and-ci.md) — Docker 镜像与 GitHub Actions 发版门禁

## 使用教程与只读归档
- [guides/skill-tutorial.md](./guides/skill-tutorial.md) — 用 `agent.md` 与 `.skills/` 构建工作区专属学习 Agent
- [archive/README.md](./archive/README.md) — 历史评审与已完结整改计划只读归档
