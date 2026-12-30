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
| 生成式 UI（OpenUI Lang） | `@openuidev/lang-core` + `@openuidev/react-lang`（锁同版本）+ `@openuidev/intelligent-ui-library` + `zod`（`zod/v4`） | 仅用于 `react/markdown/openui/` 懒加载 chunk；`HtmlView`/`Image`+`YouTube`/`Form` 默认全关，不传 `toolProvider`；禁引 `@openuidev/react-ui` / `react-headless`；`overrides`、`vite.zod-alias.ts` 与降级规则详见 [generative-ui.md](../../../docs/features/generative-ui.md) |

---

## 2. 分层边界与 Showcase 复用契约

前端依赖方向由 `src/platform/web-boundaries.test.ts` 的声明式策略（`WEB_LAYER_POLICY`）自动守卫：

1. **单向分层**：`types/` / `platform/` / `api/` → `stores/` → `react/ui/` → `react/`。
   - 严禁在 `react/` 或 `stores/` 中直接调用 `fetch()`，所有 HTTP/SSE 请求收敛到 `src/api/`（`client.ts`）。
   - 严禁在 `react/` 中直接访问 `window.innoDesktop`，桌面桥接统一经 `src/platform/desktop-bridge.ts`。
   - 严禁在 `react/ui/` 中引用 `stores/`、`api/` 或业务组件，也禁止回引已退役旧包（`pi-web-ui` / `mini-lit` / `docx-preview` / `react-dnd`）。
   - `react/ui/` 之外的新增标准/图标按钮必须复用 `Button` / `IconButton`；存量原生元素与零容忍禁用清单由 `web-boundaries.test.ts` 双向棘轮守卫。
2. **`Showcase` 复用约束**：
   - `apps/showcase/` 通过 Vite `@inno-web` 别名直接挂载产品 UI 与真实 Zustand Store；
   - `src/react/chat/` 分为纯 props 展示原语（`chat-presentational-pure`，由 `web-boundaries.test.ts` 禁止运行时 `stores/` 与 `api/` import，仅允 `import type`）与 Connected 容器层；
   - 改动 Store 公开方法签名或 `src/types/chat.ts`（`ChatMessage`、`ChatToolRecord`、`ChatStreamEvent`）时，须同步验证 `apps/showcase/` 与 `scripts/export-showcase-cases.ts`（见 [apps/showcase/README.md](../../showcase/README.md)）。

---

## 3. React 性能、Hooks 与样式红线

- **高频几何尺寸禁入 Zustand**：`--inno-workspace-width`、`--inno-chat-reserved-width`、`--sidebar-content-w` 直写 DOM CSS 变量，禁入高频 selector，拖动中禁逐像素写 `localStorage`。
- **避免同步布局回流**：禁在 `window` `resize` 中同步读 `getComputedStyle` / `getBoundingClientRect` / `scrollWidth` / `scrollHeight`；统一用 `ResizeObserver` 并在 `isLiveLayoutResizing()` 或 `[data-window-expanding]` 期间防抖。
- **Hooks 与依赖检查**：改组件/Hook 后运行 `npm run lint` 核查 `useExhaustiveDependencies`，勿盲目塞整个对象或禁用规则。
- **分栏容器查询与几何单一真源**：分栏内部组件须用 `@container/*`，禁 Tailwind 视口断点（`sm:`/`md:`/`max-md:` 等，`web-boundaries.test.ts` 守卫）；分栏边框与扩窗偏移统一消费 `DESKTOP_SPLIT_BORDER_WIDTH`（`stores/app-layout.ts`）。
- **双主题与字号**：新增表面/交互须自检 `light`/`dark` 与两档密度，遵循 [DESIGN.md](../../../DESIGN.md) 语义 Token。
