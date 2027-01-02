# Agent Core & Plugin Architecture

Inno Agent builds on `@earendil-works/pi-coding-agent` without modifying the upstream SDK kernel. All learning behavior, domain tools, and runtime policies are wired through modular extensions (`apps/inno-agent/src/agent/extensions/`) and orchestrated by `TurnOrchestrator` over the multi-process `worker-pool` executor. Communication contracts live in [protocol.md](./protocol.md).

## Execution Modes, Orchestration & Extensions

- **`apps/inno-agent/src/agent/executor.ts`**: Unified `AgentExecutor` facade backed by `WorkerPoolExecutor` in production (with a lightweight `createIdleAgentExecutor()` placeholder prior to bootstrap or after shutdown).
- **`apps/inno-agent/src/agent/turn-orchestrator.ts`**: Shared turn orchestration and `StreamRegistry` lifecycle used across Web SSE, IM channels (`PersonalChannelDispatcher`), and `CronScheduler`.
- [SessionScheduler](../../apps/inno-agent/src/agent/execution/session-scheduler.ts) owns each session's FIFO queue and tracks in-flight operations during `quiesceSession`. Cancellation can return to the caller before the worker finishes, so the scheduler waits for the underlying queue slot to settle. A turn releases its worker before finalization and retains its session slot through any recovery writes.
- [TurnController](../../apps/inno-agent/src/agent/execution/turn-controller.ts) routes cancellation by turn ID. During startup it signals the pending acquisition. After dispatch it routes abort, steer, and steer cancellation to the owning worker. Completion, dispatch failure, and worker exit clear the binding.
- [TurnExecutor](../../apps/inno-agent/src/agent/execution/turn-executor.ts) runs prompts and manual compactions. It resolves the workspace and model, manages provider circuit breakers, and clears the active turn binding before returning the worker to the pool.
- [WorkerPoolExecutor](../../apps/inno-agent/src/agent/worker-pool.ts) connects the session scheduler and turn executor to the shared [WorkerPool](../../apps/inno-agent/src/agent/worker/worker-pool.ts). The pool owns capacity, prewarming, idle eviction, and restart backoff.
- [Worker dispatch](../../apps/inno-agent/src/agent/worker/worker-dispatch.ts) checks queue deadlines before each assignment, even if timeout callbacks are delayed. It normally prioritizes interactive requests and prefers session affinity within each lane. When no background job is running, the oldest queued background request can take priority after waiting 60 seconds or half the configured queue timeout, whichever is shorter. With no timeout, the threshold stays at 60 seconds. At any pool size, if the last assignment was a background job and an interactive request is waiting, the interactive lane gets the next slot. Aging preserves the background concurrency limit and never interrupts running work.
- A `WorkerLease` reserves one worker until the caller releases it. Releasing the same lease again has no effect, even when another turn has already acquired that worker. Context inspection skips the wait list. A subagent request for a running session uses its active worker without taking or releasing another lease.
- [WorkerProcess](../../apps/inno-agent/src/agent/worker/worker-process.ts) starts one [worker-entry.ts](../../apps/inno-agent/src/agent/worker-entry.ts) child, handles its IPC requests and deadlines, and settles outstanding operations on exit. The child calls Master services through [HostRpc](../../apps/inno-agent/src/agent/worker-host-rpc.ts).
- **`apps/inno-agent/src/agent/pi-session-runtime.ts` & `session-file-ops.ts`**: Instantiated per-runtime wrapper around PI `AgentSession` APIs (used inside Worker subprocesses and standalone Master model/skill lookup) plus stateless JSONL branch/session helpers.
- **`apps/inno-agent/src/agent/extensions/`**: Modular extension slices (`session-extensions.ts`, `workspace-context.ts`, `workspace-guard.ts`, `domain-tools.ts`, `bundled-plugins.ts`, `hook-context-isolation.ts`, `compaction-cache-policy.ts`) composed by `agent/inno-extension.ts`.
- **Runtime facades (`agent/pi-runner.ts`, `agent/inno-extension.ts`, `agent/observability-extension.ts`, `agent/mcp-extension.ts`)**: Thin delegates over `PiSessionRuntime` for Worker subprocesses, Master standalone helpers, and CLI TUI.
- **`apps/inno-agent/src/agent/capabilities.ts` & `side-completion.ts`**: `AgentCapabilityBundle` factory plus session-less side-channel completions (`completePromptOnce`, BTW, topic generation).
- **`apps/inno-agent/src/agent/system-prompt.ts` & `provider-sync.ts`**: `INNO_SYSTEM_PROMPT` and runtime provider/subagent credential sync.
- **`apps/inno-agent/src/agent/workspace-path-guard.ts`**: Path containment guard ensuring agent file operations stay within active workspace boundaries.
- **`apps/inno-agent/src/agent/question-bridge.ts`**: Bridges `ask_user_question` tool calls to the Web UI (multi-slot `Map` keyed by `turnId`/`questionId` in `worker-pool` mode; persisted via `StateDb` `operation_ledger`).

### Boot-time Network Helpers

- **LLM Fetch Logger (`src/utils/fetch-logger.ts`)**: Wraps `globalThis.fetch` at startup in both `cli.ts` and `server.ts` with request correlation IDs (`seq/unixTimestamp`). Logs only URL origin and path, size metadata where available, status and timing. Request and response bodies are never sampled.
- **Proxy Bypass (`src/utils/proxy-bypass.ts`)**: Updates `NO_PROXY` at startup for providers configured with `bypassProxy: true`.

---

## Bundled Plugins & Jiti Integration

Compiled plugins (`pi-smart-compact`, `pi-web-access`, `pi-subagents`) load via native ESM, while remaining TS-only plugins (`@juicesharp/rpiv-todo`, `@gotgenes/pi-permission-system`, `@injaneity/pi-computer-use`, `pi-mcp-adapter`, `pi-sandbox`, `pi-literature-review`) load at runtime via the shared `jiti` loader (`agent/plugin-loader.ts`). All internal-path / TS plugins are pinned to exact versions in `apps/inno-agent/package.json` with contract smoke tests in `agent/upstream-contracts.test.ts`; `reloadResources()` clears the shared `jiti` loader cache via `clearSharedPluginLoaderCache()`.

### Permission System (`agent/permission-bridge.ts`, `agent/permission-system-config.ts`)

- Bridges `@gotgenes/pi-permission-system` `ask` verdicts to Web UI approval cards via the `inno-web` authorizer link (fail-closed: missing turn / timeout / abort → `deny`; supports multi-slot `(sessionId, turnId, requestId)` routing in `worker-pool` mode, Master-side in-process `allow_session` caching, and `StateDb` `operation_ledger` replay lookup). Answered via `POST /api/chat/permission-response`.
- Writes default policy template to `<configDir>/extensions/pi-permission-system/config.json` on first run (`"*": allow` fallback for Inno tools, bash `ask` with read-only allowlist, computer-use side effects gated to `ask`, destructive commands & sensitive paths hard-denied).
- Modes (`plugins.permissionSystem.mode`): `default` / `auto` / `yolo`. Updating via `PUT /api/settings/permissions` writes the policy file asynchronously and triggers a resource reload (`config:sync` in `worker-pool`). See [permissions-and-sandbox.md](../features/permissions-and-sandbox.md).

### Extension Lifecycle (`worker-pool`)

Master prepares PI and plugin files before publishing a configuration snapshot. Workers read the effective PI settings into an in-memory `SettingsManager` so model and thinking-level changes stay local. Malformed files are left untouched when initializing `defaultTools` and provider timeouts.

Master tracks the Providers it exports for subagents with `__inno_managed` on individual entries in `models.json`. Deleting a managed Provider or disabling subagents removes the managed copies, including credentials. User entries survive. A legacy file-wide marker alone cannot establish ownership of a deleted Provider. Review legacy entries manually if the original Provider has already been removed from `config.json`.

When a settings request revokes credentials, Master removes the managed copies before committing the new configuration. A removal failure leaves the previous configuration in place so the request can be retried. If an external edit, an unreadable file or a conflicting user-owned Provider ID prevents synchronization, Master disables subagents in the runtime snapshot and preserves the on-disk setting. The CLI skips subagent registration. Repair `models.json` or resolve the ID conflict, then re-enable subagents in Settings.

- Via `GET /api/plugins` (`server/routes/plugins.ts`), `office-engine`, `computer-use`, and `codemode` report `activation: "session-reload"` and `restartRequired: false`. `server-app.ts` tracks a worker extension fingerprint (`officeEngine`, `computerUse`, `codemode`, `smartCompact`, `literatureReview`, `todo`, `webAccess`, `permissionSystem`, `subagents`) inside `configStore.onSync` and invokes `WorkerPoolExecutor.markWorkersStale()`, immediately recycling idle workers and retiring busy workers after their active turn; `worker-entry.ts` also syncs LibreOffice configured paths on init/`config:sync`, while `McpHub.reload()` already handles `mcp.enabled` changes.

### Computer Use (`@injaneity/pi-computer-use`)

- Passive observation (`find_roots`, `observe_ui`, `search_ui`, `expand_ui`, `inspect_ui`, `read_text`, `wait_for`) is allowed by default; side-effect tools (`act_ui`, `launch_browser`, `navigate_browser`, `evaluate_browser`) require approval.
- Gate (`isComputerUseEnabled`): `plugins.computerUse.enabled` overrides; when unset, defaults to enabled **only** when `INNO_DESKTOP=1` (Electron desktop app).
- macOS caveat: installs a signed helper at `~/Applications/pi-computer-use.app` on first use and requires Accessibility + Screen Recording grants. Config lives in `<configDir>/extensions/pi-computer-use.json` or `<workspace>/.pi/computer-use.json`.

### Web Access (`agent/web-access-config.ts`)

- Writes managed default `<configDir>/web-search.json` (auto-upgrades legacy search-disabled defaults): renames `pi-web-access`'s `web_search` to `web_research` via `toolNames` so it coexists with Inno's built-in Tavily `web_search` (PI's tool registry is silent last-wins), and forces `workflow: "none"`.
- Settings UI reads/writes credentials via `GET/PUT /api/settings/web-access`.

### Literature Review (`agent/literature-review-extension.ts`, `agent/literature-review-config.ts`, `agent/literature-citation-tool.ts`)

- Explicit opt-in via `plugins.literatureReview.enabled` (default `false`, `session-reload` via worker pool recycling, Node >= 22.19). Wraps pinned `pi-literature-review` to provide multi-source paper search, open-access PDF retrieval, citation tracking, and grounded paper Q&A.
- Uses the configured PI chat model (`literatureReview.chatProvider`/`chatModel`) and a separate remote OpenAI-compatible embeddings endpoint (`literatureReview.embedding`, no Ollama fallback); stores working state under `<dataDir>/literature-review/`.
- Configured and connection-probed via `PUT /api/settings/literature-review` and `POST /api/settings/literature-review/test` (secrets masked in `/api/settings`). See [LITERATURE_REVIEW.md](../LITERATURE_REVIEW.md).

### Smart Compact, Cache Policy & Hook Isolation (`agent/smart-compact-extension.ts`, `agent/extensions/`)

- Loads compiled `pi-smart-compact` in both CLI and server mode, falling back to native PI compaction on load failure or Node `< 22.19`. Controlled by `plugins.smartCompact.enabled` (default `true`).
- Managed defaults: `settled` auto-trigger, 80% prepare / 90% compact against a 330K cap, recoverable tool-output cleanup, zero-call summaries, agent tools disabled (`agentToolAccess: "disabled"`).
- **Settings path**: `pi-smart-compact@^11.2.0` honors `PI_CODING_AGENT_DIR/settings.json` (falling back to `~/.pi/agent/settings.json` only when unset). Inno merges missing defaults there non-destructively without ever overwriting malformed JSON. Settings UI exposes `150k` / `300k` / `500k` presets (`PUT /api/settings/smart-compact`). `/compact-now` runs serialized compaction and appends a zero-usage assistant notification.
- **Cache-friendly compaction (`extensions/compaction-cache-policy.ts`)**: Enforces `CACHE_FRIENDLY_COMPACTION_RULES` (`settled` triggers, volatile-after-static `systemPrompt` ordering via `isCacheFriendlySectionOrder`, and active-tool signature preservation/restoration across `session_before_compact` -> `session_compact`) so KV prefix caches stay warm after compaction.
- **Hook `systemMessage` isolation (`extensions/hook-context-isolation.ts`)**: Subscribes to `pi.on("context", ...)` to exclude UI/hook system banners (`inno:hook:*`, `details.isolateFromModelContext`, and background `compaction`/`scheduler`/`interrupted` notification receipts; `btw` bring-back stays in context) from LLM requests while keeping them persisted in session history for Web/TUI display.

### Codemode & Progressive Tool Search (`plugins.codemode.enabled`, `createToolSearchExtension`)

- **Progressive tool loading (`tool_search`)**: Enabled by default in both `session-extensions.ts` and `cli.ts` (`createToolSearchExtension()`), synced alongside `+codemode` via `syncProgressiveDefaultToolsAsync` (`agent/pi-settings-sync.ts`) into `<configDir>/settings.json` (`defaultTools`). Core everyday tools (L1/L2/L3 core, `parse_document`, `web_search`, `ask_user_question`, `todo`, `tool_search`) stay eager, while specialized domain and plugin tools (`office_*`, `ocr`, `scheduler`, `practice`, `skill-generator`, `learner-profile`, `l2_lint`, `channel`, `literature-review`, `computer-use`) register with `exposure: "deferred"` and a `namespace` so they activate on demand via `tool_search`.
- **Codemode (`plugins.codemode.enabled`)**: Default `false` (no desktop exception). Enables PI's QuickJS `codemode` tool (`store`/`load` branch-isolated entries via `codemode-store`), gates `models` access when `isCodemodeReadOnly(config)` is true, and enforces read-only nested calls via `codemode-guard.ts` by walking the `parentToolCallId` ancestor chain (so concurrent top-level mutating tool calls are not blocked).

### MCP (`pi-mcp-adapter`, `src/mcp/mcp-config-store.ts`, `src/mcp/mcp-hub.ts`, `agent/mcp-extension.ts`)

- Gated by `mcp.enabled` (default `false`).
- In `worker-pool` mode, Master owns a shared `PiMcpAdapterHub` (`src/mcp/mcp-hub.ts`, initialized in `server/agent-runtime-bootstrap.ts`) and forwards tool descriptors (`RemoteToolDescriptor` with preserved `exposure` and `namespace`) to Workers with `disableLocalMcp: true`, routing tool calls through `host_rpc: mcp` (avoiding duplicate stdio MCP server processes per Worker). `deferred` and `codemode` MCP tools stay inactive until discovered via `tool_search` or `codemode`'s `searchTools()`, preventing initial prompt bloat. CLI sessions load `agent/mcp-extension.ts` directly.
- **Why `mcp-adapter.json` instead of `mcp.json`**: Pi ≥ 0.99's built-in MCP extension (auto-loaded by CLI `main()`) reads `<agentDir>/mcp.json`, and Inno sets `agentDir = configDir`. Naming the managed file `<configDir>/mcp-adapter.json` prevents Pi from starting MCP servers when `mcp.enabled` is `false`. `seedManagedMcpConfig` migrates legacy `mcp.json` on first boot.
- Managed through `GET /api/mcp` and `PUT/PATCH/DELETE /api/mcp/servers/:name` with cross-process file locking (`withFileLockAsync`).

### Sandbox (`pi-sandbox`)

The CLI and Agent Worker use [loadRequiredSandboxExtension](../../apps/inno-agent/src/agent/extensions/sandbox-loader.ts). With `--sandbox`, a missing package or invalid extension export stops session startup before PI runs.

- Optional OS-level isolation enabled via `--sandbox` (requires `ripgrep`). Reads `<configDir>/sandbox.json` (global) and `<workspaceDir>/.pi/sandbox.json` (project override) via `PI_CODING_AGENT_DIR`. See [permissions-and-sandbox.md](../features/permissions-and-sandbox.md).

### Subagents (`pi-subagents`)

- Enabled via `subagents.enabled` in `config.json`; provider credentials sync through `provider-sync.ts`.

---

## Domain Tools & Office Pipeline

- **Tool Schema Contract & Annotations (`src/shared/define-inno-tool.ts`)**: All built-in domain tools declare parameters through `defineInnoTool` + `toolObj` (`@earendil-works/pi-schema`, open objects) and `StringEnum` (`@earendil-works/pi-ai`), attach structured safety/idempotency metadata (`InnoToolAnnotations`: `readOnly`, `idempotent`, `destructive`, `external`, readable via `getInnoToolAnnotations()`), enforce a fallback per-text-block output truncation cap (120,000 chars, configurable via `maxOutputChars`), and delegate core execution to pure async kernels (`executeParseDocument`, `executeTavilySearch`, `executeOcrImage`, `executeCreatePracticeLab`, `executeL3Recall`) decoupled from PI wrapper closures.
- **Document & OCR tools**: `agent/document-tools.ts` (`@llamaindex/liteparse` parsing with `startPage`/`maxPages`/`maxChars` pagination and bounded PDF screenshot batches, uploads, preview) and `agent/ocr-tools.ts` (Baidu PaddleOCR-VL API via `ocrApi` config with `offset`/`maxChars` pagination).
- **Practice Lab tools**: `agent/practice-tools.ts` (executes workspace commands and reads terminal run records).
- **Skill Generator**: `src/skill-generator/` (`trace.ts`, `tools.ts`, `store.ts`). See [skill-generator.md](../features/skill-generator.md).
- **Office Engine (`agent/office-tools.ts`, `src/office/`)**:
  - Tools: `office_engine_status`, `office_create_document` (restricted HTML for docx, slide DSL for pptx, row arrays for xlsx), `office_open_document`, `office_edit_document`, `office_render_document` (PDF + optional PNG rasterization via `pdf-render.ts`), `office_close_document`.
  - Backed by `src/office/uno-sidecar.ts` managing a shared `apps/inno-agent/scripts/uno-bridge.py` process (JSON-lines RPC over stdio → headless `soffice` over loopback UNO socket).
  - `src/office/engine-locator.ts` locates `soffice` / `python` asynchronously (`INNO_LIBREOFFICE_PATH` → bundled copy → dev staged copy → system install → PATH), blacklists LibreOffice 26.8.0 (CJK grid regression), and exports `prependLibreOfficeToPath` at boot.
  - macOS signing caveat: bundled LibreOffice Python carries a launch constraint and must be re-signed (`scripts/prepare-libreoffice.sh` ad hoc in dev, Developer ID in CI).
