# HTTP Server, Workspaces, Terminal & Web UI

## HTTP Server (`apps/inno-agent/src/server.ts` & `src/server-app.ts`)

Thin process entrypoint (`src/server.ts`, handling CLI args, proxy dispatcher, shutdown deadlines, parent watchdog) wraps `createServerApp` (`src/server-app.ts`), which composes a Hono HTTP application (`src/server/http-app.ts` + `@hono/node-server` + `src/server/hono-helpers.ts`) on Node's HTTP server (also hosting static assets, SSE streams, and `/api/terminal` WebSocket upgrades):

- **Routing, Security & Validation**: Domain routers under `src/server/routes/` (`chat`, `chat-stream`, `wiki`, `workspaces`, `workspace-files`, `workspace-preview`, `workspace-private-skills`, `skills`, `plugins`, `channels`, `jobs`, `checkins`, `sessions`, `settings`, `settings-providers`, `settings-ui`, `learner`, `practice`, `presets`, `commands`, `btw`, `search`, `mcp`, `fonts`) mount through `src/server/routes/index.ts`. Security middleware enforces Host/Origin DNS-rebinding checks and Bearer/query API token auth; high-traffic write routes validate JSON bodies with `@earendil-works/pi-schema` (`openObj` in `src/server/route-schemas.ts`). `/readyz` and `/api/diagnostics` (JSON + Prometheus) + `/api/diagnostics/bundle` report readiness and telemetry.
- **Bootstrap & State Bridges**: `src/server/agent-runtime-bootstrap.ts` initializes standalone Master runtime (`initStandaloneRuntime`), shared `PiMcpAdapterHub`, and `WorkerPoolExecutor`, plus `PersonalChannelDispatcher` and `CronScheduler`. `src/server/state-bridges.ts` connects `StreamRegistry`, `QuestionBridge`, and `PermissionBridge` to `StateDb`.
- **Session Parsing & Metadata**: Shared presentation parser lives in `src/shared/session-parser.ts` (async readers + revision cache); sidecar stores live under `src/server/` (`session-metadata-store.ts`, `workspace-activity-store.ts`, `config-store.ts`, `skill-registry.ts`, `archive-importer.ts`, `skill-display-copy.ts`, `attachments-store.ts`).
- **Static & Streaming**: `src/server/static-serve.ts` serves `apps/inno-agent/web/dist` asynchronously with Brotli/gzip sibling negotiation and immutable cache headers for hashed assets. Every request gets an `x-request-id` header and single-line access log (`info` for `/api/*`, `debug` for static/health).
- **Graceful Shutdown**: `createGracefulShutdownHandler` (`src/utils/process-fallback.ts`) handles `SIGTERM`/`SIGINT`, closes terminal WebSockets with code `1001`, shuts down `WorkerPoolExecutor` / `McpHub` / `StateDb`, flushes pending JSON writes, drains Worker callbacks before closing L2 and L3 SQLite handles, and respects Desktop's bounded exit budget (< 4.5 s in Electron).
- **Key Streaming & Side-Question Endpoints**: Detailed SSE/IPC/Bridge contracts are documented in [protocol.md](./protocol.md).
  - `POST /api/chat/stream` & `GET /api/chat/events/:id` (SSE replay via `SessionEventBroadcaster` / `StreamRegistry`);
  - `POST /api/btw/ask`, `POST /api/btw/ask/stream`, `GET/PUT /api/btw/state/:sessionId`, and `POST /api/btw/bring-back`;
  - `GET /api/search` (literal, case-insensitive, paginated 12-item search reading live session/wiki/workspace files directly without L2/L3 index lag);
  - WebSocket upgrade on `/api/terminal` for `xterm.js`.

---

## Workspaces & Terminal / Practice Lab

- **Workspace Management (`src/workspace/workspace-registry.ts`)**: Persists `WorkspaceMeta` (`id`, `name`, `path`, `temp`) in `workspaces.json`. Default workspace is invocation CWD; temp workspaces are cleaned up after one-off tasks.
- **Terminal & Practice Lab (`src/terminal/`)**: `terminal-session-manager.ts` manages PTY sessions via `node-pty` (`local-pty-backend.ts`), and `run-record-store.ts` persists command outputs readable by `agent/practice-tools.ts`. `web/src/react/terminal/RunButton.tsx` maps file extensions to default run commands. Switching sessions clears the run selection and output and cancels outstanding list and detail requests. The panel accepts details only for the selected run in the current session.

---

## Web UI (`apps/inno-agent/web/src/`)

React 19 + Tailwind 4 application (`main.tsx` → `react/App.tsx`), using React-native `Streamdown` + KaTeX rendering without legacy `pi-web-ui` / `mini-lit` / Lit dependencies (see [web/AGENTS.md](../../apps/inno-agent/web/AGENTS.md)). All components live under `web/src/react/`, with shared UI primitives exported from `web/src/react/ui/index.ts`. The desktop toolbar (`DesktopWindowChrome.tsx` + `DesktopWindowControls` + `BtwHeaderControl.tsx`) uses a 3-column CSS Grid layout, active chat and BTW composers share `chat/AiDisclaimer.tsx`, and domain stylesheets under `styles/*.css` isolate component overrides inside `@layer components` where appropriate to respect Tailwind v4 cascade order.

- **State, API & Showcase Reuse**: **Zustand v5** (`zustand`) stores in `web/src/stores/` (`chat-store`, `sessions-store`, `jobs-store`, `skills-store`, `settings-store`, `workspace-store`, `workspaces-store`, `learner-store`, `notebook-store`, `terminal-store`, `theme-store`, `app-store`, `plugins-store`, `btw-store`, `mcp-store`, `home-shortcuts-store`, `navigation-history`, `window-expansion`). `chat-store.ts` delegates streaming, history, follow-ups, interactions, queues, job stream adaptation, and file-preview coordination to sibling `chat-*.ts` modules. Stores never call `fetch` directly and delegate HTTP/SSE to `web/src/api/` (`client.ts` wrapper); layer boundaries are enforced by `web/src/platform/web-boundaries.test.ts`. Components under `web/src/react/chat/` must stay props-driven so `apps/showcase/` can reuse them via `@inno-web`.
- **Theme & i18n**: Light/dark CSS variables in `web/src/themes.css` (`localStorage` key `inno.theme`, synced via `PUT /api/settings/theme`). `i18next` + `react-i18next` in `web/src/i18n/` (`zh-CN` default + `en`, `localStorage` key `inno.locale`).
- **Panel recovery** keeps render and JSON parsing errors within the affected panel. When an online browser reports a lazy module or stylesheet load failure, automatic recovery and manual retries share one reload attempt per 15 seconds. Offline clients and clients without session storage retry locally.
- **Office Preview & Editors**:
  - DOCX: `@silurus/ooxml` Canvas/WASM preview (default) + LibreOffice PDF.js fallback; in-place editing via `@docx-editor.dev/*` (`WordEditor`).
  - XLSX / PPTX use IronCalc and embedded PPTist. `OfficeEditorSession` hosts each editor and saves bytes exported through `OfficeEditorHandle`. [Workspace and Office editors](../features/workspace-and-office-editors.md)

### Vite Config (`apps/inno-agent/web/vite.config.ts`)

- **`patchWordEditor*`**: Pre-transforms (`word-editor-render-compat`, `word-editor-math-compat`) applied identically in dev and build for `@docx-editor.dev/*`.
- **`precompressStaticAssetsPlugin`**: Generates `.br`/`.gz` siblings when `INNO_PRECOMPRESS=1` (off in local dev for speed; on in `Dockerfile`).
- **`manualChunks`**: Splits `markdown-editor`, `cytoscape`, `katex`, and `xlsx` (Vite 8 Rolldown).
- **IPv4 Proxy Gotcha**: Dev server on `:5173` proxies `/api` and `/health` to `http://127.0.0.1:3000` (literal IPv4 rather than `localhost`, preserving `Host` header without `changeOrigin` so backend Origin/Host checks pass).

---

## Logger & Local Telemetry (`apps/inno-agent/src/logger.ts`, `src/telemetry/local-telemetry.ts`)

- **Logger**: Pino logger with daily rotation (`DailyRotateStream`) writing lazily on first log to `<INNO_DATA_DIR>/log/server-YYYY-MM-DD.log`. Uses `pino-caller` (mapped via `source-map-support/register`) and `LOG_LEVEL` (default `"info"`). Injects warning sink into `storage/file-store.ts`.
- **Local Telemetry**: In-process `@earendil-works/pi-telemetry` adapter (`src/telemetry/local-telemetry.ts`) recording typed counters, gauges, duration histograms, and a bounded `StoredSpan` ring buffer without requiring an external collector. Active span `traceId`/`spanId` are automatically propagated into `logger.ts`'s `AsyncLocalStorage` `LogContext` (so `server-YYYY-MM-DD.log` lines carry trace IDs), and metrics/spans are exposed via `/api/diagnostics` (JSON and Prometheus exposition text).
