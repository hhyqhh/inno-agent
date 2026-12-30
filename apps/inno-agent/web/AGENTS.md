# 前端开发规范（apps/inno-agent/web）

本文件补充根目录 [AGENTS.md](../../../AGENTS.md)，约束 `apps/inno-agent/web/src/` 的工程分层、依赖选型与渲染性能；**全局视觉 Token、共享控件与文案术语以 [DESIGN.md](../../../DESIGN.md) 为准，本文件不重复视觉细节**。

---

## 1. 技术栈与选型白名单

> **禁止重复造轮子与依赖碎片化**：优先复用已有依赖；标为「冻结中」的历史遗留禁止在新组件中使用（见 [migration-roadmap.md](../../../docs/guidelines/migration-roadmap.md)）。

| 类别 | 指定选型（现行 / 冻结） | 约束说明 |
| --- | --- | --- |
| 框架与构建 | React 19.3 + TypeScript（`ESNext` + `bundler`、`noEmit`）+ Vite 8（Rolldown） | 仅做类型检查，由 Vite 打包 |
| 状态管理 | `zustand`（`^5.1.1`） | Store 放在 `src/stores/`，`chat-store.ts` 保持薄壳并按职责拆分 `chat-*.ts` 子模块 |
| 样式与共享 UI | Tailwind CSS v4 + `src/react/ui/index.ts`（`@radix-ui/*`、`cva`、`tailwind-merge`、`cmdk`） | 业务组件统一从 `react/ui/index.ts` 导入；`styles/*.css` 受 `npm run check:css-budget` 白名单与行数上限约束 |
| 国际化与动效 | `i18next` / `react-i18next` + `motion` | 新增用户文本须同步 `zh-CN.json` / `en.json`（`npm run check:translations`） |
| 富文本与代码 | `streamdown`（`+ @streamdown/{cjk,code,math,mermaid}`）、`@uiw/react-codemirror`、`@uiw/react-md-editor`、`@viz-js/viz`、`echarts`、`cytoscape`、`@xterm/xterm` | 纯 React 19 + Streamdown 渲染；严禁重新引入 Lit / `pi-web-ui` / `mini-lit` |
| Office 预览/编辑 | `@silurus/ooxml`、`pdfjs-dist`、`xlsx`（`XlsxPreview` 只读表格预览）、`@docx-editor.dev/*`、`@ironcalc/*`、嵌入式 PPTist | PPTist 修改须维持补丁可复现（`scripts/prepare-pptist.sh`）；严禁重新引入 `docx-preview` |
| 日期与拖拽 | `react-day-picker` v10、`@dnd-kit/react` / `@dnd-kit/dom`（及 `react-arborist` 内置 `@dnd-kit/core`） | 已移除旧 `react-dnd` 与 `dnd-backend.tsx`，所有拖拽交互统一用 `@dnd-kit/*` |
| 测试 | `Vitest` + `@testing-library/react`（`jsdom`） | 组件测试命名 `*.test.tsx`，纯 Store/工具单测命名 `*.test.ts`（`node` 环境） |
| 生成式 UI（OpenUI Lang） | `@openuidev/lang-core` + `@openuidev/react-lang`（锁同一精确版本）+ `@openuidev/intelligent-ui-library` + `zod`（`zod/v4`） | 仅用于 `react/markdown/openui/` 懒加载 chunk：直接复用 `@openuidev/intelligent-ui-library`（`root = Col`），通过其作用域 `ThemeProvider` 将 `--openui-*` / `--intelligent-*` 映射到 `--inno-*` 变量；`HtmlView`、`Image`/`YouTube`、`Form` 必须经 `plugins.generativeUi.capabilities` 按需开启（默认全关），不传 `toolProvider`，表单 `@ToAssistant` 仅复制确认不静默发回合；根 `package.json` `overrides` 将 `@openuidev/react-components` 的 `zustand` 对齐到 `^5.1.1`（其源码仅用 `create` 与 `useShallow`），并将 `@openuidev/react-components` / `intelligent-ui-library` / `devtools` 的 `lucide-react` 对齐到 `^1.85.0`（消除 3 份嵌套副本）；`zod` 经 `vite.zod-alias.ts` 钉到仓库根副本；禁止引入 `@openuidev/react-ui` / `react-headless`（重度重叠现有聊天壳且体积大）；开发态会出现 OpenUI Inspect 浮层，属上游行为。见 [generative-ui.md](../../../docs/features/generative-ui.md) |

---

## 2. 分层边界与 Showcase 复用契约

前端依赖方向由 `src/platform/web-boundaries.test.ts` 的声明式策略（`WEB_LAYER_POLICY`）自动守卫：

1. **单向分层**：`types/` / `platform/` / `api/` → `stores/` → `react/ui/` → `react/`。
   - 严禁在 `react/` 或 `stores/` 中直接调用 `fetch()`，所有 HTTP/SSE 请求收敛到 `src/api/`（`client.ts`）。
   - 严禁在 `react/` 中直接访问 `window.innoDesktop`，桌面桥接统一经 `src/platform/desktop-bridge.ts`。
   - 严禁在 `react/ui/` 中引用 `stores/`、`api/` 或业务组件，也禁止回引已退役旧包（`pi-web-ui` / `mini-lit` / `docx-preview` / `react-dnd`）。
   - `react/ui/` 之外的业务组件新增标准/图标按钮必须复用 `react/ui/index.ts` 的 `Button` / `IconButton`（存量原生 `<button>`、`role="button"`、`<textarea>` 受 `web-boundaries.test.ts` 双向棘轮约束；非 `file`/`hidden` 原生 `<input>`、`<select>`、`<dialog>`、`<progress>`、`<hr>`、`role="switch"`、`role="menu"`、`<Loader2 animate-spin>` 以及 `PromptHost.tsx` 之外的 `window.confirm/alert/prompt` 已锁定为 0）。
2. **`Showcase` 复用约束（极其重要）**：
   - `apps/showcase/`（v3）通过 Vite `@inno-web` 别名直接挂载 `ChatCenter`、`SessionSidebar`、`WorkspacePanel`、`FeaturePage` 与真实 Zustand Store，并以 `globalThis.fetch` mock shim 驱动流式回放；
   - `src/react/chat/` 明确拆分为两层：
     - **纯 props 驱动的展示原语（`chat-presentational-pure`）**：如 `MessageBubble`、`AgentTraceTimeline`、`AnsweredQuestionCard`、`ModelSwitchDivider`、`UserMessageContent`、`TraceTimelinePrimitives`、`TraceDetails`、`FollowUpQueueBar`、`WorkspaceSwitchConfirm`、`QuestionCard`、`OfficeDocumentCards`、`SlashCommandPalette`、`TodoWidget`、`ModelPicker`、`ComposerActionMenu`、`ChatWelcome`、`ContextUsage`、`ModelProviderIcon`，由 `web-boundaries.test.ts` 强制禁止运行时 `stores/` 与 `api/` import（仅允许 `import type`），保证单测与独立渲染复用；
     - **Connected chat 容器与 hooks**：如 `ChatConversation`、`ChatComposerSection`、`ActiveAssistantTurn`、`JobStreamBubbles` 等，负责订阅 Store 并向展示原语传入 props 与回调；
   - 改动 Store 公开方法签名或 `src/types/chat.ts`（`ChatMessage`、`ChatToolRecord`、`ChatStreamEvent`）时，必须同步验证并更新 `apps/showcase/` 与 `scripts/export-showcase-cases.ts`（详见 [apps/showcase/README.md](../../showcase/README.md)）。

---

## 3. React 性能、Hooks 与样式红线

- **高频几何尺寸禁入 Zustand**：窗口缩放与分栏拖拽尺寸（`--inno-workspace-width`、`--inno-chat-reserved-width`、`--sidebar-content-w`）直接写入 DOM CSS 变量，**禁止**接入高频 React `use*Store` selector 触发全树重渲染，也**禁止**在拖动过程中逐像素同步写 `localStorage`（仅在防抖/结束时持久化）。
- **避免同步布局回流**：业务组件禁止新增会在 `window` `resize` 中同步读取 `getComputedStyle` / `getBoundingClientRect` / `scrollWidth` / `scrollHeight` 的监听器；统一使用布局后 `ResizeObserver`，并在 `isLiveLayoutResizing()` 或 `[data-window-expanding]` 期间防抖或推迟状态更新。
- **Hooks 与依赖检查**：修改组件与自定义 Hook 后运行 `npm run lint`（Biome），逐项核查 `useExhaustiveDependencies` / Hook 调用规则；不要靠无脑塞入整个不稳定对象或禁用规则过关。
- **分栏容器查询与几何单一真源**：分栏内部组件（`react/chat/`、`react/btw/`、`BtwPanel.tsx`、`WorkspaceStartPage.tsx`、`WorkspacePanel.tsx`）的响应式布局须使用 `@container/*` 容器查询（如 `@container/conversation-stage`、`@container/btw-thread`、`ws-files`），**禁止**使用 Tailwind 视口断点（`sm:`/`md:`/`max-md:` 等），防止原生扩窗跨越视口断点导致窄栏内容突变换行（由 `web-boundaries.test.ts` 自动守卫）；桌面分栏边框与扩窗锁定偏移统一消费 `stores/app-layout.ts` 的 `DESKTOP_SPLIT_BORDER_WIDTH`，并与 `styles/layout.css` 稳态公式保持 0px 偏差（由 `app.css.test.ts`、`App.preview.test.tsx`、`WorkspacePanel.test.tsx` 守卫）。
- **双主题与字号**：所有新增表面与交互必须在 `light` / `dark` 两套主题与舒适/高效两档密度下自检，遵循 [DESIGN.md](../../../DESIGN.md) 语义 Token，不新增裸色值与一次性字号。
