# 测试策略与验证边界规范（Testing & Verification）

本文档统一约定 Inno Agent 的测试分层、必测反向用例、Mock 隔离边界与验证结果诚实性准则（具体执行命令见根 [CLAUDE.md](../../CLAUDE.md)）。

---

## 1. 测试与门禁体系

| 层级 | 配置 / 命令 | 覆盖范围 |
| --- | --- | --- |
| **单元测试（Node + jsdom）** | `vitest.config.ts` / `npm test` | 后端纯逻辑、路由、Bridge、记忆层（`node` 环境）；前端 Store（`node`）与 React 组件 `*.test.tsx`（`jsdom`） |
| **集成测试** | `vitest.integration.config.ts` / `npm run test:integration` | `*.integration.test.ts`：真实 HTTP/SSE、`StateDb` 持久化、Worker Pool 并发与崩溃恢复（`SIGKILL`/重连） |
| **发布与脚本测试** | `npm run test:release` | 打包脚本、版本同步、i18n、CSS/文件行数预算、Skill/Plugin 清单校验、`verify.mjs` 逻辑（`node --test`） |
| **架构与工程门禁** | `npm run verify -- --profile quick\|full\|ci` | `scripts/verify.mjs` 为本地与 GitHub CI（`.github/workflows/ci.yml`）的**单一真源**：串联 `lint`、`test:unit`、`test:integration`（full/ci）、`test:release`、`sync-version`、`check:translations`、`check:css-budget`、`check:file-size`、`check:skills-plugins` 与后端/前端/Showcase 全量构建 |

### 核心架构守卫测试（禁止绕过或删除）

- **后端依赖方向**：`apps/inno-agent/src/architecture.test.ts`（声明式 `BACKEND_ARCHITECTURE_POLICY` 守卫叶子层纯度与领域模块对 `server/`、`scheduler/`、`checkins/`、`office/`、`presets/` 等单向边界）。
- **请求路径同步 IO**：`apps/inno-agent/src/server/routes/no-sync-fs.test.ts` + `biome.json` `noRestrictedImports`。
- **路由鉴权与注册覆盖**：`route-auth-coverage.test.ts`、`route-registration.test.ts`。
- **前端分层**：`apps/inno-agent/web/src/platform/web-boundaries.test.ts`（声明式 `WEB_LAYER_POLICY` 守卫单向分层、禁止直调 `fetch()`/`window.innoDesktop`，并禁止回引已下线的 `pi-web-ui` / `mini-lit` / `docx-preview` / `react-dnd`）。

---

## 2. 必须覆盖的用例原则

1. **修复 Bug 先补复现测试**：改动前先补充能稳定复现问题的回归测试，确认修复前后结果反转。
2. **必须包含反向与故障用例（Negative Cases）**：涉及以下领域时，禁止只测“正常成功路径”：
   - **路径与安全**：工作区越界、符号链接别名逃逸、`.git/` 元数据写入拦截、未授权 Host/Origin 与缺失 Bearer token（401/403）、畸形输入校验（400）。
   - **并发与多槽隔离**：`QuestionBridge` / `PermissionBridge` 跨会话/跨 turn 应答拒绝（`scope_mismatch`）、无头/超时/中止时 fail-closed `deny`、Worker 崩溃后不影响其他会话与 Master。
   - **持久化与恢复**：并发写文件冲突（409）、保存失败保留前端草稿、`StateDb` 中断 turn 恢复、`events.jsonl` 重复 `dedupe_key` 幂等与投影重建一致性。
3. **新接口与状态流转**：新增路由须通过 `route-registration.test.ts` / `route-auth-coverage.test.ts`；新增配置或 UI 文案必须保持 `zh-CN` / `en` 对称（`check:translations`）。

---

## 3. Mock、隔离与确定性约束

- **禁止访问真实外部服务**：单元与本地集成测试不得访问真实 LLM Provider、Tavily、Baidu OCR、Feishu/WeChat 线上接口或 GitHub 远端；统一使用本地假服务端、faux stream 或内存替身。
- **文件与目录隔离**：临时状态一律写入 `os.tmpdir()` 或Vitest 临时目录并在 `afterEach` / `afterAll` 清理，严禁污染工作区根下的 `runtime/` 或 `workspace/`。
- **时间与随机性注入**：涉及遗忘曲线、超时、去重 TTL 或 cron 算子的测试（如 `memory/learner/`、`scheduler/`）应通过可注入时钟或显式 `asOf` 参数测试，避免用长 `setTimeout` 导致 CI 抖动。
- **遵守文件行数与 CSS 预算**：新增源文件默认控制在 **800 行以内**（`scripts/file-size-budget.json`），`*.css` 不在 `scripts/css-budget.json` 白名单外新增文件。

---

## 4. 验证结果诚实声明规范

在 PR 描述或最终交付说明中，必须明确区分**已实测**与**未覆盖边界**：

- **明确范围**：若仅运行单文件 `npx vitest run <path>` 或 `--profile quick`，如实注明未跑集成测试或完整构建。
- **区分 Mock 与真机**：`jsdom` 组件测试通过 ≠ 真实浏览器排版与焦点通过；模拟 LibreOffice / faux model 通过 ≠ 真实 Electron 打包态、macOS 签名公证、Windows/Linux 真实 `soffice` 与真实模型流式通过。
- **禁止静默放宽断言**：若发现测试暴露真实缺陷，修复问题本身，不通过删减或放宽断言使测试“变绿”。
