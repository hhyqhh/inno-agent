# InnoAgent GUI 设计规范

> 状态：现行规范（随 UI 演进持续同步）。作为新增和调整 GUI 的共同依据，聚焦全局视觉 Token、共享控件契约、动效与全站文案术语；具体模块的界面与交互规格拆分在 [docs/features/](./docs/README.md)。

## 目标与范围

本规范适用于 `apps/inno-agent/web/src/` 中由项目维护的 GUI（React 页面、共享控件、弹层和 Electron/Web 共用界面），约束视觉表现与交互反馈，不替代业务状态或数据流设计。

整体追求克制、轻盈、协调的视觉语言：信息密度高但不拥挤，表面层次明确但不靠重阴影，品牌色用于强调而不铺满界面。**统一指同一语义角色共享基础规则，而非所有控件外观一致。**

## 代码中的设计来源

- `apps/inno-agent/web/src/app.css`：样式入口，**仅保留 `@import` 与 `@source`**，按层叠顺序引入第三方样式、Tailwind、`themes.css` 和 `styles/*.css`。
- `apps/inno-agent/web/src/themes.css`：`light` 和 `dark` 两套主题的语义变量覆写、Tailwind v4 `@theme inline` 桥接（`bg-inno-*` / `text-inno-*` / `shadow-inno-*` / `ease-inno-*`，含 `text-inno-2xs` / `micro` / `caption` 字号），以及绑定应用实际外观与动效偏好的 `@custom-variant dark`、`motion-reduce`、`motion-safe`（基于 `[data-theme]` 与 `[data-effective-motion]`）。
- `apps/inno-agent/web/src/styles/`：按域拆分的精简样式表，`base.css` 定义 CJK 优先字体栈、Tailwind 字号映射、全局基础样式、`:root` 默认语义变量与滚动羽化类（`.inno-scroll-bottom-fade` / `.inno-scroll-edge-fade` / `.inno-scroll-corner-fade`）。**常规页面与业务组件的布局、间距和视觉优先使用 Tailwind v4 工具类与 `react/ui/` 共享变体**；`styles/*.css` 仅保留全局 base/token、Markdown/代码/数学/Mermaid 排版、第三方库覆写、复杂伪元素/关键帧动画与 CSS 变量驱动的动态分栏几何，并受 `scripts/css-budget.json`（`npm run check:css-budget`）白名单与棘轮预算管控。在保留的 `styles/*.css` 中须遵守 Tailwind v4 层叠纪律（局部使用 `@layer components`），避免未分层高权重选择器无意覆盖组件侧 Tailwind 工具类。
- `apps/inno-agent/web/src/react/ui/`：项目共享控件库（`index.ts` 为公开入口），基于 Radix 行为基元包装 InnoAgent 的表面、行高、选中态与键盘行为。业务组件**优先从 `react/ui/index.ts` 导入**，避免直接拼装 Radix 与局部样式。

### 自动化守卫与手工检查

- [app.css.test.ts](./apps/inno-agent/web/src/app.css.test.ts) 等前端测试已覆盖关键布局与交互回归（如全屏预览工具栏、拖动轨道、消息动作焦点等）。
- `npm run check:css-budget` 守卫 `styles/*.css` 文件白名单与总行数预算上限（禁止在白名单外新增 `.css` 文件或向手写样式回涨）；`npm run check:translations` 守卫中英文 i18n 键对称性。
- 视觉 Token、裸色值与明暗主题对称性仍需开发者在审阅与验证阶段重点把关（不新增未映射的一次性像素字号和裸 `#hex` 色值）。

---

## 视觉基础（Tokens）

### 颜色与表面

使用语义变量（色值真源在 `themes.css`，文档不抄具体 hex），**不在普通业务组件中新增裸色值**（局部彩色 SVG 与模块装饰例外见下方小表）：

| 语义 | 变量 | 用途 |
| --- | --- | --- |
| 页面底色 | `--inno-background` | 页面与主工作区背景（共享菜单与弹层跟随此底色） |
| 默认表面 | `--inno-surface` | 输入控件、普通面板和卡片 |
| 柔和内嵌面 | `--inno-surface-muted` | 输入背景、次级区域、弱强调区域 |
| 浮起表面 | `--inno-surface-raised` | 抬起卡片、标签、提示条 |
| 结构区域 | `--inno-sidebar-bg` / `expanded-bg` / `preview-bg` / `rail-bg` / `active` / `title-rest` / `title-active`、`--inno-window-chrome-bg`、`--inno-chat-bg`、`--inno-workspace-bg` / `chrome` | 对应布局区域与状态，禁止跨语义泛用；`--inno-sidebar-panel-bg` 为 `styles/layout.css` 内按侧栏展开/预览态切换的局部别名（指向 `expanded-bg` / `preview-bg`），不在 `themes.css` 重复定义 |
| 边界与文本 | `--inno-border`、`--inno-border-strong`、`--inno-text`、`--inno-text-muted`、`--inno-text-subtle`、`--inno-text-faint` | 细边界与四层文字对比（`--inno-text-faint` 映射 Tailwind `text-inno-text-faint`，用于最弱占位与次要时间戳） |
| 品牌与主动作 | `--inno-accent`、`--inno-accent-soft`、`--inno-brand-1` / `2`、`--inno-art-gold` / `mint`、`--inno-private-skill-*`、`--inno-primary-bg`/`fg`/`bg-hover`、`--inno-send-bg`/`fg`/`bg-hover` | 强调、焦点选中、私有技能与插画配彩；主按钮与发送按钮采用中性高对比色（局部例外见下表） |
| 滑杆与开关 | `--inno-slider-fill` / `fill-max` / `thumb`、`--inno-thinking-max-gradient`、`--inno-switch-on` / `off` | 离散滑杆（最高档为蓝→紫→玫红三段渐变）与 `Switch` 轨道 |
| 设置面板层级 | `--inno-settings-bg` / `card-bg` / `card-hover` / `control-bg` / `control-shadow` / `divider` / `nav-active` / `nav-hover` | 设置弹窗专用画布与无边框卡片层级 |
| 状态色 | `--inno-success`、`--inno-warning`、`--inno-danger`（及自动派生的 `*-bg`、`*-border`） | 仅用于真实状态，不作装饰色 |

- **全局语义 Token vs. 局部装饰 Token**：`themes.css` 中 `--inno-welcome-*`、`--inno-terminal-*`、`--inno-reminder-*`、`--inno-ask-*`、`--inno-cover-*`、`--inno-session-*`、`--inno-smart-*` 属于对应模块的局部装饰变量，新模块禁止跨语义借用，仅在该模块范围内维护。
- **局部彩色 SVG 与视觉例外台账**（静态彩色 SVG 统一经 `IconBadge.tsx` 的 `AssetIcon` 以 `<img>` 渲染，避免 DOM 中 gradient ID 冲突并自动应用暗色滤镜）：

| 模块 / 资产目录（`apps/inno-agent/web/public/`） | 允许的局部视觉例外 |
| --- | --- |
| 终端 / 品牌 / 预设 / `ThemePicker.tsx` | 终端配色、品牌 Logo、Presets 元数据、昼夜风景预览 SVG |
| 问答卡片（`answer-keys/`） | 蓝白渐变主操作按钮、`21px` 圆角、书签分叶托盘与 3D 渐变 `A–Z` 字母标 |
| 内容卡片（`content-card-icons/`） | 蓝紫渐变胶囊主按钮、`rounded-full` 工具栏与彩色类型图标 |
| 待审阅流（`review-icons/`） | 单焦点手风琴高亮渐变卡、蓝紫渐变胶囊主按钮与审阅类型徽章 |
| 任务 / 画像 / 工作区（`job-icons/`、`learner-themes/`、`workspace-icons/`、`tab-icons/`） | 渐变任务图标、日历与学科主题插画、`ConceptTile`/偏好徽标与文件类型图标 |
| 技能 / 插件 / 设置 / 模型（`skill-icons/`、`skill-packs/`、`plugin-icons/`、`plugin-spotlight/`、`settings-icons/`、`model-facets/`、`provider-icons/`） | 多色图标徽章与提供方标识（`provider-icons/` 适配明暗主题单色标） |
| 新建工作区入口 CTA（`.inno-ws-generate-btn`） | `color-mix` 柔和蓝呼应插画 |

先用表面明度、留白与文字层级建立主次，再加边框或颜色；浅色与深色主题必须同步维护。

### 字体与界面密度

使用 `styles/base.css` 定义的 CJK 优先字体栈与单一基准变量 `--inno-ui-font-size`，支持 **舒适（默认，14px）** 与 **高效（`:root[data-ui-scale="compact"]`，13px）**。**禁止修改 `html { font-size }`**。

| 角色 | 语义变量 / Tailwind 类 | 舒适 | 高效 |
| --- | --- | ---: | ---: |
| 纯英文/数字角标与键帽（禁用中文） | `--inno-font-size-2xs` | 10px | 10px |
| 微型辅助标签（**中文下限**） | `--inno-font-size-micro` | 11px | 11px |
| 极弱辅助信息 | `--inno-font-size-body-xs` / `text-xs` | 12px | 11px |
| 次级说明/过程行/胶囊 | `--inno-font-size-caption` | 13px | 12px |
| 默认正文与常规控件 | `--inno-font-size-body-sm` / `text-sm` | 14px | 13px |
| 主要列表标题 | `--inno-font-size-body-md` / `text-base` | 16px | 15px |
| 区块标题 | `--inno-font-size-body-lg` / `text-lg` | 18px | 16px |
| 页面大标题 | `--text-xl` / `text-xl` | 20px | 18px |
| 统计/展示标题 | `--text-2xl` / `text-2xl` | 24px | 22px |

新增界面必须复用上表变量或 Tailwind 字号类以联动界面密度，**禁止新增硬编码 `text-[11px]`、`text-[13px]` 等一次性像素字号**（`web/src/` 非测试文件中的存量 `text-[Npx]` / 小数像素字号目前仍有 9 处待收口：`WorkspaceSwitcher.tsx`、`PluginsPanel.tsx`、`PluginRowCard.tsx`、`QuestionDialog.tsx`、`AnsweredQuestionCard.tsx`、`CancelledQuestionCard.tsx`、`PermissionModeControl.tsx`、`OverviewView.tsx`、`OpenUILangCardRenderer.tsx`，均视为**待收口存量、禁止新增**）；`--inno-font-size-2xs` 仅用于纯英文/数字/符号徽章与键帽，中文可见文本最低 `11px`（`--inno-font-size-micro`）。

- **字重、等宽回退与对比度**：
  - 全站仅使用 `400` / `500` / `600` 标准整数字重（`--inno-font-weight-*` 已联动 Tailwind `--font-weight-*`；非测试文件中 `font-bold` 已清零），禁止 `550` / `620` / `650` 等非标字重、小字 `700`、中文斜体（`font-style: italic`）以及在 Tab / 筛选胶囊 / 分段控件选中态切换字重引起位移。
  - `styles/base.css` 覆写未分层 `--font-mono` / `--default-mono-font-family` 追加中文回退栈，确保代码与 `<pre>` 内中英文混排观感一致。
  - 深色 `--inno-text-subtle`（`#ababab`）、浅色 `--inno-warning`（`#9a5200`）与 `--inno-danger`（`#be1f1c`）满足 WCAG AA（≥4.5:1）；不得对已弱化的 `--inno-text-subtle` 再叠加低 `opacity` 或 `color-mix`。
  - `.inno-markdown` 与 `.inno-trace-body` 默认行高锁定整数像素并对齐 ZCode `leading-[1.75]`（舒适 `25px` ≈ `1.79` / 高效 `23px` ≈ `1.77`，避免 `TraceCollapsible` 过渡期间子像素抖动）；标题间距统一 `mt-6 mb-4`（`h1`/`h2`/`h3–h6` 字号对应 `18`/`16`/`14px`），列表 `my-3 space-y-1.5`、引用块 `my-4 border-l-2 pl-3`、行内代码 `12px`/`11px`；禁止在 `.inno-markdown--compact` 上叠乘 `0.96em` 缩字。
- **数字等宽**：`styles/base.css` 在 `body` 默认启用 `font-variant-numeric: tabular-nums`，保证时间、计数、角标、文件大小、token 用量与状态数值纵列对齐不抖动；`.inno-markdown` 正文与 `.inno-trace-work-status` 回退 `font-variant-numeric: normal` 以保持阅读字距自然，`.inno-markdown :where(table)` 单独保持 `tabular-nums`。新写普通 UI 组件无需重复手写 `tabular-nums`（仅在 `.inno-markdown` 内部自定义数值控件时按需显式声明）。

### 间距、尺寸、圆角与阴影

- **间距与尺寸**：以 4px 为基准（4 / 8 / 12 / 16 / 24px）。常用图标 14 / 16 / 18 / 20px；常规控件高度 28 / 32 / 36px（`Button` `compact` 文本按钮舒适 `min-height: 24px` / 高效 `22px`、字号 `12/11px`，仅用于高密度辅助区；`compact` 图标按钮保持 `20px`；主要/触控操作从 `xs` 28px 起）。
- **圆角层级**：
  - `rounded-md`（6px）：极紧凑行与小控件；
  - `rounded-lg`（8px）：普通表单控件（`Input`/`Textarea`/`Select`/`Button`）与紧凑列表项卡片；
  - `rounded-xl`（12px）：独立区块卡片、设置页 `SettingsFieldTile`、表单弹窗输入框及轻量确认卡；
  - `rounded-2xl`（16px）：中大型模态框与设置页 `SettingsCard`；
  - `rounded-full`：仅用于标签、胶囊控件、搜索胶囊或圆形图标按钮。
  - 内嵌控件圆角必须小于或等于外层容器；不新增任意圆角值。
- **阴影**：靠背景差与细边界建立基础层次；普通卡片不用明显阴影；菜单与对话框使用克制的统一浮层阴影。
- **滚动条防抖动与羽化**：纵向可滚动区域禁止裸写 `overflow-y: auto` / `overflow-y-auto` 而不预留槽位——居中内容容器用 `.inno-centered-scroll`（`scrollbar-gutter: stable both-edges`），非居中列表、侧边栏与弹窗正文用 `.inno-stable-scroll` / `.workspace-scroll` / `.sidebar-scroll`（`scrollbar-gutter: stable`），防止滚动条出现时内容向左跳动。羽化遮罩统一复用 `styles/base.css` 的 `.inno-scroll-bottom-fade`（底缘）、`.inno-scroll-edge-fade`（配合 `useScrollEdgeFade` 双向动态羽化）与 `.inno-scroll-corner-fade`（圆角面板右侧滚动条角落羽化，仅用于透明背景滚动容器且动画/缩放期间自动暂停）。

---

## 页面 Banner

页面顶部用于概览、打卡或精选推荐的横幅共用 [PageBanner.ts](./apps/inno-agent/web/src/react/ui/PageBanner.ts)。业务组件从 `react/ui/index.ts` 引入 `PAGE_BANNER`，按下表选择布局。加载骨架与内容复用同一个布局。状态通知、对话消息、弹窗标题和普通列表卡片沿用各自的控件规范。

| 布局 | 使用位置 | 最小高度 | 内容边距与插画 |
| --- | --- | --- | --- |
| `overview` | 学习者画像 | 184px | 左右 24px、上下 20px。容器达到 840px 时左右增至 32px。简介默认两行，展开后自然增高，方向标签超宽时合并为 `+N` |
| `checkIn` | 定时任务 | 184px | 上下 20px、右侧 24px。容器达到 760px 时左侧显示日历插画，占宽 22%，最高 140px |
| `spotlight` | 插件市场精选 | 184px | 文字起点与画像对齐，右侧为插画预留 36%。容器不足 480px 时隐藏插画 |
| `pack` | 技能仓库专题 | 144px | 四周 16px，容器达到 920px 时增至 20px。同排等高，插画靠右下，标题和副标题各至多两行 |
| `settings` | 模型、外部服务、MCP | 144px | 左右 24px、上下 20px。容器不足 480px 时四周 16px 并隐藏插画 |

- **外框**统一为 1px 实线 `--inno-border`、16px 圆角（`rounded-2xl`），默认无投影。整块可点击时用外置焦点轮廓，交互时保持边框宽度和内容位置不变。
- **尺寸**随所在内容列铺满。按容器宽度响应，前三种常规横幅在不足 620px 时最小高度降至 160px、上下和文字起始侧留白降至 16px。打卡周历换到下一行，画像隐藏插画。长文案、英文和换行控件可撑高横幅。
- **配色**以浅色或深色主题表面为底，渐变方向统一为 115°。概览与打卡使用 `PAGE_BANNER_WASH`，专题与精选用 `PAGE_BANNER_TONE`，设置页用设置专属表面。正文使用语义文本色，状态色仅表达实际状态。
- **文字**主标题使用 `text-xl`，宽容器可升至 `text-2xl`。专题、设置与打卡的区块标题使用 `text-base` 或 `text-lg`，主计数使用 `text-2xl`。辅助文案随界面密度缩放，图文分区，操作优先于装饰。

---

## 共享控件族契约（`react/ui/`）

| 语义场景 | 强制复用组件 | 核心规则 |
| --- | --- | --- |
| 按钮 / 图标按钮 | `Button` / `IconButton` | 使用 `primary` / `secondary` / `ghost` / `danger` / `link`、`compact` / `xs` / `sm` / `md` 与可选 `shape="pill"`；筛选与选项胶囊统一用 `variant="ghost"` + `shape="pill"` + `filterPillClass(active)`（无边框浅蓝底 `bg-inno-accent-soft text-inno-accent` + `aria-pressed`）；`IconButton` 必传 `aria-label`；按下仅变色不默认缩放；键盘保留焦点环、程序化恢复聚焦不显焦点环 |
| 悬停提示 | `Tooltip` | 统一替代触发器原生 `title`（`Button`/`IconButton`/菜单等自动接入；iframe/禁用控件保留原生 `title`）；延迟分 `action`(220ms) / `info`(380ms) / `passive`(520ms)；截断文本用 `onlyWhenTruncated`；只做透明度淡入淡出 |
| 页签 / 单选分段 | `Tabs` / `SegmentedControl` | `Tabs` 支持 `underline` / `pill` / `browser` / `steps`；可关闭页签支持 Delete 关闭与焦点回退。`SegmentedControl` 为互斥单选组（`aria-checked`），支持 `default` / `toolbar` / `rail` 变体与滑动 `.inno-ui-segmented-control__thumb` |
| 输入、日期与开关 | `Input` / `Textarea` / `Switch` / `Checkbox` / `Radio` / `DatePicker` / `TimePicker` | 聚焦用中性加深边界（不用蓝框/外发光）；外层已有输入面时内层用 `variant="bare"`，禁用双层焦点环；带图标用 `hasLeadingAdornment` / `hasTrailingAdornment`；设置表单包裹 `react/settings/primitives.tsx` 的 `SettingsFieldTile`；操作区右对齐「左次右主」 |
| 离散档位滑杆 | `Slider` + `RollingLabel` | 用于随模型变化或有强度的命名档位；拖动预览、松手提交；22px 内凹圆角方槽（7px 圆角）+ 每档 1 根垂直刻度柱 + 18×18px 方帽推块（28px 命中区）；`RollingLabel` 支持升/降双向滚动；最高档采用纯双色右向极光、中轴细弦、一箭穿星与推块竖线充能（全部仅动画 `transform`/`opacity`，按需挂载并在 `prefers-reduced-motion` 下关闭）；普通数值滑杆传 `maxMotion={false}`，顶档不挂庆典动效并按普通档位绘制 |
| 菜单与选择器 | `DropdownMenu*` / `ContextMenu` / `MenuOption` / `SearchableSelect` / `Select` / `Popover` | 菜单与 `Popover` 非模态，外部点击同时关闭并触发目标；**所有下拉菜单与弹出列表选择器的已选中行禁止给底色、禁止改强调字色或切换字重，仅保留默认正文色 + 中性勾选标记 `✓`（`text-inno-text` / `text-inno-text-muted`）**，底色仅用于鼠标 hover 或键盘定位高亮的中性 `--inno-surface-muted`（本条专指菜单与弹出列表，不约束侧栏激活行、筛选胶囊、分段控件与触发按钮展开态）；含滑杆等复杂交互面板用 `Popover`（如 `ModelPicker` 顶部标题+管理入口与独立思考强度区）；禁止业务代码自建 portal / outside-click / 原生 `<select>` |
| 页面与弹层容器 | `WorkbenchPage` / `PageSkeletons` / `Dialog` / `ConfirmCard` / `NoticeHost` / `PromptHost` / `PanelErrorBoundary` | 功能页复用 `WorkbenchPage`（`max-w-[1080px]`）与统一加载骨架 `PageSkeletons`；模态框用 `Dialog`（原生 `showModal()` + `rgba(0,0,0,0.4)` 遮罩，局部用 `scoped` + `inert`，要求 `pointerdown` 落在遮罩才关闭）；二次确认用 `ConfirmCard`；输入/确认弹窗统一经 `PromptHost`（禁直接调 `window.confirm/alert/prompt`）；提示用 `pushNotice`（`toast` ≤ 3 条，`banner` 支持倒计时），禁止业务自建悬浮 toast；面板级异常使用 `PanelErrorBoundary` 兜底 |
| 其它已导出基础原语 | `IconBadge`（`AssetIcon` / `IconBadgeFrame`）/ `Collapsible` / `PopoverSurface`（含 macOS 红绿灯避让 `MAC_TITLEBAR_COLLISION_TOP`）/ `Skeleton` / `Spinner` / `ProgressRing` / `ResizeHandle` / `Separator` / `BrandLogo` / `chat/AiDisclaimer` | 静态彩色 SVG 统一经 `AssetIcon` 走 `<img>`；悬浮层避让顶栏使用 `PopoverSurface`；对话与 BTW 输入框下方统一挂载共享 `AiDisclaimer` |

---

## 动效基础

优先仅动画 `opacity` 和 `transform`，避免布局重排和锚点漂移；持续动画仅用于真实加载或运行状态。**必须响应 `prefers-reduced-motion`**。

| 变量 | 当前值 | 主要用途 |
| --- | ---: | --- |
| `--inno-dur-fast` | `120ms` | 图标、颜色与短反馈 |
| `--inno-dur-ui` | `160ms` | hover、选中、紧凑菜单与一般控件 |
| `--inno-dur-modal` | `220ms` | 对话框或较大面板进出 |
| `--inno-ease-out` | `cubic-bezier(0.23, 1, 0.32, 1)` | 常见进入与响应 |
| `--inno-ease-in-out` | `cubic-bezier(0.77, 0, 0.175, 1)` | 连续展开与收起 |

CSS 与 `motion/react`（`useUITransition`）统一消费以上时长层级，**不在业务组件内联新时长或对 CSS 变量直接做 JS 色彩插值**。

---

## 主题、可访问性与文案规范

- **主题与响应式**：新增表面/边界/状态必须同时验证 `light` 与 `dark`；跟随系统开关实时生效；窄屏下不隐藏主要操作、不依赖固定宽度单行截断。
- **可访问性**：菜单/选择器支持完整键盘路径与 ARIA role/state；焦点必须可见；状态不能只靠颜色传达。
- **全站文案与术语红线**（用户可见文本一律走 `i18next`，中英文键保持对称）：
  - 中文固定术语：**「提供方」**（不用提供商/服务商/Provider）、**「思考强度」**（不用推理强度）、**「启用 / 停用」**（不用禁用）、**「对话」**、**「Inno Agent」**（带空格），人称统一用**「你」**；
  - 搜索占位符统一为**「搜索<对象>…」**（标准省略号 `…`，不用 `...`）；
  - 中文界面使用全角标点（`，`、`：`、`（）`、`？`），中英文/数字间留空格；
  - 英文表单标签采用 **Sentence case**（如 `Provider ID`、`API Key`、`Supports reasoning`）。

---

## 模块级 UI 规格索引（按需阅读）

- **桌面工作台、分栏与侧栏**：[docs/features/desktop-workbench.md](./docs/features/desktop-workbench.md)
- **起始页、文件预览与 Office 编辑器**：[docs/features/workspace-and-office-editors.md](./docs/features/workspace-and-office-editors.md)、[docs/features/word-editor.md](./docs/features/word-editor.md)
- **欢迎页、时间线、问卷与知识图谱**：[docs/features/chat-and-notebook.md](./docs/features/chat-and-notebook.md)
- **上下文用量指示器 & 思考强度选择器**：[docs/features/context-usage.md](./docs/features/context-usage.md)、[docs/features/reasoning-effort.md](./docs/features/reasoning-effort.md)
- **生成式卡片（OpenUI Lang 围栏）**：[docs/features/generative-ui.md](./docs/features/generative-ui.md)

---

## 渐进迁移规则

1. 先复用现有 token 与 `react/ui/`；跨组件重复需求再提炼为共享变体。
2. 按语义组件族分批收敛，不在单次 PR 中无关扫改未迁移页面。
3. 有意保留的例外需在对应规范说明原因；新增全局 token 必须具备跨组件语义。
