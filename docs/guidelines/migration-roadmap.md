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
| `in-process` 单队列路径（`agent/executor.ts` `InProcessAgentExecutor`、`server/queue-guard.ts`、服务端单槽桥接） | 已退役 `InProcessAgentExecutor`、`resolveExecutionMode()`、`server/queue-guard.ts`、路由层 `in-process` 单槽分支及 `pi-runner.ts` 中 11 个无引用单槽桥接导出；服务端统一走 `initStandaloneRuntime` + `WorkerPoolExecutor` + `TurnOrchestrator` | 随下轮清理归档；`pi-runner.ts` 仅保留 Master standalone 与 Worker 内核委托 | 专项 B | `已完成` | 服务端与测试全面收敛至 `worker-pool` 且 `queue-guard.ts` 已删除 |
| 旧版 L1 增量入口（`patch_learner_profile` / `ProfilePatch.mastery_delta`、`auto-profile.ts` 旧规则） | `patch_learner_profile` 与 `record_learning_event` 已移除 `mastery_delta`；`projection-store.ts`、`review-policy.ts`、`manual_override` 审计事件、`POST /api/learner/rebuild` 及前端 v2 面板已上线，`ProfilePatch.mastery_delta` 与 `MASTERY_DELTAS` 标为 `@deprecated` 兼容保留 | 统一走 `record_learning_evidence` + `state-engine.ts` + `projection-store.ts` + `teaching-entry-gate.ts` | B3 专项（见 [learner-state-v2-rfc.md](../architecture/learner-state-v2-rfc.md)） | `已完成（兼容层受控）` | `ProfilePatch.mastery_delta` 与 `MASTERY_DELTAS` 下个清理周期视历史日志归档情况彻底移除 |
| `jiti` 加载 TS-only 上游插件（`pi-mcp-adapter`、`pi-sandbox`、`@injaneity/pi-computer-use`、`pi-literature-review`、`@gotgenes/pi-permission-system`、`@juicesharp/rpiv-*`） | 上游均已兼容 `@earendil-works/pi-ai@1.x`，已彻底移除 `resolvePiAiJitiAliases` 别名补丁；`pi-web-access`（`./dist/index.js`）与 `pi-subagents`（`./bundle/index.js`）已切原生 ESM 加载；剩余 TS-only 插件仍经 `plugin-loader.ts` 转译 | 推动剩余上游插件提供编译产物，随后下线 `jiti` | 独立专项 / 跟进上游 | `冻结受控` | 剩余上游插件均发布编译产物后下线 `jiti` 与 `plugin-loader.ts` |
| `pi-smart-compact` 全局路径怪癖 | 已升级至 `pi-smart-compact@^11.2.0`，上游原生支持 `PI_CODING_AGENT_DIR`；`smart-compact-extension.ts` 已切回 `<configDir>/settings.json`（未设环境变量时回退 `~/.pi/agent/settings.json`）并移除 v10 废弃默认键 | 已完成切换，随下轮清理归档 | 已完成 | `已完成` | 配置落盘到 `PI_CODING_AGENT_DIR/settings.json` 且不再污染全局 `~/.pi/agent/settings.json` |
| 文件行数超标豁免项（`scripts/file-size-budget.json`） | 受 `npm run check:file-size` 棘轮门禁锁定（`maxLines: 800`） | 只减不增，随功能拆分逐步降至 ≤ 800 行并退出豁免表 | 顺手渐进 | `棘轮锁定` | 文件 ≤ 800 行后跑 `node scripts/check-file-size.mjs --update` 移除豁免 |

---

## 3. 前端存量与收敛台账（`apps/inno-agent/web/`）

> 已归档完成项：B1（移除 `@earendil-works/pi-web-ui` / `@mariozechner/mini-lit` / `lit` / `docx-preview` 及相关补丁，严禁回引）、B2（移除 `react-dnd*`，全量统一至 `@dnd-kit/*`，由 `web-boundaries.test.ts` 守卫）。

| 存量模块 / 依赖 | 当前状态说明 | 目标方向 | 迁移方式 | 台账状态 | 完成判据 |
| --- | --- | --- | --- | --- | --- |
| 传统手写 CSS 与豁免表（`scripts/css-budget.json`） | 受 `npm run check:css-budget` 14 个白名单文件及 `maxTotalLines: 5972` 约束 | 常规组件全部走 Tailwind v4 + `react/ui/index.ts` 语义变量 | 顺手渐进 | `棘轮锁定` | `styles/*.css` 总行数持续下降，禁止新增 `.css` 文件 |

---

## 4. 状态定义

- **待审计**：尚未确认全部引用链或替代代价，**禁止在未核实前直接删改**。
- **冻结中**：方向已明确，禁止扩写旧代码或新增同类依赖；可按约定粒度逐步迁移。
- **迁移中**：新老能力正按阶段切换，新需求必须走新路径。
- **棘轮锁定**：受 `scripts/check-file-size.mjs` / `scripts/check-css-budget.mjs` 自动化门禁强制限制“只减不增”。
- **已完成**：旧实现彻底删除，等待清理本表对应记录。
