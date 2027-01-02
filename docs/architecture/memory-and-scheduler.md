# Memory, Storage, Scheduler & Channels

## Storage Layer (`apps/inno-agent/src/storage/`)

`storage/` has zero dependencies on sibling modules (enforced by `architecture.test.ts`):

- **`file-store.ts`** (sole JSON/JSONL persistence layer):
  - **Atomic writes**: Unique `<path>.<pid>.<uuid>.tmp` + `rename` (`writeJson`, `writeText`, `writeJsonAsync`, `writeTextAsync`), with optional `mode` (e.g., `0o600` for credential files).
  - **Cross-process file locking**: Cooperative `O_CREAT | O_EXCL` `.lock` files via `withFileLockAsync` and `updateJsonLockedAsync` / `scheduleJsonUpdate` so CLI, HTTP server, and Electron safely share `INNO_HOME` / `dataDir`.
  - JSONL tail reads use the size and data from one open file. They keep a record starting exactly at the window boundary, skip an initial fragment, and retry short reads until the window is full or the file ends. Rotation relies on the caller for serialization. Asynchronous learner event writes use the event file lock, channel runs queue writes per log instance, and scheduler runs append synchronously.
  - **Damaged snapshots**: Locked and queued JSON updates initialize defaults only for missing files. Invalid or empty JSON is preserved for recovery. Repair the original file or restore a known-good backup before retrying.
  - **Cache invalidation**: `size:mtimeMs` stamps (`getFileRevision`, `getFileRevisionAsync`).
  - **Hot-path constraint**: Request-time routes and helpers must use `*Async` APIs only (guarded by `server/routes/no-sync-fs.test.ts` and Biome `noRestrictedImports`).
- **`state-db.ts`** (`StateDb` over `node:sqlite`, `<dataDir>/state.db`):
  - Unified Master-owned runtime SQLite database (with one-time legacy JSON sidecar import), persisting: `turn_ledger` (in-flight turn tracking & crash recovery `recoverInterruptedTurns()`), `operation_ledger` (idempotent settlement for `question` / `permission` / channel outbox), `workspaces`, `session_workspaces`, `workspace_flags`, `session_topics`, `session_channels`, `session_questions`, `session_archives`, `session_context_usage`, `session_agent_commands`, `session_attachments`, `channel_chat_sessions`, and `workspace_activity_sessions` / `workspace_file_activities`.
  - `StateDb` is operational runtime state, **not** a fourth memory layer.

---

## Three-Layer Memory System (`apps/inno-agent/src/memory/`)

All three layers store state under `dataDir` and are gated individually by `memory.l1Enabled`, `memory.l2Enabled`, and `memory.l3Enabled`:

1. **L1 Learner Profile (`src/memory/learner/`)**
   - `profile-store.ts` keeps rotated `events.jsonl.*.archive` segments alongside the active ledger. Rebuilds and `dedupe_key` checks read all retained segments in order. Context packs read only a bounded tail.
   - Structured evidence writes take the profile lock before the event lock. A retry or a subsequent write repairs missing evidence IDs across concepts before publishing the projection. Replaying a completed key leaves the profile version unchanged.
   - Evidence-driven profile + immutable event ledger (`profile-store.ts`, `profile-updater.ts`, `auto-profile.ts`) with deterministic projection & rebuild (`projection-store.ts`, `review-policy.ts`, `clock.ts`, `evidence.ts`, `state-engine.ts`, `prerequisite-store.ts`, `prerequisite-resolver.ts`, `teaching-entry-gate.ts`).
   - Summarized into a `ContextPack` (`context-pack.ts`) injected before every turn; editable directly by the learner (`PATCH /api/learner/profile/knowledge/:conceptId` records auditable `manual_override` events).
   - **v2 Agent Tools & HTTP API**: `record_learning_evidence` and `assess_learning_prerequisites` drive structured updates; `patch_learner_profile` no longer exposes `mastery_delta` (`ProfilePatch.mastery_delta` is deprecated and converted into a `manual_override` event for legacy callers). HTTP API exposes `/api/learner/{profile,state,review-queue,concepts/:id/evidence,evidence,prerequisites/:id,prerequisite-assessment,rebuild}` (including active learning directions & per-direction preference overrides via `directions` and `hero_theme_id`) consumed by `LearnerProfilePanel.tsx` (`OverviewView.tsx`, `KnowledgeListView.tsx`, `ConceptDetailDialog.tsx`, `BioEditorDialog.tsx`, `LaunchWorkspaceDialog.tsx`); see [learner-state-v2-rfc.md](../archive/learner-state-v2-rfc.md) and [migration-roadmap.md](../guidelines/migration-roadmap.md).
2. **L2 Wiki Memory (`src/memory/l2/`)**
   - `wiki-page-store.ts` coordinates Web edits, generated pages, linked concepts and practice archives. Writers validate the wiki boundary and commit atomically under a per-page lock. Model calls run outside the lock. A changed base version fails the generated write and leaves the source retryable. A missing source block can only create a new page. Generated pages must live in subdirectories. Only the managed append operation may update `wiki/log.md` at the root. A source with a colliding filename receives a separate summary path and retains its own provenance.
   - Wiki parsing, linting and generation recognize both LF and CRLF frontmatter delimiters. Revision checks hash the original bytes, so changing only the line endings still changes the revision.
   - Wiki initialization and navigation updates use the same page store. Initialization creates missing files exclusively. Index and log updates are serialized per page.
   - The notebook retains the opening content hash and sends it on save. A stale or deleted page returns HTTP 409 and the editor retains its draft. The application requests confirmation before unloading with a pending save or modified Wiki draft, even when the notebook is hidden. See [the HTTP protocol](./protocol.md) for the request fields.
   - Structured markdown wiki with frontmatter (`manifest-store.ts`, `raw-store.ts`, `wiki-maintainer.ts`, `wiki-linker.ts`, `wiki-links.ts`, `wiki-query.ts`, `l2-lint.ts`).
   - Knowledge graph via `graphology` + community detection via `graphology-communities-louvain` (`wiki-graph.ts`), with logical forward-slash path helpers (`wiki-paths.ts`) for cross-platform safety.
   - Indexing & retrieval (`l2-index-store.ts`, `l2-indexer.ts`, `l2-search.ts`, `l2-memory.ts`, async file walk in `wiki-page-files.ts`); ingestion converters (`summarizer.ts`, `source-converter.ts`, `document-parser.ts`); agent tools in `agent/tools/l2-tools.ts`; HTTP API under `/api/wiki/*`.
3. **L3 Cross-Conversation Recall (`src/memory/l3/`)**
   - Indexes PI session JSONL files into SQLite (`node:sqlite` + FTS5) for lexical retrieval (`sqlite-store.ts` handles schema migrations and index versions; `indexer.ts` extracts the active conversation branch asynchronously; `recall.ts` enforces length/relevance thresholds for `l3_recall`; `agent/tools/l3-tools.ts` serializes backfill/updates).
   - **Multi-process write convergence**: In `worker-pool` mode, SQLite runs with WAL and writes converge onto Master's long-lived L3 store (`onTurnFinished` in `server/agent-runtime-bootstrap.ts`) to avoid multi-worker write contention.
   - Gracefully disables when `node:sqlite`/FTS5 is unavailable. Note: UI keyword search (`/api/search`) reads current source files directly rather than L2/L3 indexes so recent edits and exact substrings match immediately.

---

## Scheduler & Check-ins (`src/scheduler/`, `src/checkins/`)

- **`JobStore`**: Persists `jobs.json` and appends execution history to `runs.jsonl`. On boot, `normalizePersistedJobsAsync` fills in missing scheduling fields. When a default Feishu target exists, `ensureBootstrapped` assigns it to legacy `push_reminder` jobs without a channel.
- **`CronScheduler`**: Uses `cron-parser` to trigger `job-runner.executeJob`. Manual agent runs (`/api/jobs/:id/run`, `/api/jobs/:id/run/stream`, or `run_scheduled_job` tool) create a scheduler-badged conversation; `/api/jobs/:id/run/stream` executes via `TurnOrchestrator` + `StreamRegistry` (rejecting reminder-only jobs with `400`), emits standard `StreamEventEnvelope` events, reconnects via `GET /api/chat/events/:id`, aborts via `POST /api/chat/:sessionId/:turnId/abort`, and persists user-stopped runs as `status: "error"` (`aborted: true`, retryable check-in) once `executeJob` settles.
- The scheduler records the current learning reminder's `scheduledAt` and `startedAt` in `reminderCycle` before notification. Restarting reconstructs the countdown without re-sending the initial notice. Checks after midnight use the original scheduled day. Changing the schedule resets the cycle.
- **`CheckInStore`**: Derives today's learning plan from learning jobs (`checkins.json` + `occurrences.json`), fulfilled automatically on successful job runs, exposed read-only via `GET /api/checkins/today`.
- **Notifications**: Scheduled learning job completions/failures push a short notice best-effort via the first registered default channel (`feishu` → `wechat` → `qq`).

---

## Channels (`apps/inno-agent/src/channels/`)

`ChannelRegistry` registers enabled channels from `config.json`:

- **Feishu (`feishu/feishu-channel.ts`)**: Native integration via `@larksuiteoapi/node-sdk`. Enforces both `personalOnly` and `allowedUserIds`.
  - [Streaming cards](../../apps/inno-agent/src/channels/feishu/streaming-card.ts) coalesce intermediate changes while a patch is in flight. Finalization waits for that patch and sends one terminal snapshot. A nonzero SDK response code counts as a failed delivery.
  - [PersonalChannelDispatcher](../../apps/inno-agent/src/channels/personal-dispatcher.ts) can switch to a plain reply if card creation fails before the prompt starts. A failed final patch records an error without running the prompt again.
- **QQ & WeChat Bridge (`bridge/bridge-channel.ts`, `bridge/bridge-server.ts`)**: Sidecar HTTP callback mode authenticated with `bridge.token`; filtering is delegated to the sidecar.
- **WeChat iLink (`wechat/ilink-client.ts`)**: Direct iLink protocol with QR login (`POST /api/channels/wechat/qr-login`, `GET /api/channels/wechat/qr-status`); enforces `allowedUserIds`. A failed application response triggers error handling even over HTTP 200. The poller commits its cursor after the dispatcher accepts a batch.
- **Shared utilities**: `personal-dispatcher.ts` (outbound reminders/messages), `channel-tools.ts` (`send_file_to_channel`, etc.), `dedupe-store.ts`, `run-log.ts`.

---

## Content Hub & Presets (`src/content-source/`, `src/presets/`)

The persistent catalog uses a SHA-256 digest of the hub configuration. The first cache read migrates older plaintext keys, including during offline startup. Changing credentials invalidates the old snapshot.

- **Content Hub (`src/content-source/`)**: Fetches remote skills (`SKILL.md`) and workspace presets (`preset.json` + `agent.md` + optional `.skills/`) over two transports: `github` (`github-source.ts`, uses optional PAT) or self-hosted `bundle` (`bundle-source.ts`, zero-dependency server in `scripts/content-hub-server/server.mjs`).
- **Presets** in `GET /api/preset-library` follow the latest successful Content Hub snapshot, even when the list is empty. If the hub is unreachable and there is no snapshot, the server lists downloads in `<dataDir>/preset-cache/` and templates shipped in `apps/inno-agent/presets/`. An explicit refresh reports the failure. The first session for a preset creates an editable workspace. Later sessions reuse it and keep user edits, even after the hub removes the template.

GitHub downloads reject truncated file lists, failed transfers and files whose byte counts differ from the repository tree. The server stages downloads on the target volume and verifies preset metadata before replacing the cache. If an older cache contains only `preset.json`, opening the template triggers a new download. Offline fallback prepares the bundled copy separately so it cannot inherit partial files.
