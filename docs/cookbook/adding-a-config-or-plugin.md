# Cookbook：新增配置项或插件开关

面向全栈贡献者的逐文件操作清单。运行时路径与配置文件位置见根 [CLAUDE.md](../../CLAUDE.md)，插件与就绪术语见 [CONTEXT.md](../../CONTEXT.md)。

## 前置约定

- `config.json` 的唯一读写入口是 `apps/inno-agent/src/config.ts`（`loadConfig`、`saveConfig`、`updateConfigAsync`）与服务端 `apps/inno-agent/src/server/config-store.ts`（`ConfigStore.mutate`），禁止绕过它们直写文件。
- 配置持久化文件包含明文密钥与 token，`saveConfig` / `updateConfigAsync` 统一走原子写与 `0o600` 权限。
- 区分 **`enabled: true`（配置开关）** 与 **插件就绪（Readiness）** 及 **生效时机（`immediate` / `session-reload` / `restart`）**。

## 1. 后端配置 Schema 与归一化

1. 在 `apps/inno-agent/src/config-types.ts` 定义类型字段，在 `apps/inno-agent/src/config-normalize.ts` 提供默认值与向后兼容归一化逻辑（确保旧 `config.json` 缺字段仍能正常启动）。
2. 如需通过 CLI 参数或环境变量覆盖，在 `apps/inno-agent/src/runtime.ts` 保持既有优先级（**CLI 参数 > 环境变量 > 默认值**）。
3. 同步更新根模板 `config.example.json`（及 `.env.example`，如新增环境变量）。
4. 若新增插件配置需要写入，确认通过 `ConfigStore.mutate` / `updateConfigAsync` 完成多进程安全改写。

## 2. 插件运行时与管理 API（如涉及插件）

1. 若为捆绑第三方扩展插件，统一在 `apps/inno-agent/src/agent/extensions/bundled-plugins.ts` 走共享加载器（`plugin-loader.ts`）加载，避免多 Worker 重复转译。
2. 若在设置页插件列表中展示，更新 `apps/inno-agent/src/server/routes/plugins.ts`：
   - 在 `PluginId` 联合类型与 `PluginDescriptor` 中登记元信息（`category`、`runtimeKind`、`activation`、`source`）；
   - 若工具注册绑定会话启动基线，将 `activation` 标为 `"restart"` 并通过 `needsRestart(...)` 准确返回 `restartRequired`。
3. 涉及技能/预设/插件清单校验时，确认通过 `scripts/check-skills-plugins.mjs`。

## 3. 前端类型、API 与双语文案（如暴露到 UI）

1. 同步更新 `apps/inno-agent/web/src/types/plugins.ts`、`apps/inno-agent/web/src/api/plugins.ts` 与 `apps/inno-agent/web/src/stores/plugins-store.ts`（或对应设置模块）。
2. 所有新增用户可见文案同步写入 `apps/inno-agent/web/src/i18n/locales/zh-CN.json` 与 `apps/inno-agent/web/src/i18n/locales/en.json`（由 `npm run check:translations` 检查键对称性）。

## 4. 验证与文档同步

1. 补 `config.test.ts` 与对应设置/插件路由测试（覆盖缺字段默认值、非法值回退/报错及重启标记切换逻辑）。
2. 若重命名、移除配置键或改变既有值语义，同一 PR 更新 [breaking-changes.md](../guidelines/breaking-changes.md)；若涉及安全边界，同步 [SAFETY.md](../../SAFETY.md) 与 [SAFETY.zh-CN.md](../../SAFETY.zh-CN.md)。
3. 运行验证：`npx vitest run apps/inno-agent/src/config.test.ts apps/inno-agent/src/server/routes/plugins.test.ts`、`npm run check:translations`、`npm run check:skills-plugins`、`npm run build`。
