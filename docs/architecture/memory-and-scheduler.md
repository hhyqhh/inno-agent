# Memory, Storage, Scheduler & Channels

## Storage Layer (`apps/inno-agent/src/storage/file-store.ts`)

`file-store.ts` is the sole JSON/JSONL persistence layer and has zero dependencies on sibling modules (enforced by `architecture.test.ts`):

- **Atomic writes**: Unique `<path>.<pid>.<uuid>.tmp` + `rename` (`writeJson`, `writeText`, `writeJsonAsync`, `writeTextAsync`), with optional `mode` (e.g., `0o600` for credential files).
- **Cross-process file locking**: Cooperative `O_CREAT | O_EXCL` `.lock` files via `withFileLockAsync` and `updateJsonLockedAsync` / `scheduleJsonUpdate` so CLI, HTTP server, and Electron safely share `INNO_HOME` / `dataDir`.
- **Cache invalidation**: `size:mtimeMs` stamps (`getFileRevision`, `getFileRevisionAsync`).
- **Hot-path constraint**: Request-time routes and helpers must use `*Async` APIs only (guarded by `server/routes/no-sync-fs.test.ts`).

---

## Three-Layer Memory System (`apps/inno-agent/src/memory/`)

All three layers store state under `dataDir` and are gated individually by `memory.l1Enabled`, `memory.l2Enabled`, and `memory.l3Enabled`:

1. **L1 Learner Profile (`src/memory/learner/`)**
   - Evidence-driven profile + event log (`profile-store.ts`, `profile-updater.ts`, `auto-profile.ts`).
   - Summarized into a `ContextPack` (`context-pack.ts`) injected before every turn; editable directly by the learner.
   - Ongoing evolution design: [learner-state-v2-rfc.md](./learner-state-v2-rfc.md) (`Draft`).
2. **L2 Wiki Memory (`src/memory/l2/`)**
   - Structured markdown wiki with frontmatter (`manifest-store.ts`, `raw-store.ts`, `wiki-maintainer.ts`, `wiki-linker.ts`, `wiki-links.ts`, `wiki-query.ts`).
   - Knowledge graph via `graphology` + community detection via `graphology-communities-louvain` (`wiki-graph.ts`).
   - Indexing & retrieval (`l2-index-store.ts`, `l2-indexer.ts`, `l2-search.ts`, `l2-memory.ts`, async file walk in `wiki-page-files.ts`); ingestion converters (`summarizer.ts`, `source-converter.ts`, `document-parser.ts`); agent tools in `l2-tools.ts`; HTTP API under `/api/wiki/*`.
3. **L3 Cross-Conversation Recall (`src/memory/l3/`)**
   - Indexes PI session JSONL files into SQLite (`node:sqlite` + FTS5) for lexical retrieval (`sqlite-store.ts` handles schema migrations and index versions; `indexer.ts` extracts the active conversation branch asynchronously; `recall.ts` enforces length/relevance thresholds for `l3_recall`; `l3-tools.ts` serializes backfill/updates).
   - Gracefully disables when `node:sqlite`/FTS5 is unavailable. Note: UI keyword search (`/api/search`) reads current source files directly rather than L2/L3 indexes so recent edits and exact substrings match immediately.

---

## Scheduler & Check-ins (`src/scheduler/`, `src/checkins/`)

- **`JobStore`**: Persists `jobs.json` and appends execution history to `runs.jsonl`. On boot, `normalizePersistedJobs` backfills `nextRunAt`/`lastStatus`/`runCount` and `migrateReminderChannels` repoints legacy `push_reminder` jobs to the default Feishu target.
- **`CronScheduler`**: Uses `cron-parser` to trigger `job-runner.executeJob`. Manual runs (`/api/jobs/:id/run`, `/api/jobs/:id/run/stream`, or `run_scheduled_job` tool) always create a conversation with a scheduler badge; `POST /api/jobs/run/stop` aborts an in-flight manual run.
- **`CheckInStore`**: Derives today's learning plan from learning jobs (`checkins.json` + `occurrences.json`), fulfilled automatically on successful job runs, exposed read-only via `GET /api/checkins/today`.
- **Notifications**: Scheduled learning job completions/failures push a short notice best-effort via the first registered default channel (`feishu` → `wechat` → `qq`).

---

## Channels (`apps/inno-agent/src/channels/`)

`ChannelRegistry` registers enabled channels from `config.json`:

- **Feishu (`feishu/feishu-channel.ts`)**: Native integration via `@larksuiteoapi/node-sdk`. Enforces both `personalOnly` and `allowedUserIds`.
- **QQ & WeChat Bridge (`bridge/bridge-channel.ts`, `bridge/bridge-server.ts`)**: Sidecar HTTP callback mode authenticated with `bridge.token`; filtering is delegated to the sidecar.
- **WeChat iLink (`wechat/ilink-client.ts`)**: Direct iLink protocol with QR login (`POST /api/channels/wechat/qr-login`, `GET /api/channels/wechat/qr-status`); enforces `allowedUserIds`.
- **Shared utilities**: `personal-dispatcher.ts` (outbound reminders/messages), `channel-tools.ts` (`send_file_to_channel`, etc.), `dedupe-store.ts`, `run-log.ts`.

---

## Content Hub & Presets (`src/content-source/`, `src/presets/`)

- **Content Hub (`src/content-source/`)**: Fetches remote skills (`SKILL.md`) and workspace presets (`preset.json` + `agent.md` + optional `.skills/`) over two transports: `github` (`github-source.ts`, uses optional PAT) or self-hosted `bundle` (`bundle-source.ts`, zero-dependency server in `scripts/content-hub-server/server.mjs`).
- **Presets (`src/presets/`)**: Remote items cache under `<dataDir>/preset-cache/`; bundled offline presets ship in `apps/inno-agent/presets/`. Opening a preset instantiates a fresh editable workspace.
