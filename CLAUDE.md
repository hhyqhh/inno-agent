# CLAUDE.md

This file is the concise entry point for Claude Code and other AI assistants working in **Inno Agent**. For detailed subsystem designs, deployment runbooks, and UI specifications, consult the linked docs under `docs/` on demand.

## Repository Layout

This is an npm workspaces monorepo (Node.js >= 22.19.0, ES modules; provides built-in `node:sqlite` for L2/L3 indexing and Smart Compact) for **Inno Agent**, a personal learning agent built on the PI SDK (`@earendil-works/pi-*`).

- `apps/inno-agent/` — backend (CLI + Node HTTP server), TypeScript, compiles to `dist/` (`dist/cli.js` / `dist/server.js`).
- `apps/inno-agent/web/` — frontend (`inno-agent-web`, React 19 + legacy Lit + Tailwind 4 + Vite).
- `apps/showcase/` — static session replay site (`inno-agent-showcase`), reuses real UI components via Vite alias.
- `electron/` — Electron desktop shell (`main.js`, `server-process.js`, `loading-overlay.js`, `updater.js`, `desktop-menu.js`, `search-window.js`, `open-with.js`, `ipc-security.js`).
- `scripts/` — unified verification & guard scripts (`verify.mjs`, `check-css-budget.mjs`, `check-translations.mjs`), packaging hooks (`after-pack.cjs`, `sync-version.cjs`, `build-mac*.sh`, `prepare-libreoffice.*`, `prepare-pptist.sh`), showcase exporter, and `content-hub-server/`.
- `docs/` — structured documentation ([docs/README.md](./docs/README.md)).
- `runtime/` & `workspace/` — gitignored local state and default agent working directory.

### TypeScript Configs

Three self-contained tsconfigs (no `extends` chain):
- `tsconfig.base.json` — reference baseline (`ES2022`, `Node16`, `strict`).
- `apps/inno-agent/tsconfig.json` — backend (`Node16` ESM, emits `dist/`, `types: ["node"]`, no decorators).
- `apps/inno-agent/web/tsconfig.json` — frontend (`ESNext`, `bundler`, `jsx: "react-jsx"`, `noEmit: true`, `experimentalDecorators: true` + `useDefineForClassFields: false` for legacy Lit). Vite bundles the app.

## Common Commands

Run from repository root:

```bash
npm run verify -- --profile quick  # Fast local gate (lint, unit/release tests, version/i18n/CSS budget)
npm run verify -- --profile full   # Full gate matching CI (adds integration tests + backend/web/showcase builds)
npm run lint             # Biome lint across workspace
npm run build            # Parallel backend tsc + web tsc/vite build (set INNO_PRECOMPRESS=1 for .br/.gz)
npm test                 # Vitest unit suite (node + jsdom web projects)
npm run test:integration # Vitest integration suite (real HTTP / sidecar / process tests)
npm run knip             # Unused files, exports, and dependencies audit
npm run check:translations # Verify zh-CN / en i18n key parity
npm run check:css-budget   # Enforce styles/*.css allowlist and line-budget ratchet
npm run dev:server       # Backend on :3000
npm run web:dev          # Vite dev server on :5173 (proxies /api -> 127.0.0.1:3000)
npm run start -- --home ./runtime --workspace ./workspace      # CLI TUI
npm run server -- --home ./runtime --workspace ./workspace --port 3000
npm run sandbox -- --home ./runtime --workspace ./workspace    # CLI with pi-sandbox
npm run server:sandbox -- --home ./runtime --workspace ./workspace --port 3000
npm run restart          # Full build + dev restart via restart-dev.sh
npm run restart:fast     # Restart without rebuilding
npm run electron         # Run desktop app locally
npx tsx <script.ts>      # Run TypeScript directly
```

First-run local setup: `mkdir -p runtime/config runtime/data runtime/skills workspace && cp config.example.json runtime/config/config.json` and fill `providers[*].apiKey` (see `.env.example` for `INNO_*` overrides).

### Dev Restart Rules & `restart-dev.sh`

- Changes to `src/server.ts` or backend API → `npm run build` + restart server.
- Changes to `apps/inno-agent/web/vite.config.ts` → restart Vite; `web/src/` changes usually hot-reload via HMR.
- `bash restart-dev.sh` supports `build | start | stop | status | smoke | logs server | logs web`, `--mode dev|prod`, `--skip-build`, `--sandbox/--no-sandbox`, `--port <N>`, `--web-port <N>`, `--tail`.

## Design Philosophy

1. **Layered memory, not a flat summary**: L1 learner profile, L2 native wiki, and L3 session recall have distinct lifecycles and explicit storage boundaries.
2. **Durable facts go to tools, not replies**: Teaching/personalization state persists to L1/L2 via tools.
3. **Open, correctable learner model**: L1 profile is inspectable and editable; unevidenced labels are forbidden.
4. **Never modify the PI SDK kernel**: All learning features register via tools and `createInnoExtension`.

## Runtime Path Resolution (`apps/inno-agent/src/runtime.ts`)

Single source of truth for all runtime paths. Precedence: **CLI flag → env var → `~/.inno-agent/...`**. Never hard-code paths in `cli.ts` or `server.ts`.

| CLI flag | Env var | Default |
|---|---|---|
| `--home` | `INNO_HOME` | `~/.inno-agent` |
| `--config` | `INNO_CONFIG_FILE` | `<configDir>/config.json` |
| `--config-dir` | `INNO_CONFIG_DIR` | `<home>/config` |
| `--data` / `--data-dir` | `INNO_DATA_DIR` | `<home>/data` |
| `--skills` / `--skills-dir` | `INNO_SKILLS_DIR` | `<home>/skills` |
| `--workspace` / `--workspace-dir` | `INNO_WORKSPACE_DIR` | invocation CWD |
| `--port` | `INNO_PORT` | `3000` |
| `--eager` / `--no-eager` | `INNO_EAGER_BOOT` (`1`/`true`) | `false` (`1` in Electron) |

Derived directories under `dataDir`: `learner/`, `sessions/`, `jobs/`, `l2/`, `l3/`, `channels/`, `preset-cache/`, `literature-review/`. `applyRuntimeEnvironment` exports `PI_CODING_AGENT_SESSION_DIR` and sets `PI_CODING_AGENT_DIR` to `configDir`.

## Configuration Files

- **Main config (`<configDir>/config.json`, template `config.example.json`)**: Manages `defaultProvider`, `defaultModel`, `providers`, `server`, `channels` (`feishu`, `wechat`, `qq`), `bridge`, `subagents`, `plugins` (`todo`, `permissionSystem`, `webAccess`, `smartCompact`, `codemode`, `computerUse`, `officeEngine`, `literatureReview`), `mcp`, `contentHub`, `memory`, `ocrApi`, `tavily`, `literatureReview`, `ui`. All config writes must go through `apps/inno-agent/src/config.ts` helpers (`normalizeConfig`, `saveConfig`, `setDefaultModel`, `upsertProvider`, `deleteProvider`, `deleteModel`) or `ConfigStore.mutate`.
- **PI runtime settings (`<configDir>/settings.json`)**: Managed by `agent/pi-settings-sync.ts` (`retry.provider.timeoutMs`, `defaultTools` for `+codemode`). Exception: `pi-smart-compact` reads only `~/.pi/agent/settings.json`.
- **Managed MCP (`<configDir>/mcp-adapter.json`)**: Managed by `mcp/mcp-config-store.ts` (never `mcp.json`).

## Architecture & Spec Index (Read On Demand)

- **Hard rules & boundaries**: [AGENTS.md](./AGENTS.md) (enforced by `architecture.test.ts`, `web/src/web-boundaries.test.ts`, and `server/routes/no-sync-fs.test.ts`).
- **UI design system**: [DESIGN.md](./DESIGN.md).
- **Full documentation map**: [docs/README.md](./docs/README.md).
- **Agent, plugins & Office UNO pipeline**: [docs/architecture/agent-and-plugins.md](./docs/architecture/agent-and-plugins.md).
- **Memory (L1/L2/L3), Storage, Scheduler & Channels**: [docs/architecture/memory-and-scheduler.md](./docs/architecture/memory-and-scheduler.md).
- **HTTP server, Workspaces, Terminal & Web UI**: [docs/architecture/server-and-web.md](./docs/architecture/server-and-web.md).
- **Docker, CI/CD & Electron packaging**: [docs/deployment/docker-and-ci.md](./docs/deployment/docker-and-ci.md), [docs/deployment/electron-and-mac-release.md](./docs/deployment/electron-and-mac-release.md), [docs/deployment/system-dependencies.md](./docs/deployment/system-dependencies.md).

When architecture boundaries, CLI flags, or key contracts change, update the relevant topic doc under `docs/` rather than duplicating details here.
