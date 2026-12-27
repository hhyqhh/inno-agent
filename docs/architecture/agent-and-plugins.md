# Agent Core & Plugin Architecture

Inno Agent builds on `@earendil-works/pi-coding-agent` without modifying the upstream SDK kernel. All learning behavior, domain tools, and runtime policies are wired through a single extension factory (`apps/inno-agent/src/agent/inno-extension.ts`).

## Extension & Runner Pipeline

- **`apps/inno-agent/src/agent/inno-extension.ts`**: Extension factory that registers model providers (`pi.registerProvider`), mounts domain tool groups (L1 learner, scheduler, L2 wiki, L3 recall, practice lab, document, OCR, Office UNO, skill-generator, and optional literature-review), hooks `before_agent_start` (prepending `INNO_SYSTEM_PROMPT` + L1 context pack + L3 recall + workspace `<workspace>/agent.md` & `<workspace>/.skills/`), hooks `session_start`, and persists `model_select` events.
- **`apps/inno-agent/src/agent/pi-runner.ts`**: Server-side facade around PI session APIs (`initSession`, `createNewSession`, `runPromptStreaming`, `completePromptOnce`, `switchModel`, etc.) shared by HTTP/SSE and channel dispatchers. Handles LLM API auto-retry with `auto_retry_start` / `auto_retry_end` SSE events.
- **`apps/inno-agent/src/agent/capabilities.ts`**: Defines `AgentCapabilityBundle` and `AgentCapabilityFactory` to decouple domain tool assembly, non-blocking boot warm-up, system/turn prompt injection, and `agent_end` hooks from SDK internals.
- **`apps/inno-agent/src/agent/system-prompt.ts`**: Defines `INNO_SYSTEM_PROMPT`.
- **`apps/inno-agent/src/agent/provider-sync.ts`**: Syncs configured providers into PI runtime and subagents.
- **`apps/inno-agent/src/agent/workspace-path-guard.ts`**: Path containment guard ensuring agent file operations stay within active workspace boundaries.
- **`apps/inno-agent/src/agent/question-bridge.ts`**: Bridges `ask_user_question` tool calls to the Web UI via `EventEmitter`.
- **`apps/inno-agent/src/agent/observability-extension.ts`**: Two-layer observability (session lifecycle/compaction + per-turn tool args/results/usage extraction) wrapped in `try/catch` so telemetry never breaks the agent loop (`logger.child({ module: "observability" })`).

### Boot-time Network Helpers

- **LLM Fetch Logger (`src/utils/fetch-logger.ts`)**: Wraps `globalThis.fetch` at startup in both `cli.ts` and `server.ts` with request correlation IDs (`seq/unixTimestamp`). Logs metadata only by default; request/response bodies (truncated to 8000/4000 chars) require `LOG_LLM_BODY=1`.
- **Proxy Bypass (`src/utils/proxy-bypass.ts`)**: Updates `NO_PROXY` at startup for providers configured with `bypassProxy: true`.

---

## Bundled Plugins & Jiti Integration

Bundled TS-only plugins (`@juicesharp/rpiv-todo`, `pi-web-access`, `@injaneity/pi-computer-use`, `pi-subagents`, `pi-mcp-adapter`) load at runtime via `jiti`.

### Permission System (`agent/permission-bridge.ts`, `agent/permission-system-config.ts`)

- Bridges `@gotgenes/pi-permission-system` `ask` verdicts to Web UI approval cards via the `inno-web` authorizer link (fail-closed: missing turn / timeout / abort → deny; supports in-process `allow_session` caching). Answered via `POST /api/chat/permission-response`.
- Writes default policy template to `<configDir>/extensions/pi-permission-system/config.json` on first run (`"*": allow` fallback for Inno tools, bash `ask` with read-only allowlist, computer-use side effects gated to `ask`, destructive commands & sensitive paths hard-denied).
- Modes (`plugins.permissionSystem.mode`): `default` / `auto` / `yolo`. Updating via `PUT /api/settings/permissions` writes the policy file asynchronously and triggers a resource reload. See [permissions-and-sandbox.md](../features/permissions-and-sandbox.md).

### Computer Use (`@injaneity/pi-computer-use`)

- Passive observation (`find_roots`, `observe_ui`, `search_ui`, `expand_ui`, `inspect_ui`, `read_text`, `wait_for`) is allowed by default; side-effect tools (`act_ui`, `launch_browser`, `navigate_browser`, `evaluate_browser`) require approval.
- Gate (`isComputerUseEnabled`): `plugins.computerUse.enabled` overrides; when unset, defaults to enabled **only** when `INNO_DESKTOP=1` (Electron desktop app).
- macOS caveat: installs a signed helper at `~/Applications/pi-computer-use.app` on first use and requires Accessibility + Screen Recording grants. Config lives in `<configDir>/extensions/pi-computer-use.json` or `<workspace>/.pi/computer-use.json`.

### Web Access (`agent/web-access-config.ts`)

- Writes managed default `<configDir>/web-search.json` (auto-upgrades legacy search-disabled defaults): renames `pi-web-access`'s `web_search` to `web_research` via `toolNames` so it coexists with Inno's built-in Tavily `web_search` (PI's tool registry is silent last-wins), and forces `workflow: "none"`.
- **Monorepo alias requirement (`resolvePiAiJitiAliases`)**: Root `node_modules` hoists `@earendil-works/pi-ai` 0.75.x (for `pi-web-ui`), which lacks `./compat`. `jiti` does literal path mapping and ignores package `exports`, so `web-access-config.ts` aliases `@earendil-works/pi-ai` and `@earendil-works/pi-ai/compat` explicitly to the backend's 1.x copy.
- Settings UI reads/writes credentials via `GET/PUT /api/settings/web-access`.

### Literature Review (`agent/literature-review-extension.ts`, `agent/literature-review-config.ts`, `agent/literature-citation-tool.ts`)

- Explicit opt-in via `plugins.literatureReview.enabled` (default `false`, restart required, Node >= 22.19). Wraps pinned `pi-literature-review` to provide multi-source paper search, open-access PDF retrieval, citation tracking, and grounded paper Q&A.
- Uses the configured PI chat model (`literatureReview.chatProvider`/`chatModel`) and a separate remote OpenAI-compatible embeddings endpoint (`literatureReview.embedding`, no Ollama fallback); stores working state under `<dataDir>/literature-review/`.
- Configured and connection-probed via `PUT /api/settings/literature-review` and `POST /api/settings/literature-review/test` (secrets masked in `/api/settings`). See [LITERATURE_REVIEW.md](../LITERATURE_REVIEW.md).

### Smart Compact (`agent/smart-compact-extension.ts`)

- Loads compiled `pi-smart-compact` in both CLI and server mode, falling back to native PI compaction on load failure or Node `< 22.19`. Controlled by `plugins.smartCompact.enabled` (default `true`).
- Managed defaults: `settled` auto-trigger, 80% prepare / 90% compact against a 330K cap, recoverable tool-output cleanup, zero-call summaries, agent tools disabled (`agentToolAccess: "disabled"`).
- **Important path quirk**: Upstream `pi-smart-compact` reads **only `~/.pi/agent/settings.json`** (ignoring `PI_CODING_AGENT_DIR`). Inno merges missing defaults there non-destructively without ever overwriting malformed JSON. Settings UI exposes `150k` / `300k` / `500k` presets (`PUT /api/settings/smart-compact`). `/compact-now` runs serialized compaction and appends a zero-usage assistant notification.

### Codemode (`plugins.codemode.enabled`)

- Default `false` (no desktop exception). Enables PI's QuickJS `codemode` tool for batching session tool calls inside permission/observability boundaries.
- Synced by `syncCodemodeDefaultTools` (`agent/pi-settings-sync.ts`) via `+codemode` in `<configDir>/settings.json` (`defaultTools`), toggled via `PUT /api/settings/codemode` (restart required).

### MCP (`pi-mcp-adapter`, `src/mcp/mcp-config-store.ts`, `agent/mcp-extension.ts`)

- Gated by `mcp.enabled` (default `false`, restart required).
- **Why `mcp-adapter.json` instead of `mcp.json`**: Pi ≥ 0.99's built-in MCP extension (auto-loaded by CLI `main()`) reads `<agentDir>/mcp.json`, and Inno sets `agentDir = configDir`. Naming the managed file `<configDir>/mcp-adapter.json` prevents Pi from starting MCP servers when `mcp.enabled` is `false`. `seedManagedMcpConfig` migrates legacy `mcp.json` on first boot.
- Managed through `GET /api/mcp` and `PUT/PATCH/DELETE /api/mcp/servers/:name` with cross-process file locking (`withFileLockAsync`).

### Sandbox (`pi-sandbox`)

- Optional OS-level isolation enabled via `--sandbox` (requires `ripgrep`). Reads `<configDir>/sandbox.json` (global) and `<workspaceDir>/.pi/sandbox.json` (project override) via `PI_CODING_AGENT_DIR`. See [permissions-and-sandbox.md](../features/permissions-and-sandbox.md).

### Subagents (`pi-subagents`)

- Enabled via `subagents.enabled` in `config.json`; provider credentials sync through `provider-sync.ts`.

---

## Domain Tools & Office Pipeline

- **Tool Schema Contract (`src/shared/define-inno-tool.ts`)**: All built-in domain tools declare parameters through `defineInnoTool` + `toolObj` (`@earendil-works/pi-schema`, open objects) and `StringEnum` (`@earendil-works/pi-ai`), matching `@earendil-works/pi-ai`'s runtime validator with full static inference and no direct `typebox` dependency.
- **Document & OCR tools**: `agent/document-tools.ts` (`@llamaindex/liteparse` parsing, uploads, preview) and `agent/ocr-tools.ts` (Baidu PaddleOCR-VL API via `ocrApi` config).
- **Practice Lab tools**: `agent/practice-tools.ts` (executes workspace commands and reads terminal run records).
- **Skill Generator**: `src/skill-generator/` (`trace.ts`, `tools.ts`, `store.ts`). See [skill-generator.md](../features/skill-generator.md).
- **Office Engine (`agent/office-tools.ts`, `src/office/`)**:
  - Tools: `office_engine_status`, `office_create_document` (restricted HTML for docx, slide DSL for pptx, row arrays for xlsx), `office_open_document`, `office_edit_document`, `office_render_document` (PDF + optional PNG rasterization via `pdf-render.ts`), `office_close_document`.
  - Backed by `src/office/uno-sidecar.ts` managing a shared `apps/inno-agent/scripts/uno-bridge.py` process (JSON-lines RPC over stdio → headless `soffice` over loopback UNO socket).
  - `src/office/engine-locator.ts` locates `soffice` / `python` asynchronously (`INNO_LIBREOFFICE_PATH` → bundled copy → dev staged copy → system install → PATH), blacklists LibreOffice 26.8.0 (CJK grid regression), and exports `prependLibreOfficeToPath` at boot.
  - macOS signing caveat: bundled LibreOffice Python carries a launch constraint and must be re-signed (`scripts/prepare-libreoffice.sh` ad hoc in dev, Developer ID in CI).
