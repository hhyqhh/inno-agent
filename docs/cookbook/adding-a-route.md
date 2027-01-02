# Cookbook：新增后端 HTTP 路由

面向后端贡献者的逐文件操作清单。通信与鉴权架构见 [server-and-web.md](../architecture/server-and-web.md) 与 [protocol.md](../architecture/protocol.md)。

## 前置约定

- **严禁在请求路径使用同步文件/进程 API**（`readFileSync`、`writeFileSync`、`spawnSync` 等），统一用 `node:fs/promises` 与 `src/storage/file-store.ts` 的 `*Async` 接口；违反时 `no-sync-fs.test.ts` 与 Biome `noRestrictedImports` 会挂。
- 路由模块不得在 `register*Routes()` 顶层解构启动期懒初始化的 store（`route-registration.test.ts` 会用抛出异常的 getter 捕获此问题）。

## 1. 声明请求体 Schema

在 `apps/inno-agent/src/server/route-schemas.ts` 新增 `@earendil-works/pi-schema` schema：

- 对象 schema 使用文件内的 `openObj(...)`（保留 `{ open: true }`，避免破坏旧客户端附加字段）；动态松散对象复用 `JsonObjectSchema`。
- 不直接引入 `typebox`。

## 2. 实现并注册路由模块

1. 在 `apps/inno-agent/src/server/routes/` 新增 `<domain>.ts`（或扩写已有模块），导出 `register<Domain>Routes(app, ctx)` 与 `<Domain>RouteContext`。
2. 新模块在 `apps/inno-agent/src/server/routes/index.ts` 中加入 `RouteContexts` 并在 `registerRoutes(app, ctx)` 内注册；若为子模块挂载在父路由下，同步更新 `apps/inno-agent/src/server/route-registration.test.ts` 的 `SUB_ROUTE_OWNERS`。
3. 路由若依赖 Agent 运行时，挂载 `requireAgent` 中间件，并同步更新 `route-registration.test.ts` 的 `EXPECTED_AGENT_ROUTES`。
4. 若新增带正则约束的路径参数 `:name{regex}`，同步在 `apps/inno-agent/src/server/route-auth-coverage.test.ts` 的 `CONSTRAINED_PARAM_SAMPLES` 登记样本值。
5. 若为公开免鉴权 / 豁免 Host-Origin / 允许 `HEAD` / bootstrap 前可达诊断端点，必须有明确理由并同步 `http-app.ts` 与 `route-auth-coverage.test.ts` 中的对应集合（默认保持最小集合）。
6. SSE 端点须带心跳并在 `close`/`error` 时释放订阅与定时器；路径参数涉及文件系统时统一经 `src/utils/path-safety.ts` 校验。

## 3. 补测试与同步路由表

1. 新增或更新 `apps/inno-agent/src/server/routes/<domain>.test.ts`，覆盖正常路径、畸形输入（400）、越界/未授权拒绝（401/403）与并发冲突（409，如适用）。
2. 在 [apps/inno-agent/README.md](../../apps/inno-agent/README.md) 同步更新 API 路由表。
3. 若路由改动或移除已有对外接口，同一 PR 更新 [breaking-changes.md](../guidelines/breaking-changes.md)。

## 4. 验证步骤

1. 运行路由边界守卫与单测：
   `npx vitest run apps/inno-agent/src/server/route-auth-coverage.test.ts apps/inno-agent/src/server/route-registration.test.ts apps/inno-agent/src/server/routes/no-sync-fs.test.ts apps/inno-agent/src/server/routes/<domain>.test.ts`
2. 运行后端依赖方向守卫：`npx vitest run apps/inno-agent/src/architecture.test.ts`。
3. 运行 `npm run lint` 与 `npm run build`（若涉及真实 HTTP/SSE 或 WorkerPool 交互，加跑 `npm run test:integration`）。
