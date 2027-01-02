# Cookbook：新增领域工具（`defineInnoTool`）

面向后端贡献者的逐文件操作清单。架构背景与 `worker-pool` 契约见 [agent-and-plugins.md](../architecture/agent-and-plugins.md) 与 [protocol.md](../architecture/protocol.md)。

## 前置约定

- **不修改 `@earendil-works/pi-*` 内核源码**，所有工具通过注册扩展实现。
- 领域工具核心逻辑抽成不依赖模块级全局单例的纯 async 函数，外层仅包薄的 `defineInnoTool` 适配层，以便兼容 `worker-pool` Worker 与跨形态复用。
- 若工具涉及重型或单所有者宿主机资源（LibreOffice UNO、IM 渠道、L2/L3 索引、会话轨迹、Master `PiMcpAdapterHub`、持久化配置），Worker 禁止直连，统一经 `WorkerHostRpc`（`apps/inno-agent/src/agent/worker-host-rpc.ts`）代理回 Master。

## 1. 实现纯核心函数与工具定义

1. 在 `apps/inno-agent/src/agent/` 下新增或扩写对应 `*-tools.ts`（或归入 `memory/`、`channels/` 对应工具模块）。
2. 使用 `apps/inno-agent/src/shared/define-inno-tool.ts` 导出的 `defineInnoTool` 与 `toolObj`（保持开放 JSON Schema，兼容模型附带额外元数据键）。
3. 声明 `annotations`（`readOnly`、`idempotent`，按需补 `destructive`、`external`），供安全策略与调用审计读取。
4. 枚举参数使用 `@earendil-works/pi-ai` 的 `StringEnum`；路径参数必须经 `apps/inno-agent/src/utils/path-safety.ts`（`safeJoin*` / `resolveContainedPath*`）做 containment 校验。
5. 工具用途与调用约束写进工具的 `description` 与参数 schema，不堆进全局 system prompt。
6. Node16 ESM 规则：所有相对路径 `import` 必须带 `.js` 扩展名。

## 2. 接线注册

1. 对于记忆、渠道和技能生成工具，在 [createDefaultCapabilities](../../apps/inno-agent/src/bootstrap/default-capabilities.ts) 中组装依赖，加入 `capabilities.tools`。[registerDomainTools](../../apps/inno-agent/src/agent/extensions/domain-tools.ts) 会逐个注册。运行中可变的开关通过读取 `configHolder.current` 的函数传入。
2. Worker 使用 [WorkerHostServices](../../apps/inno-agent/src/agent/capabilities.ts) 暴露的方法。工具只接收所需的方法。即使工具标注了 `readOnly`，也要检查查询是否会建表、回填索引或加载 `StateDb`。这些操作由 Master 执行。
3. 新增代理方法时，在 [createRemoteWorkerHost](../../apps/inno-agent/src/agent/worker-host-rpc.ts) 转发，并在 [initializeAgentRuntime](../../apps/inno-agent/src/server/agent-runtime-bootstrap.ts) 的 `hostRpcDeps` 中校验参数并调用资源所有者。新增服务类别时同步更新 `HostRpcService`、`MasterHostRpcDeps` 和 `createMasterHostRpcDispatcher`。参见[通信协议](../architecture/protocol.md)。
4. 如涉及权限策略默认规则或需要新增斜杠命令，同步核对 `permission-system-config.ts` / `shared/inno-slash-commands.ts`。

## 3. 补测试（含反向用例）

按 [testing.md](../guidelines/testing.md) 至少覆盖：

- 正常执行路径与返回结构；
- 参数校验失败、工作区路径越界 / 符号链接逃逸拒绝；
- 涉及 `signal` 取消、超时、外部失败或宿主机 RPC 未配置时的拒绝行为与错误返回。
- Worker 工具要验证调用了预期代理，且没有在本地打开共享数据库。参考 [default-capabilities.test.ts](../../apps/inno-agent/src/bootstrap/default-capabilities.test.ts) 和 [worker-settings.integration.test.ts](../../apps/inno-agent/src/agent/worker-settings.integration.test.ts)。

## 4. 验证步骤

1. 运行新增/受影响工具的单测：`npx vitest run <path-to-tool-test>`。
2. 运行后端依赖方向守卫：`npx vitest run apps/inno-agent/src/architecture.test.ts`。
3. 运行全量快速门禁或构建：`npm run verify -- --profile quick` 与 `npm run build`（改了工具契约或 `worker-protocol.ts` 时加跑 `npm run test:integration`）。
4. 若工具面向用户可见或有配置开关，同步更新对应 `docs/features/` 文档与中英文 UI 文案。
