# Storage, Memory & Content Hub

## Storage Layer (`apps/inno-agent/src/storage/file-store.ts`)

`file-store.ts` is the sole JSON/JSONL persistence layer and has zero dependencies on sibling modules (enforced by `architecture.test.ts`):

- **Atomic writes**: Unique `<path>.<pid>.<uuid>.tmp` + `rename` (`writeJson`, `writeText`, `writeJsonAsync`, `writeTextAsync`), with optional `mode` (e.g., `0o600` for credential files).
- **Cross-process file locking**: Cooperative `O_CREAT | O_EXCL` `.lock` files via `withFileLockAsync` and `updateJsonLockedAsync` / `scheduleJsonUpdate` so CLI, HTTP server, and Electron safely share `INNOAGENT_BASE_HOME` / `dataDir`.
- **Cache invalidation**: `size:mtimeMs` stamps (`getFileRevision`, `getFileRevisionAsync`).
- **Hot-path constraint**: Request-time routes and helpers must use `*Async` APIs only (guarded by `server/routes/no-sync-fs.test.ts`).

---

## Extensible Memory Framework (`apps/inno-agent/src/memory/`, `src/agent/capabilities.ts`)

`innoagent-base` ships with a pluggable `AgentCapabilityFactory` / `AgentCapabilityBundle` extension boundary (`src/bootstrap/default-capabilities.ts`) plus **L3 Cross-Conversation Recall** (`src/memory/l3/`):

- **L3 Cross-Conversation Recall (`src/memory/l3/`)**:
  - Gated by `memory.l3Enabled` (default `true`).
  - Indexes PI session JSONL files into SQLite (`node:sqlite` + FTS5) for lexical retrieval (`sqlite-store.ts` handles schema migrations and WAL locking; `indexer.ts` extracts the active conversation branch asynchronously; `recall.ts` enforces length/relevance thresholds for `l3_recall`; `l3-tools.ts` serializes backfill/updates).
  - Gracefully disables when `node:sqlite`/FTS5 is unavailable. Note: UI keyword search (`/api/search`) reads current session and workspace files directly rather than the L3 index so recent edits and exact substrings match immediately.
- **Adding Custom Domain Memory**: Downstream vertical agents can register additional memory layers or profile stores as `AgentCapabilityFactory` modules in `src/bootstrap/default-capabilities.ts` without modifying `inno-extension.ts` or `pi-runner.ts`.

---

## Content Hub (`apps/inno-agent/src/content-source/`)

- **Remote Skill Library (`src/content-source/`)**: Fetches remote skills (`SKILL.md` + supporting files) over two transports: `github` (`github-source.ts`, uses optional PAT) or self-hosted `bundle` (`bundle-source.ts`, zero-dependency server in `scripts/content-hub-server/server.mjs`).
- Configured via `contentHub` in `config.json` or **Settings → Integrations** (`PUT /api/settings/content-hub`).
