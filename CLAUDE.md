# CLAUDE.md

@AGENTS.md

> [AGENTS.md](./AGENTS.md) 是仓库最高优先级开发红线（不可变约束、日志、文档与目录导航）。本文件仅保留常用命令速查、运行期路径与配置文件位置，避免与专题文档重复。

## Repository Layout

npm workspaces monorepo（Node.js >= 22.19.0，ES modules）for **Inno Agent**，基于 PI SDK（`@earendil-works/pi-*`）构建：

- `apps/inno-agent/` — 后端（CLI + Hono HTTP 服务，TypeScript → `dist/`）；开发规则见 [apps/inno-agent/AGENTS.md](./apps/inno-agent/AGENTS.md)。
- `apps/inno-agent/web/` — 前端（React 19 + Tailwind 4 + Vite 8 + Zustand 5）；开发规则见 [apps/inno-agent/web/AGENTS.md](./apps/inno-agent/web/AGENTS.md) 与 [DESIGN.md](./DESIGN.md)。
- `apps/showcase/` — 静态会话回放站（通过 Vite 别名复用真实产品 UI）。
- `electron/` — Electron 桌面壳（`main.js`、`server-process.js`、`loading-overlay.js`、`updater.js`、`desktop-menu.js`、`search-window.js`、`open-with.js`、`ipc-security.js`、`window-resize.js`）。
- `scripts/` — 统一校验门禁与打包脚本（`verify.mjs`、`check-css-budget.mjs`、`check-file-size.mjs`、`check-translations.mjs`、`sync-version.cjs`、`prepare-libreoffice.*`、`prepare-pptist.sh`、`content-hub-server/` 等）。
- `docs/` — 结构化文档中心（[docs/README.md](./docs/README.md)）。
- `runtime/` & `workspace/` — gitignored 本地运行期状态与默认工作区。

### TypeScript Configs

三份自包含 tsconfig（无 `extends` 链）：
- `tsconfig.base.json` — 参考基线（`ES2022`、`Node16`、`strict`）。
- `apps/inno-agent/tsconfig.json` — 后端（`Node16` ESM，输出 `dist/`，`types: ["node"]`）。
- `apps/inno-agent/web/tsconfig.json` — 前端（`ESNext`、`bundler`、`jsx: "react-jsx"`、`noEmit: true`）。

## Common Commands

```bash
npm run verify -- --profile quick  # 本地快速门禁（lint / 单测 / 发布测试 / 版本 / i18n / CSS 与行数预算）
npm run verify -- --profile full   # 完整门禁（与 CI 一致，追加集成测试与全量 build）
npm run lint                       # Biome lint
npm run build                      # 并行编译后端 tsc + 前端 tsc/vite build（INNO_PRECOMPRESS=1 生成 .br/.gz）
npm test                           # Vitest 单元测试（node + jsdom web）
npm run test:integration           # Vitest 集成测试（真实 HTTP / StateDb / WorkerPool）
npm run knip                       # 未使用文件、导出与依赖审计
npm run check:translations         # zh-CN / en 文案键对称性检查
npm run check:css-budget           # styles/*.css 白名单与总行数预算棘轮
npm run check:file-size            # 生产源文件 800 行上限与豁免表棘轮
npm run dev:server                 # 后端 :3000
npm run web:dev                    # Vite :5173（代理 /api 与 /health -> 127.0.0.1:3000）
npm run start -- --home ./runtime --workspace ./workspace
npm run server -- --home ./runtime --workspace ./workspace --port 3000
npm run sandbox -- --home ./runtime --workspace ./workspace
npm run server:sandbox -- --home ./runtime --workspace ./workspace --port 3000
npm run restart                    # 全量构建并重启开发环境（restart-dev.sh）
npm run restart:fast               # 跳过构建重启
npm run electron                   # 本地启动桌面端
npx tsx <script.ts>                # 直接运行 TS 脚本
```

本地首次启动：`mkdir -p runtime/config runtime/data runtime/skills workspace && cp config.example.json runtime/config/config.json`，随后填入 `providers[*].apiKey`（环境变量见 `.env.example`）。修改后端 API/服务端逻辑后需重新 `npm run build` 并重启；仅改 `web/src/` 通常走 Vite HMR。

## Runtime Paths & Config Files

- **运行期路径唯一真源（`apps/inno-agent/src/runtime.ts`）**：优先级 **CLI 参数 > 环境变量 > 默认值（`~/.inno-agent/...`）**。主要开关：`--home`（`INNO_HOME`）、`--config`（`INNO_CONFIG_FILE`）、`--config-dir`（`INNO_CONFIG_DIR`）、`--data`/`--data-dir`（`INNO_DATA_DIR`）、`--skills`/`--skills-dir`（`INNO_SKILLS_DIR`）、`--workspace`/`--workspace-dir`（`INNO_WORKSPACE_DIR`）、`--host`（`INNO_HOST`）、`--port`（`INNO_PORT`）、`--eager`/`--no-eager`（`INNO_EAGER_BOOT`）、`--sandbox`（`INNO_EXECUTION_MODE=in-process|worker-pool` 由环境变量控制，Electron 默认注入 `worker-pool`）。
- `<dataDir>` 子目录：`learner/`、`sessions/`、`jobs/`、`l2/`、`l3/`、`channels/`、`preset-cache/`、`literature-review/`、`runs/`、`office-previews/`，以及统一本地状态库 `state.db`。`applyRuntimeEnvironment` 同步设置 `PI_CODING_AGENT_SESSION_DIR` 与 `PI_CODING_AGENT_DIR = configDir`。
- **配置文件**：
  - 主配置 `<configDir>/config.json`（模板 `config.example.json`），所有写入走 `apps/inno-agent/src/config.ts` 辅助函数或 `ConfigStore.mutate`。
  - PI 设置 `<configDir>/settings.json` 由 `agent/pi-settings-sync.ts` 同步（`pi-smart-compact` 例外，仅读 `~/.pi/agent/settings.json`）。
  - 托管 MCP 配置 `<configDir>/mcp-adapter.json` 由 `mcp/mcp-config-store.ts` 管理（避开 Pi 内置自动加载 `mcp.json`）。

## Spec & Architecture Index

详细设计与规范按需查阅 [docs/README.md](./docs/README.md)：
- 全局词汇表：[CONTEXT.md](./CONTEXT.md)
- 通信与 Worker IPC 协议：[docs/architecture/protocol.md](./docs/architecture/protocol.md)
- 运行时与记忆架构：[docs/architecture/agent-and-plugins.md](./docs/architecture/agent-and-plugins.md)、[docs/architecture/memory-and-scheduler.md](./docs/architecture/memory-and-scheduler.md)、[docs/architecture/server-and-web.md](./docs/architecture/server-and-web.md)
- 工程规范与台账：[docs/guidelines/testing.md](./docs/guidelines/testing.md)、[docs/guidelines/migration-roadmap.md](./docs/guidelines/migration-roadmap.md)
