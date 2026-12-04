# HTTP Server, Workspaces, Terminal & Web UI

## HTTP Server (`apps/inno-agent/src/server.ts`)

Plain Node `http.createServer` acting as the composition root (no HTTP framework).

- **Routing**: URL-prefix lookup table in `src/server/route-dispatch.ts` dispatching to domain handlers under `src/server/routes/` (`chat`, `wiki`, `workspaces`, `skills`, `plugins`, `channels`, `jobs`, `checkins`, `sessions`, `settings`, `learner`, `practice`, `presets`, `commands`, `btw`, `search`, `mcp`, `fonts`). `/api/sessions` chains sessions → workspaces.
- **Session Parsing & Metadata**: Shared presentation parser lives in `src/shared/session-parser.ts` (async readers + revision cache); sidecar stores live under `src/server/` (`session-metadata-store.ts`, `workspace-activity-store.ts`, `config-store.ts`, `skill-registry.ts`, `archive-importer.ts`, `skill-display-copy.ts`, `queue-guard.ts`).
- **Static & Streaming**: `src/server/static-serve.ts` serves `apps/inno-agent/web/dist` asynchronously with Brotli/gzip sibling negotiation and immutable cache headers for hashed assets. Every request gets an `x-request-id` header and single-line access log (`info` for `/api/*`, `debug` for static/health).
- **Graceful Shutdown**: `createGracefulShutdownHandler` (`src/utils/process-fallback.ts`) handles `SIGTERM`/`SIGINT`, closes terminal WebSockets with code `1001`, flushes pending JSON writes, closes servers, and force-exits after 8 s (Electron waits up to 4.5 s on `before-quit`).
- **Key Streaming & Side-Question Endpoints**:
  - `POST /api/chat/stream` & `GET /api/chat/events/:id` (SSE replay via in-memory `SessionEventBroadcaster`);
  - `POST /api/btw/ask` (stateless side question over recent session digest; never touches transcript or prompt queue) and `POST /api/btw/bring-back` (appends Q/A as assistant notification);
  - `GET /api/search` (literal, case-insensitive, paginated 12-item search reading live session/wiki/workspace files directly without L2/L3 index lag);
  - WebSocket upgrade on `/api/terminal` for `xterm.js`.

---

## Workspaces & Terminal / Practice Lab

- **Workspace Management (`src/workspace/workspace-registry.ts`)**: Persists `WorkspaceMeta` (`id`, `name`, `path`, `temp`) in `workspaces.json`. Default workspace is invocation CWD; temp workspaces are cleaned up after one-off tasks.
- **Terminal & Practice Lab (`src/terminal/`)**: `terminal-session-manager.ts` manages PTY sessions via `node-pty` (`local-pty-backend.ts`), and `run-record-store.ts` persists command outputs readable by `agent/practice-tools.ts`. `web/src/react/terminal/RunButton.tsx` maps file extensions to default run commands.

---

## Web UI (`apps/inno-agent/web/src/`)

Hybrid React 19 + legacy Lit (mounts `main.tsx` → `react/App.tsx`). All new components live under `web/src/react/`, with shared UI primitives exported from `web/src/react/ui/index.ts`.

- **State & API Layer**: Framework-agnostic `EventEmitter` stores in `web/src/stores/` (`chat-store`, `sessions-store`, `jobs-store`, `skills-store`, `settings-store`, `workspace-store`, `workspaces-store`, `learner-store`, `notebook-store`, `terminal-store`, `theme-store`, `app-store`, `plugins-store`, `btw-store`). Components subscribe via `hooks.ts`; stores never call `fetch` directly and delegate HTTP/SSE to `web/src/api/` (`client.ts` wrapper).
- **Theme & i18n**: Light/dark CSS variables in `web/src/themes.css` (`localStorage` key `inno.theme`, synced via `PUT /api/settings/theme`). `i18next` + `react-i18next` in `web/src/i18n/` (`zh-CN` default + `en`, `localStorage` key `inno.locale`).
- **Office Preview & Editors**:
  - DOCX: `@silurus/ooxml` Canvas/WASM preview (default) + LibreOffice PDF.js fallback; in-place editing via `@docx-editor.dev/*` (`WordEditor`).
  - XLSX / PPTX: Univer / ExcelJS (`univer-xlsx.ts`) and embedded PPTist (`scripts/prepare-pptist.sh`), wrapped in `OfficeEditorSession` and exported via `OfficeEditorHandle` with `.backup-` safety copies on overwrite. See [workspace-and-office-editors.md](../features/workspace-and-office-editors.md).

### Vite Config (`apps/inno-agent/web/vite.config.ts`)

- **`stubLmStudioPlugin`**: Stubs unused `@lmstudio/sdk` (pulled by `pi-web-ui`).
- **`link-katex-fonts`**: Symlinks `@earendil-works/pi-web-ui/dist/fonts` → `katex/dist/fonts`.
- **`inno-dev-upload-api`**: Dev middleware handling `POST /api/l2/raw/upload`.
- **`precompressStaticAssetsPlugin`**: Generates `.br`/`.gz` siblings when `INNO_PRECOMPRESS=1` (off in local dev for speed; on in `Dockerfile`).
- **`manualChunks`**: Splits `codemirror`, `markdown-editor`, `cytoscape`, and `katex`.
- **IPv4 Proxy Gotcha**: Dev server on `:5173` proxies `/api` and `/health` to `http://127.0.0.1:3000` (literal IPv4 rather than `localhost`, which can resolve to `::1` on Windows and cause 502s).

---

## Logger (`apps/inno-agent/src/logger.ts`)

Pino logger with daily rotation (`DailyRotateStream`) writing lazily on first log to `<INNO_DATA_DIR>/log/server-YYYY-MM-DD.log`. Uses `pino-caller` (mapped via `source-map-support/register`) and `LOG_LEVEL` (default `"info"`). Injects warning sink into `storage/file-store.ts`.
