# Generative UI (OpenUI Lang fences)

Generative UI lets the model emit an interactive card inside a Markdown reply: an `openui-lang` fenced program that the web client renders directly with `@openuidev/intelligent-ui-library` and OpenUI's `Renderer` (`@openuidev/react-lang`), wrapped in the library's scoped `ThemeProvider` mapped onto Inno's `--inno-*` tokens.

The feature is **off by default** and only activates when both of these hold:

| Condition | Where it is decided |
| --- | --- |
| `plugins.generativeUi.enabled === true` (explicit opt-in; the plugin panel toggle writes it after showing a model-compatibility and token-cost confirmation dialog) | `isGenerativeUiEnabled` in `src/config.ts`; `PUT /api/plugins/generative-ui` in `src/server/routes/plugins.ts` |
| The session was created from the web client (`TurnWorkspaceSnapshot.origin === "web"`) | `resolveWorkspaceSnapshot` in `src/server/agent-runtime-bootstrap.ts` fills `origin` from the session metadata store |

There is no hard model allowlist: any model in a web session gets Generative UI access once the user enables the plugin, and the Plugins UI warns that weaker/untested models may fail to produce valid interactive cards and recommends high thinking effort. The gate lives in the `before_agent_start` hook (`src/agent/extensions/workspace-context.ts`): when enabled in a web session (and not a Scheme B fallback retry), it appends a compact static hint (`GENERATIVE_UI_SHORT_HINT`, ~450 B) into the static prefix and activates two read-only local tools (`openui_guide` and `validate_openui`, registered with `defaultActive: false` in `src/agent/extensions/domain-tools.ts`) via `pi.setActiveTools`. Toggling the switch or any optional capability takes effect on the next turn; no reload or restart. IM sessions (Feishu, QQ, …), CLI sessions, disabled states, and fallback retries hide both tools and omit the hint completely.

## On-demand guide & local pre-output validation

Instead of injecting the full OpenUI catalogue on every chat turn, the model loads the guide and validates drafts through two local read-only tools (`src/agent/generative-ui-tools.ts`), surfaced in the chat trace timeline (`trace-format.ts`) as 「查阅交互界面规范」 and 「校验交互界面」:

- **`openui_guide`**: Returns `buildGenerativeUiPromptForCapabilities(capabilities)` — a compacted safe base guide (`GENERATIVE_UI_PROMPT`, ~24.7 KB vs ~38.6 KB upstream, listing the 15 highest-frequency library `@functions` + 14 core builtins in full and indexing the remaining 44 on one compact line, with concise rules and a compact interactive `Grid + Slider + Svg(@Concat)` example) plus any enabled capability addenda (`htmlView`, `externalMedia`, `forms`). Idle text turns pay only the ~450 B static hint.
- **`validate_openui({ code })`**: Parses and validates a complete draft program locally using pure-JS `@openuidev/lang-core` against the frozen strict JSON Schema in `src/agent/generative-ui-schema.ts` (never loading React or `@openuidev/intelligent-ui-library` in the backend). It catches missing `root`, unclosed brackets/strings, strict schema mismatches (`Card([...], 4)`, `Text(..., "xl")`, non-SVG children in `Svg`), undefined references, disabled capability components (`HtmlView`, `Image`, `YouTube`, `Form`, `@ToAssistant`), `$Func(...)` typos (e.g. `$Abs(...)` via `tokenize`, without false-positiving inside string literals), dead `Slider` bindings outside `Form` (via `dataSources`), direct `@Each` nesting inside `Svg`/`G` child arrays, and single-backslash control-character corruption inside `Math(...)`, plus reports unreferenced (`orphaned`) statements as warnings so the model repairs issues before emitting a `openui-lang` fence.

## Component catalogue and on-demand capability gates

The catalogue comes directly from `@openuidev/intelligent-ui-library` (`root = Col`), filtered in `web/src/react/markdown/openui/definitions.ts`:

- **Safe base (48 components, enabled whenever the plugin is on):** layout (`Col`, `Row`, `Box`, `Grid`, `Card`, `Carousel`, `Popover`, `Divider`, `Spacer`), text & math/code (`Title`, `Text`, `Caption`, `Label`, `Badge`, `Link`, `List`, `ListItem`, `Markdown`, `Quote`, `Code`, `Math`), local inputs (`Button`, `IconButton`, `Pressable`, `Input`, `TextArea`, `Select`, `SegmentedControl`, `Slider`, `Checkbox`, `RadioGroup`, `DatePicker`, `Timer`), data (`Icon`, `Table`, `Chart`), learning widgets (`Flashcard`, `Celebration`), SVG drawing primitives (`Svg`, `G`, `Circle`, `Ellipse`, `Rect`, `Line`, `Path`, `Polyline`, `Polygon`, `SvgText`), plus all pure client `@functions` (with runtime `@Concat` extended to accept 2–5 arrays).
- **Opt-in high-privilege capabilities (`plugins.generativeUi.capabilities`, all default `false`):**

| Capability key | Components | Behaviour & risk boundary |
| --- | --- | --- |
| `htmlView` | `HtmlView` | Runs inline HTML/canvas inside an `iframe` with `sandbox="allow-scripts"` (no `allow-same-origin`, `referrerPolicy="no-referrer"`). The upstream inner CSP still allows script/style CDNs (`jsdelivr`, `unpkg`, `cdnjs`, `esm.sh`, Google Fonts) and `https:` images. |
| `externalMedia` | `Image`, `YouTube` | Renders HTTPS image URLs and embedded YouTube videos referenced in the conversation; makes outbound network requests. |
| `forms` | `Form` | Enables validated `Form` containers. `@ToAssistant` actions do **not** silently start a new agent turn: `OpenUILangCardRenderer` copies the formatted message and form values to the clipboard and shows a toast for user review. |

Toggle these from the plugin detail view (`GenerativeUiCapabilitiesSection`) or via `PUT /api/plugins/generative-ui` with `{ capabilities: { htmlView?, externalMedia?, forms? } }`. When a capability is off, its components are removed from the runtime `createLibrary(...)`, the `openui_guide` output, and the `validate_openui` JSON Schema.

## Frozen backend prompt & schema sync

- `src/agent/generative-ui-prompt.ts` holds `GENERATIVE_UI_SHORT_HINT` plus byte-identical frozen copies of `GENERATIVE_UI_PROMPT` and `GENERATIVE_UI_CAPABILITY_PROMPTS`.
- `src/agent/generative-ui-schema.ts` holds frozen strict JSON Schema parts (`GENERATIVE_UI_BASE_SCHEMA` and `GENERATIVE_UI_CAPABILITY_SCHEMAS`) assembled by `buildGenerativeUiSchemaForCapabilities`.
- `definitions.test.ts` regenerates all prompt strings and JSON Schema parts from `web/src/react/markdown/openui/definitions.ts` and fails on any drift.

> **Benchmark status:** Prior P1 numbers (`glm-5.4` 100%, `deepseek-flash` 97%) were measured against the old 5-component, 5.8 KB custom catalogue. Re-run a real multi-model benchmark against the on-demand `openui_guide` + `validate_openui` flow before turning the plugin on by default.

## Rendering, theming and fallbacks

`OpenUILangCardRenderer` renders the fence as a **bare inline card** inside the library's scoped `ThemeProvider`:

- `web/src/react/markdown/openui/theme.ts` maps `--openui-*` and `--intelligent-*` tokens onto `--inno-*` CSS variables and follows `useThemeStore((s) => s.current)` live across light/dark switches (including Radix portals via `portalThemeClassName`).
- A subtle right-aligned toolbar sits below the card content (brightening on hover or keyboard focus) offering view source / preview, copy, download and fullscreen (`size="wide"` with `p-6` body padding), honouring `controls.code` and hiding while streaming.
- The inline `Renderer` stays mounted with the HTML `hidden` attribute while viewing source so dragged `$variable` values survive toggles and leave tab order/a11y. Opening fullscreen seeds the dialog `Renderer` with current `$` bindings; closing writes changes back if any binding was modified.
- While building (fence incomplete and turn still streaming): `<Renderer>` is not mounted at all (preventing per-chunk re-parsing and half-streamed `HtmlView` iframe execution) behind a calm fixed-height dashed placeholder card showing `WorkingLogo` and a building status label; once the fence closes or the turn ends, `<Renderer>` mounts once and the finished card cross-fades in place without height collapse.
- Fatal failure (no valid `root` after parse settles, or a render exception caught by `OpenUiErrorBoundary`): the card hides silently (`null`, no source dump or error banner). When a freshly streamed, properly closed fence fails fatally, the client automatically sends **at most one** plain-Markdown fallback retry with `disableGenerativeUi: true` (stripping the OpenUI prompt for that turn on the backend via `TurnWorkspaceSnapshot.disableGenerativeUi`). Historical loads and aborted/unclosed fences never auto-retry.
- Partial validation errors (valid `root`, non-fatal errors): valid parts remain rendered alongside the compact warning banner (`errorDetails[0]`) and a manual **Fix with AI** (`让 AI 修复`) button that sends a compact repair prompt (card title hint + up to 2 error lines, without dumping full source code).
- No `toolProvider` is passed to `Renderer`. `onAction` is only wired when `capabilities.forms === true` (copy + toast only).
- In development (`NODE_ENV=development`) `@openuidev/react-lang` mounts its Inspect overlay automatically; upstream has no switch for it. It is not part of production builds.

## Dependency notes

- `@openuidev/lang-core` and `@openuidev/react-lang` are pinned to the same exact version (`1.4.3`) in `apps/inno-agent/web/package.json` alongside `@openuidev/intelligent-ui-library` (`0.0.8`); `apps/inno-agent/package.json` pins the same `@openuidev/lang-core` (`1.4.3`) purely for local `validate_openui` parsing without pulling React into the backend. They share a module-level `WeakSet` for reactive props, so two copies of `lang-core` would silently break bindings.
- `@openuidev/react-components` declares `zustand: ^4.5.5` as a peer dependency, while its code only imports `create` and `zustand/react/shallow`'s `useShallow` (compatible with Zustand v5). The root `package.json` `overrides` entry aligns `@openuidev/react-components`'s `zustand` to `^5.1.1`, and aligns `lucide-react` across `@openuidev/react-components`, `@openuidev/intelligent-ui-library`, and `@openuidev/devtools` to `^1.85.0` (avoiding 3 nested `0.562`/`0.575` copies; all static icon imports and `dynamicIconImports.mjs` match v1, with only the 19 brand icons dropped upstream in lucide v1 omitted). `react-day-picker ^9` is a regular dependency and nests safely inside `node_modules`.
- `@openuidev/react-ui` and `@openuidev/react-headless` remain excluded because they heavily duplicate the existing chat shell and add ~18 MB unpacked + 363 KB CSS.
- `zod` imports from web sources are pinned to the repo-root copy via `web/vite.zod-alias.ts` (`vite.config.ts`, root `vitest.config.ts`, `web/tsconfig.json`). `definitions.test.ts` fails if web code and `lang-core` ever load different zod versions.
- `lang-core`'s `postinstall` sends install-time telemetry to PostHog unless opted out. Install with `DO_NOT_TRACK=1` (CI already does).

## Not yet included

Direct auto-send from `@ToAssistant` (requires explicit user confirmation UI), IM platform fallback rendering (note `@openuidev/channels` covers Slack/Teams/Discord/Telegram/WhatsApp, not Feishu/QQ), incremental edits of an existing card, `toolProvider` queries, and an updated multi-model benchmark script for the `@openuidev/intelligent-ui-library` prompt.
