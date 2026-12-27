# 存量技术债与迁移台账（Migration Roadmap）

本台账用于统一管控仓库内**已冻结、过渡中或计划替换的存量实现**，防止新业务在旧路径继续叠加补丁，也避免在普通功能 PR 中顺手引发大面积无控重构。

---

## 1. 迁移铁律

1. **存量冻结**：标记为 `冻结中` 的模块只允许修复正确性或安全缺陷，**禁止扩展新特性或增加新的平行实现**；新需求一律落在目标路径。
2. **严分「顺手渐进」与「独立专项」**：
   - **顺手渐进（低耦合）**：仅当替换属于当前任务的直接局部且不扩散改动面时，可随 PR 完成。
   - **独立专项（高耦合）**：涉及跨端契约、全局构建、编辑器引擎或双运行时收敛的改动，**必须单独开专项 PR 并通过完整门禁**，严禁在普通业务 PR 中顺手改造。
3. **同 PR 闭环更新**：每完成一项收口或删除，必须在同一 PR 中删除死代码、更新本台账状态，并同步修订对应 `AGENTS.md` 选型表与架构文档。

---

## 2. 后端存量与收敛台账（`apps/inno-agent/`）

| 存量模块 / 机制 | 当前状态说明 | 目标方向 | 迁移方式 | 台账状态 | 完成判据 |
| --- | --- | --- | --- | --- | --- |
| `in-process` 单队列路径（`agent/pi-runner.ts` 单例桥接、`agent/inno-extension.ts`、`server/queue-guard.ts`） | 未设置 `INNO_EXECUTION_MODE=worker-pool` 时的兼容默认路径；Electron 已默认走 `worker-pool` | 收敛到 `PiSessionRuntime` + `agent/extensions/*` + `WorkerPoolExecutor` + `TurnOrchestrator` | 独立专项 | `冻结中` | CLI/服务端默认切到统一执行器且单测迁完后评估退役 `queue-guard.ts` 与旧全局单槽 |
| 旧版 L1 增量入口（`patch_learner_profile` / `ProfilePatch.mastery_delta`、`auto-profile.ts` 旧规则） | `patch_learner_profile` 与 `record_learning_event` 已移除 `mastery_delta`；`projection-store.ts`、`review-policy.ts`、`manual_override` 审计事件、`POST /api/learner/rebuild` 及前端 v2 面板已上线，`ProfilePatch.mastery_delta` 与 `MASTERY_DELTAS` 标为 `@deprecated` 兼容保留 | 统一走 `record_learning_evidence` + `state-engine.ts` + `projection-store.ts` + `teaching-entry-gate.ts` | B3 专项（见 [learner-state-v2-rfc.md](../architecture/learner-state-v2-rfc.md)） | `已完成（兼容层受控）` | `ProfilePatch.mastery_delta` 与 `MASTERY_DELTAS` 下个清理周期视历史日志归档情况彻底移除 |
| `jiti` 加载 TS-only 上游插件（`pi-web-access`、`pi-mcp-adapter`、`pi-sandbox`、`pi-subagents`、`@injaneity/pi-computer-use`、`pi-literature-review`） | 运行时通过 `plugin-loader.ts` 转译；因上述上游包仍声明 `@earendil-works/pi-ai@^0.75.x` 并在根 `node_modules` 提升旧版 `pi-ai`，`web-access-config.ts` 需保留 `resolvePiAiJitiAliases` | 推动上游升级 `pi-ai` 依赖并提供编译产物，随后下线 `jiti` 与别名补丁 | 独立专项 / 跟进上游 | `冻结受控` | 上游均使用 `pi-ai@1.x` 后消除 `resolvePiAiJitiAliases` 别名补丁 |
| `pi-smart-compact` 全局路径怪癖 | 上游固定读 `~/.pi/agent/settings.json`，忽略 `PI_CODING_AGENT_DIR` | 非破坏性合并缺失默认值；长期等待上游支持 `PI_CODING_AGENT_DIR` | 保持兼容 | `冻结受控` | 上游支持配置目录环境变量后切回 `<configDir>/settings.json` |
| 文件行数超标豁免项（`scripts/file-size-budget.json`） | 受 `npm run check:file-size` 棘轮门禁锁定（`maxLines: 800`） | 只减不增，随功能拆分逐步降至 ≤ 800 行并退出豁免表 | 顺手渐进 | `棘轮锁定` | 文件 ≤ 800 行后跑 `node scripts/check-file-size.mjs --update` 移除豁免 |

---

## 3. 前端存量与收敛台账（`apps/inno-agent/web/`）

| 存量模块 / 依赖 | 当前状态说明 | 目标方向 | 迁移方式 | 台账状态 | 完成判据 |
| --- | --- | --- | --- | --- | --- |
| `@earendil-works/pi-web-ui`、`@mariozechner/mini-lit`、`lit`、`docx-preview` 及相关构建补丁 | 已移除 `web/` 与 `showcase/` 中的旧包依赖、`vite-shared-plugins.ts`、`custom-elements.d.ts`、`tsconfig` 装饰器选项、`pi-web-ui/app.css` 导入与 `.docx-host` 死 CSS | 仅保留 `vendor/xlsx-0.20.3.tgz`（由 `XlsxPreview.tsx` 只读预览消费，与 `XlsxEditor` 的 IronCalc 分工明确） | B1 专项 | `已完成` | 本表可随下轮清理归档；严禁回引 `pi-web-ui`/`mini-lit`/`lit`/`docx-preview` |
| 双拖拽库并存（`react-dnd` 与 `@dnd-kit/react` / `@dnd-kit/dom`） | 已利用 `react-arborist` 自身升级至 `@dnd-kit/core` 的能力，移除 `dnd-backend.tsx`、`useDragDropManager` 与 `react-dnd*` 三包依赖，并在 `web-boundaries.test.ts` 禁止回引 | 全量拖拽统一使用 `@dnd-kit/*` | B2 专项 | `已完成` | 仅保留 `@dnd-kit/*`（`react-dnd*` 已彻底下线） |
| 传统手写 CSS 与豁免表（`scripts/css-budget.json`） | 受 `npm run check:css-budget` 14 个白名单文件及 `maxTotalLines: 5972` 约束 | 常规组件全部走 Tailwind v4 + `react/ui/index.ts` 语义变量 | 顺手渐进 | `棘轮锁定` | `styles/*.css` 总行数持续下降，禁止新增 `.css` 文件 |

---

## 4. 状态定义

- **待审计**：尚未确认全部引用链或替代代价，**禁止在未核实前直接删改**。
- **冻结中**：方向已明确，禁止扩写旧代码或新增同类依赖；可按约定粒度逐步迁移。
- **迁移中**：新老能力正按阶段切换，新需求必须走新路径。
- **棘轮锁定**：受 `scripts/check-file-size.mjs` / `scripts/check-css-budget.mjs` 自动化门禁强制限制“只减不增”。
- **已完成**：旧实现彻底删除，等待清理本表对应记录。
