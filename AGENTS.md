# Agent Instructions

本文件是仓库的**最高优先级全局开发规范**。前后端技术栈细则分别下沉到 [apps/inno-agent/AGENTS.md](./apps/inno-agent/AGENTS.md) 与 [apps/inno-agent/web/AGENTS.md](./apps/inno-agent/web/AGENTS.md)，修改对应目录前必先阅读。

---

## 1. 全局不可变红线（Hard Invariants）

1. **先理解、先核实、再动手**：定位问题先结合真实源码、日志与运行时证据区分“已确认原因”与“待验证假设”；用户未明确要求改代码时只调查不修改。动手前先读取真实目标文件与契约，不凭猜测编造 API、配置项或文件路径。
2. **绝不修改 PI SDK 内核**：所有学习与产品能力通过注册工具、扩展钩子与外围服务实现，不修改 `@earendil-works/pi-*` 源码。
3. **单一所有者、单一写入路径**：每份持久化状态（`state.db`、会话 JSONL、sidecar 元数据、L1/L2/L3、配置 `config.ts`、运行路径 `runtime.ts`）只允许一个所有者写入；不为已有职责新建平行辅助实现，Web 请求、IM 渠道与 Worker 不得各自直写同一共享文件。
4. **禁止重复造轮子**：优先复用仓库已有组件与工具；仓库未覆盖时优先选用成熟开源库并遵守前后端 `AGENTS.md` 选型白名单；冻结的存量遗留项（见 [migration-roadmap.md](./docs/guidelines/migration-roadmap.md)）禁止继续扩写。
5. **保留无关改动、拒绝兜底堆砌**：保留与当前任务无关的本地改动，不顺手重构范围外代码；发现设计缺陷先与用户对齐，不通过持续叠加兜底分支掩盖根因。

---

## 2. 通用工程与代码纪律

- **类型与运行时安全**：开启 `strict: true`，避免无理由 `as any`；判别联合优先用显式标签字段（`type`/`kind`），`in` 仅用于不可信边界或兼容冻结存储格式；仅在不可信外部边界（HTTP body、配置、文件、IPC、工具入参）做 schema 校验。
- **外部 I/O 与性能卫生**：路径解析走 `runtime.ts`、JSON/JSONL 走 `storage/file-store.ts`、路径拼接走 `utils/path-safety.ts`；热路径禁用 `JSON.stringify` 做值比较或大对象无意义拷贝。
- **文件规模预算**：新增生产源文件 ≤ **800 行**（`npm run check:file-size` 棘轮守卫，禁扩写 `scripts/file-size-budget.json`）；超限时按职责拆分内聚子模块，禁止通过压缩换行、合并同行硬凑行数过关，确无法拆分时先与用户说明对齐。
- **日志与脱敏**：后端用 `src/logger.ts`（Pino），前端用 `web/src/utils/logger.ts`，禁残留 `console.log`；主链路经 `runWithLogContext` 透传 `requestId` / `sessionId` / `traceId` / `turnId`；本机路径经 `sanitizeHomePath` 脱敏，严禁明文记录凭据或用户内容。修 bug 时注释写清 *why*，仅在日志不足复原现场时补 1–2 条 `warn`/`debug`。

---

## 3. 命令与统一验证门禁

所有命令从仓库根目录执行；本地与 GitHub CI（`.github/workflows/ci.yml`）共用 `scripts/verify.mjs` 作为唯一门禁真源：

| 用途 | 命令 |
| --- | --- |
| 统一校验门禁 | `npm run verify -- --profile quick\|full\|ci` |
| 代码检查（Biome） | `npm run lint` |
| 全量构建（后端 + 前端） | `npm run build` |
| 单元测试（node + jsdom） | `npm test` |
| 集成测试 | `npm run test:integration` |
| 单个测试文件 | `npx vitest run <path>` |
| 预算 / 翻译 / 死码 / 文档检查 | `npm run check:file-size` / `check:css-budget` / `check:translations` / `check:docs` / `knip` |
| 开发环境启停 | `npm run dev:server` / `npm run web:dev` / `bash restart-dev.sh` |

- 代码改动后必须运行 `npm run build` 与相关测试，行为变更时同步补单测/集成测试（详见 [testing.md](./docs/guidelines/testing.md)），并如实报告运行范围与未覆盖边界。

---

## 4. 文档与配置同步准则

- 术语、架构边界、CLI/环境变量、API 协议或配置变化时，**同次提交同步更新**对应文档与 `.env.example` / `config.example.json`。
- **文档规范与破坏性变更**：遵守 [documentation-standard.md](./docs/guidelines/documentation-standard.md)（单一事实归属、先跑再写、反 PR/审稿腔）；外部可感知的破坏性变更同 PR 更新 [breaking-changes.md](./docs/guidelines/breaking-changes.md)。
- **禁止行号引用与易腐烂统计**：仅引文件路径与符号名（`npm run check:docs` 守卫链接、禁 `#L` 与常驻字节预算）；只读归档留 `docs/archive/`，隐蔽/系统性事故沉淀至 `docs/postmortem/`。

---

## 5. 按目录与任务导航（When doing X, read Y）

| 任务 / 目录范围 | 必读文档 |
| --- | --- |
| 后端开发（`apps/inno-agent/src/`） | [apps/inno-agent/AGENTS.md](./apps/inno-agent/AGENTS.md) |
| 前端开发（`apps/inno-agent/web/src/`） | [apps/inno-agent/web/AGENTS.md](./apps/inno-agent/web/AGENTS.md) 与 [DESIGN.md](./DESIGN.md) |
| 统一术语与命名裁决 | [CONTEXT.md](./CONTEXT.md) |
| HTTP / SSE / IPC / Bridge 通信协议 | [docs/architecture/protocol.md](./docs/architecture/protocol.md) |
| 存量遗留冻结与替换规则 | [docs/guidelines/migration-roadmap.md](./docs/guidelines/migration-roadmap.md) |
| 测试编写、反向用例与验证边界 | [docs/guidelines/testing.md](./docs/guidelines/testing.md) |
| Showcase 回放站（`apps/showcase/`） | [apps/showcase/README.md](./apps/showcase/README.md) |
| 完整专题文档索引 | [docs/README.md](./docs/README.md) |
