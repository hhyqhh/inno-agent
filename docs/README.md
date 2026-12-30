# Inno Agent 文档中心

按读者、任务与职责分类索引，各专题保持单一真源（Single Source of Truth）。

---

## 按开发任务快速路由（When doing X, read Y）

| 任务场景 | 必读文档 |
| --- | --- |
| 初次了解项目或本地部署 | [README.zh-CN.md](../README.zh-CN.md) / [README.md](../README.md) → [QUICKSTART.md](../QUICKSTART.md) |
| 任何代码改动前（全局红线） | [AGENTS.md](../AGENTS.md) + [CONTEXT.md](../CONTEXT.md) |
| 改动后端（`apps/inno-agent/src/`） | [apps/inno-agent/AGENTS.md](../apps/inno-agent/AGENTS.md) → [protocol.md](./architecture/protocol.md) |
| 改动前端（`apps/inno-agent/web/src/`） | [apps/inno-agent/web/AGENTS.md](../apps/inno-agent/web/AGENTS.md) + [DESIGN.md](../DESIGN.md) |
| 编写单测 / 集成测试 / 交付验证 | [testing.md](./guidelines/testing.md) + [CLAUDE.md](../CLAUDE.md) |
| 编写/修改文档或记录破坏性变更 | [documentation-standard.md](./guidelines/documentation-standard.md) + [breaking-changes.md](./guidelines/breaking-changes.md) |
| 新增工具 / 后端路由 / 配置或插件 | [docs/cookbook/](#开发者操作手册docscookbook) |
| 触及存量遗留或选型替换 | [migration-roadmap.md](./guidelines/migration-roadmap.md) |
| 排查并沉淀隐蔽/系统性事故 | [postmortem/README.md](./postmortem/README.md) |
| 改动 Showcase 回放站或聊天事件契约 | [apps/showcase/README.md](../apps/showcase/README.md) + [protocol.md](./architecture/protocol.md) |

---

## 入口与全局契约

- [README.md](../README.md) / [README.zh-CN.md](../README.zh-CN.md) — 项目概览、定位边界与运行方式
- [SAFETY.zh-CN.md](../SAFETY.zh-CN.md) / [SAFETY.md](../SAFETY.md) — 安全边界、权限/沙箱限制与负责任使用说明
- [QUICKSTART.md](../QUICKSTART.md) — 5 分钟本地部署指南
- [AGENTS.md](../AGENTS.md) — 全局不可变红线、通用工程纪律与校验门禁
- [CLAUDE.md](../CLAUDE.md) — AI 助手命令速查、运行期路径与配置入口
- [CONTEXT.md](../CONTEXT.md) — 全仓领域词汇表（唯一术语裁决）
- [DESIGN.md](../DESIGN.md) — 全局 GUI Design System（Tokens、共享控件、动效、文案红线）
- [apps/inno-agent/AGENTS.md](../apps/inno-agent/AGENTS.md) — 后端开发规范与技术栈白名单
- [apps/inno-agent/web/AGENTS.md](../apps/inno-agent/web/AGENTS.md) — 前端开发规范、分层约束与依赖白名单
- [apps/inno-agent/README.md](../apps/inno-agent/README.md) — 后端开发启动与 API 路由总表

## 工程规范（`docs/guidelines/`）

- [documentation-standard.md](./guidelines/documentation-standard.md) — 文档分层归属、Tutorial/Reference 二分、实操核查、反 PR/审稿腔清单与破坏性变更记录规则
- [breaking-changes.md](./guidelines/breaking-changes.md) — 面向外部可感知变更的破坏性变更台账与迁移指引
- [testing.md](./guidelines/testing.md) — 测试分层、反向用例、Mock 隔离与验证边界诚实规范
- [migration-roadmap.md](./guidelines/migration-roadmap.md) — 存量遗留模块冻结清单与渐进替换台账

## 开发者操作手册（`docs/cookbook/`）

- [adding-a-tool.md](./cookbook/adding-a-tool.md) — 新增 `defineInnoTool` 领域工具与 `HostRpc` 接线清单
- [adding-a-route.md](./cookbook/adding-a-route.md) — 新增 Hono HTTP 路由、Schema 校验与边界测试清单
- [adding-a-config-or-plugin.md](./cookbook/adding-a-config-or-plugin.md) — 新增 `config.json` 配置项或插件开关/重启语义清单

## 架构设计（`docs/architecture/`）

- [protocol.md](./architecture/protocol.md) — HTTP/SSE 流式事件、交互桥梁、Master ↔ Worker IPC 与渠道投影协议
- [agent-and-plugins.md](./architecture/agent-and-plugins.md) — Agent 运行时（`in-process` / `worker-pool`）、扩展拆分、插件集成与 Office UNO 管线
- [memory-and-scheduler.md](./architecture/memory-and-scheduler.md) — `file-store`、`StateDb`、L1/L2/L3 三层记忆、Cron 调度与 Channels
- [server-and-web.md](./architecture/server-and-web.md) — Hono HTTP 组合根、Workspace、Terminal、React/Zustand/Vite 与本地埋点

## 特性与 UI 规格（`docs/features/`）

- [permissions-and-sandbox.md](./features/permissions-and-sandbox.md) — 三档权限模式与 OS 沙箱配置
- [skill-generator.md](./features/skill-generator.md) — 四模式 Skills 生成器
- [reasoning-effort.md](./features/reasoning-effort.md) — 按模型思考强度配置与兼容性
- [context-usage.md](./features/context-usage.md) — 对话上下文用量、速度与缓存指标契约
- [word-editor.md](./features/word-editor.md) — DOCX 原地编辑（EigenPal）与字体解析
- [desktop-workbench.md](./features/desktop-workbench.md) — 桌面工作台外框、窗口缩放、侧栏与超拖全屏
- [workspace-and-office-editors.md](./features/workspace-and-office-editors.md) — 起始页、最近文件、Open With 与 Excel/PPT 保存链路
- [LITERATURE_REVIEW.md](./LITERATURE_REVIEW.md) — 可选文献检索、开放获取 PDF 与带页码引用问答
- [chat-and-notebook.md](./features/chat-and-notebook.md) — 欢迎页、时间线、问卷恢复、模型面板与知识图谱
- [generative-ui.md](./features/generative-ui.md) — 生成式卡片：OpenUI Lang 围栏、组件目录、模型白名单与降级行为

## 部署与发版（`docs/deployment/`）

- [system-dependencies.md](./deployment/system-dependencies.md) — 构建与运行时系统依赖（Node、Python、LibreOffice、原生模块）
- [electron-and-mac-release.md](./deployment/electron-and-mac-release.md) — Electron 桌面运行机制与 macOS 签名公证流程
- [docker-and-ci.md](./deployment/docker-and-ci.md) — Docker 镜像与 GitHub Actions 发版门禁

## 使用教程、生态与只读归档

- [guides/skill-tutorial.md](./guides/skill-tutorial.md) — 用 `agent.md` 与 `.skills/` 构建工作区专属学习 Agent
- [apps/showcase/README.md](../apps/showcase/README.md) / [EXPORTING.md](../apps/showcase/EXPORTING.md) — 静态会话回放站与导出手册
- [scripts/content-hub-server/README.md](../scripts/content-hub-server/README.md) — 自建 Content Hub 服务指南
- [archive/README.md](./archive/README.md) — 历史评审、已完结整改计划与历史 RFC 只读归档
- [postmortem/README.md](./postmortem/README.md) — 隐蔽/系统性事故复盘与新增护栏索引
