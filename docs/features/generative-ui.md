# Generative UI (OpenUI cards)

The model submits one complete program to `render_openui`. The Web client previews the incoming arguments and uses the approved program for interaction and history. Existing `openui-lang` and `openui` Markdown fences still render.

The feature is **off by default** and only activates when both of these hold:

| Condition | Where it is decided |
| --- | --- |
| `plugins.generativeUi.enabled === true` (explicit opt-in; the plugin panel toggle writes it after showing a model-compatibility and token-cost confirmation dialog) | `isGenerativeUiEnabled` in `src/config.ts`; `PUT /api/plugins/generative-ui` in `src/server/routes/plugins.ts` |
| The session was created from the web client (`TurnWorkspaceSnapshot.origin === "web"`) | `resolveWorkspaceSnapshot` in `src/server/agent-runtime-bootstrap.ts` fills `origin` from the session metadata store |

The `before_agent_start` hook in `src/agent/extensions/workspace-context.ts` adds `GENERATIVE_UI_SHORT_HINT` and activates `openui_guide` and `render_openui` for eligible Web turns. All models can use the tools. Plain Markdown retry turns, IM, CLI and disabled sessions omit both tools and the hint. Settings take effect on the next turn.

## Choosing a guide

The Web prompt asks the model to introduce the interaction in one sentence before calling tools, unless it already did so or the user requested just the card. This is a model instruction. The client never invents an introduction. Ordinary text replies need no guide.

`openui_guide({scene, include})` selects signatures from the frozen catalogue. Use one main scene for its example. Add other scene names or exact symbols to `include` in the same call. Shared signatures appear once. Reuse the guide while capabilities are unchanged.

- `openui_guide({scene:"drawing"})` covers a slider, formula, coordinate plot and iteration markers. The example uses one coordinate system for the curve and the points.
- `openui_guide({scene:"study", include:["calculator","Timer"]})` combines the study example with numeric controls and a timer signature.
- `openui_guide({include:["Math","@Abs","@Set"]})` looks up missing symbols without repeating the base guide or example. Names are case-sensitive. A lowercase scene name selects a group and, if no main scene was specified, the first group supplies the example. A disabled capability stays unavailable for all forms of lookup. Use `scene:"full"` only when the entire catalogue is needed.

| Scene | Contents |
| --- | --- |
| `basic` (default) | Layout, text, lists and tables |
| `study` | Flashcards, checklists and math |
| `calculator` | Bound controls, formulas and live numerical results |
| `chart` | Data charts, tables and a slider-driven series |
| `drawing` | SVG geometry, charts, math, controls and an interactive plot |
| `html`, `media`, `forms` | Corresponding optional capability when enabled. Disabled requests return safe alternatives. |
| `full` | Full base catalogue and all enabled addenda |

## Submitting a card

`render_openui({code})` accepts the program as a string without a Markdown wrapper. The first statement should be `root = Col(...)`. The tool strips an accidental outer fence and normalizes two literal shorthands before validation. A two-argument `Card(children, 4)` becomes `Card(children, null, 4)`. A Text size of `"xl"`, `"2xl"` or `"3xl"` becomes `"lg"`. Ambiguous calls still require correction.

The backend uses `@openuidev/lang-core` with the strict schema and active capabilities. It checks references, empty cards, malformed math, nested SVG arrays, slider bindings and defaults, missing button actions and chart keys. Arithmetic probes cover known scalar operands at the initial state and up to 24 individual slider endpoints. They catch zero divisors, non-finite arithmetic and out-of-range literal array reads. They skip unresolved branches and never execute embedded HTML. Passing these checks cannot guarantee correct formulas, browser layout or behavior at every input combination.

The model receives a short receipt on success or up to four diagnostics on rejection. Only a success carries the approved code in the tool result details. The prompt asks for at most two corrections before falling back to prose. The model does not need to echo a program after success. See the [stream and history contract](../architecture/protocol.md#24-openui-tool-results).

## Component catalogue and on-demand capability gates

The catalogue comes directly from `@openuidev/intelligent-ui-library` (`root = Col`), filtered in `web/src/react/markdown/openui/definitions.ts`:

- **Safe base (48 components, enabled whenever the plugin is on):** layout (`Col`, `Row`, `Box`, `Grid`, `Card`, `Carousel`, `Popover`, `Divider`, `Spacer`), text & math/code (`Title`, `Text`, `Caption`, `Label`, `Badge`, `Link`, `List`, `ListItem`, `Markdown`, `Quote`, `Code`, `Math`), local inputs (`Button`, `IconButton`, `Pressable`, `Input`, `TextArea`, `Select`, `SegmentedControl`, `Slider`, `Checkbox`, `RadioGroup`, `DatePicker`, `Timer`), data (`Icon`, `Table`, `Chart`), learning widgets (`Flashcard`, `Celebration`), SVG drawing primitives (`Svg`, `G`, `Circle`, `Ellipse`, `Rect`, `Line`, `Path`, `Polyline`, `Polygon`, `SvgText`), plus all pure client `@functions` (with runtime `@Concat` extended to accept 2–5 arrays).
- **Opt-in high-privilege capabilities (`plugins.generativeUi.capabilities`, all default `false`):**

| Capability key | Components | Behaviour & risk boundary |
| --- | --- | --- |
| `htmlView` | `HtmlView` | Runs inline HTML/canvas inside an `iframe` with `sandbox="allow-scripts"` (no `allow-same-origin`, `referrerPolicy="no-referrer"`). The upstream inner CSP still allows script/style CDNs (`jsdelivr`, `unpkg`, `cdnjs`, `esm.sh`, Google Fonts) and `https:` images. |
| `externalMedia` | `Image`, `YouTube` | Renders HTTPS image URLs and embedded YouTube videos referenced in the conversation; makes outbound network requests. |
| `forms` | `Form` | Enables validated `Form` containers. `@ToAssistant` actions do **not** silently start a new agent turn: `OpenUILangCardRenderer` copies the formatted message and form values to the clipboard and shows a toast for user review. |

Toggle these from the plugin detail view (`GenerativeUiCapabilitiesSection`) or via `PUT /api/plugins/generative-ui` with `{ capabilities: { htmlView?, externalMedia?, forms? } }`. When a capability is off, its components are removed from the runtime `createLibrary(...)`, the `openui_guide` output, and the `render_openui` JSON Schema.

## Frozen backend prompt & schema sync

- `src/agent/generative-ui-prompt.ts` holds `GENERATIVE_UI_SHORT_HINT` plus byte-identical frozen copies of `GENERATIVE_UI_PROMPT` and `GENERATIVE_UI_CAPABILITY_PROMPTS`.
- `src/agent/generative-ui-schema.ts` holds frozen strict JSON Schema parts (`GENERATIVE_UI_BASE_SCHEMA` and `GENERATIVE_UI_CAPABILITY_SCHEMAS`) assembled by `buildGenerativeUiSchemaForCapabilities`.
- `definitions.test.ts` regenerates all prompt strings and JSON Schema parts from `web/src/react/markdown/openui/definitions.ts` and fails on any drift.

> **Benchmark status:** Prior P1 numbers (`glm-5.4` 100%, `deepseek-flash` 97%) were measured against the old 5-component, 5.8 KB custom catalogue. Re-run a real multi-model benchmark against the on-demand `openui_guide` + `render_openui` flow before turning the plugin on by default.

## Rendering, theming and fallbacks

The card sits in the reply with a light border, compact controls and a right-aligned toolbar. Its title comes from the program. The scoped `ThemeProvider` uses Inno Agent's color and typography tokens through `web/src/react/markdown/openui/theme.ts`.

- During streaming, `MarkdownRuntime` holds unfinished language names so a split `openui-lang` header does not flash a code block. The stored reply remains unchanged.
- `OpenUiFence` keeps a single frame while the SDK loads, the model writes the program and the renderer parses it. The first plugin load determines available capabilities. If that load fails, the renderer uses the safe base library. If the SDK itself fails to load, **Retry preview** reloads the renderer in place. Source stays collapsed until requested.
- The timeline keeps its standard thinking label. Submitted cards sit in the answer, outside the collapsible process. Rejected submissions appear as failed tool steps. The active card shows its own progress in place of the generic processing footer. Cards follow the same scroll rules as prose. A conversation at the bottom follows the card and any trailing text through completion. Scrolling up out of the follow zone keeps the reading position.
- The draft uses the SDK streaming parser with the base library. It batches text updates for 100 ms and displays resolved components as a read-only preview. Optional HTML, external media and forms stay outside the draft library. A draft never offers actions, error prompts or source controls.
- An approved receipt bypasses batching and renders the normalized program with fresh bindings and the configured capabilities. Interrupted tool drafts never become active. For legacy Markdown cards, closing the fence or ending the turn triggers the final render. The first preview has measurable dimensions so an embedded canvas can initialize. Switching to source hides the preview and preserves its controls. Fullscreen starts with the inline bindings and writes edited values back on close. Replacing the program or changing capabilities starts a fresh renderer.
- The toolbar follows `controls.code` and offers source, copy, download and fullscreen. Failed cards retain source access and omit fullscreen.
- `OpenUiNotice` keeps valid content visible for partial errors. A missing root, empty root column or render failure leaves a compact notice in place. Details are collapsed. **Fix with AI** sends an optional title and up to two abbreviated errors.
- When an initially streamed legacy fence closes and fails on first render, the client waits for the reply to finish before requesting a plain Markdown answer with `disableGenerativeUi: true`. The retry is limited to one per originating turn and requires the same session and user message. Historical cards, unclosed fences and later interaction failures do not trigger it.
- No `toolProvider` is passed to `Renderer`. `onAction` opens validated `http(s)` `@OpenUrl` actions in a new tab regardless of the Forms setting, and copies `@ToAssistant` form submissions to the clipboard with a toast only when `capabilities.forms === true`.
- In development (`NODE_ENV=development`) `@openuidev/react-lang` mounts its Inspect overlay automatically; upstream has no switch for it. It is not part of production builds.

## Dependency notes

- `@openuidev/lang-core` and `@openuidev/react-lang` are pinned to the same exact version (`1.4.3`) in `apps/inno-agent/web/package.json` alongside `@openuidev/intelligent-ui-library` (`0.0.8`); `apps/inno-agent/package.json` pins the same `@openuidev/lang-core` (`1.4.3`) purely for local `render_openui` parsing without pulling React into the backend. They share a module-level `WeakSet` for reactive props, so two copies of `lang-core` would silently break bindings.
- `@openuidev/react-components` declares `zustand: ^4.5.5` as a peer dependency, while its code only imports `create` and `zustand/react/shallow`'s `useShallow` (compatible with Zustand v5). The root `package.json` `overrides` entry aligns `@openuidev/react-components`'s `zustand` to `^5.1.1`, and aligns `lucide-react` across `@openuidev/react-components`, `@openuidev/intelligent-ui-library`, and `@openuidev/devtools` to `^1.85.0` (avoiding 3 nested `0.562`/`0.575` copies; all static icon imports and `dynamicIconImports.mjs` match v1, with only the 19 brand icons dropped upstream in lucide v1 omitted). `react-day-picker ^9` is a regular dependency and nests safely inside `node_modules`.
- `@openuidev/react-ui` and `@openuidev/react-headless` remain excluded because they heavily duplicate the existing chat shell and add ~18 MB unpacked + 363 KB CSS.
- `zod` imports from web sources are pinned to the repo-root copy via `web/vite.zod-alias.ts` (`vite.config.ts`, root `vitest.config.ts`, `web/tsconfig.json`). `definitions.test.ts` fails if web code and `lang-core` ever load different zod versions.
- `lang-core`'s `postinstall` sends install-time telemetry to PostHog unless opted out. Install with `DO_NOT_TRACK=1` (CI already does).

## Not yet included

Direct auto-send from `@ToAssistant` (requires explicit user confirmation UI), IM platform fallback rendering (note `@openuidev/channels` covers Slack/Teams/Discord/Telegram/WhatsApp, not Feishu/QQ), incremental edits of an existing card, `toolProvider` queries, and an updated multi-model benchmark script for the `@openuidev/intelligent-ui-library` prompt.
