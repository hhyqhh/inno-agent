# InnoAgent GUI 设计语言与规范

> 状态：现行规范（随 UI 演进持续同步）。适用于 `apps/inno-agent/web/src/` 中由项目维护的 GUI（React 页面、共享控件、弹层与 Electron/Web 共用界面）；具体模块的交互规格拆分在 [docs/features/](./docs/README.md)。

---

## 1. 核心设计语言：双层视觉架构

InnoAgent 采用**「安静的工作台壳层 + 有温度的焦点交互卡」**双层体系，以**苹果连续曲率圆角（`corner-shape`）+ 同心圆角阶梯**作为几何基石，明确区分“日常工具面”与“焦点交互面”：

| 层级 | 覆盖模块 | 表面、圆角与阴影 | 主操作按钮（CTA） | 氛围与图标 |
| --- | --- | --- | --- | --- |
| **Layer 1 · 工作台壳层** | 侧栏、顶栏、设置页、菜单、输入表单、时间线过程行、搜索与常规确认弹层 | 中性 `--inno-surface` / `--inno-border`、`inno-corner-sm` / `md` / `dialog`、普通面板无投影、浮层用 `shadow-inno-panel` | `Button variant="primary"`（中性高对比黑白） | 低噪无光晕；功能性单色线框图标 |
| **Layer 2 · 焦点卡片与展示面** | 欢迎页、问答卡、权限审批卡、待审阅流、子代理组卡、内容/交付物卡、PageBanner | 统一中性 `--inno-surface` 保持明暗色温一致、`inno-corner-card` 外框 + `inno-corner-md` 同心内块、`shadow-inno-card` 轻柔投影（静态 Banner 无投影） | `Button variant="brand"`（全站唯一蓝紫品牌渐变）；破坏/高危用 `danger`；**仅权限审批卡保留按场景着色主按钮** | 顶部克制微光（焦点卡 `--inno-focus-card-wash`；Banner `115deg` 洗色）+ 静态多色渐变 `AssetIcon` |

### 不可破的工程硬红线

1. **双主题与两档密度对称**：新增表面、边界、微光与状态色必须同步验证 `light` / `dark` 与舒适（14px）/ 高效（13px）两档密度；禁止硬编码裸色暗底导致色温割裂。
2. **静态多色 SVG 统一经 `AssetIcon`（禁止方盒套单色线框图标）**：多色渐变 SVG 放 `apps/inno-agent/web/public/`，经 `IconBadge.tsx` 的 `AssetIcon` 以 `<img>` 渲染，避免 DOM 中 `<linearGradient>` ID 冲突并自动应用暗色滤镜。**禁止用“圆角浅底方盒 + 单色线框 icon”充当确认弹窗或卡片的主视觉徽标**——常规确认与输入弹窗以纯文字标题排版为主，高语义场景仅直接裸放已有专属品牌图形。
3. **共享行为基元与键盘安全**：常规控件与弹层优先从 `react/ui/index.ts` 导入，不自建 portal / 原生 `<select>` / 悬浮 toast；全局快捷键必须屏蔽输入框、菜单与打开的模态框（`hasOpenModalDialog()`）。
4. **对比度与排版底线**：文字与状态色满足 WCAG AA（≥4.5:1）；仅使用 `400` / `500` / `600` 标准整数字重；中文可见文本最低 `11px`（`--inno-font-size-micro`）；禁止新增一次性 `text-[Npx]`。
5. **样式层叠与预算守卫**：常规布局与视觉用 Tailwind v4 工具类与 `themes.css` 语义变量；`styles/*.css` 受 `npm run check:css-budget` 白名单与行数上限管控，不新增 `.css` 文件；用户可见文本一律走 `i18next`（`npm run check:translations`）。

---

## 2. 代码中的设计来源

- `apps/inno-agent/web/src/app.css`：样式入口，**仅保留 `@import` 与 `@source`**，按层叠顺序引入第三方样式、Tailwind、`themes.css` 和 `styles/*.css`。
- `apps/inno-agent/web/src/themes.css`：`light` / `dark` 语义变量真源、苹果连续圆角阶梯（`--inno-radius-*` / `--inno-corner-*` 与 `@utility inno-corner-*`）、焦点卡片阴影/微光/品牌主按钮 Token、Tailwind v4 `@theme inline` 桥接，以及 `@custom-variant dark` / `motion-reduce` / `motion-safe`。
- `apps/inno-agent/web/src/styles/`：按域拆分的精简样式表，`base.css` 定义 CJK 优先字体栈、字号映射与滚动羽化类（`.inno-scroll-bottom-fade` / `.inno-scroll-edge-fade` / `.inno-scroll-corner-fade`）；保留样式遵守 Tailwind v4 层叠纪律（局部使用 `@layer components`）。
- `apps/inno-agent/web/src/react/ui/`：共享控件库（`index.ts` 为公开入口），基于 Radix 行为基元包装 InnoAgent 的表面、选中态与键盘行为。

---

## 3. 苹果连续圆角与同心圆角阶梯

Electron 桌面端与现代 Chromium 原生支持 CSS `corner-shape: superellipse(...)`，通过 `@supports (corner-shape: superellipse(1.5))` 渐进增强，不支持的浏览器无缝回退为清晰几何圆角，零 JS 与 `clip-path` 副作用。

| 阶梯工具类（`themes.css`） | 使用场景 | 退化圆角 | 连续圆角（`@supports`） |
| --- | --- | ---: | --- |
| `inno-corner-sm` | 紧凑按钮、菜单项、小标签、内嵌子项 | `8px` | `10px` + `superellipse(1.5)` |
| `inno-corner-md` | 输入框、代码块/命令条、图标底座、普通内嵌卡、子代理单卡 | `10px` | `12px` + `superellipse(1.5)` |
| `inno-corner-card` / `inno-corner-card-t` | 所有焦点卡片（问答、审批、审阅、交付物、子代理组卡）、PageBanner、浮窗 | `18px` | `22px` + `superellipse(1.6)` |
| `inno-corner-dialog` | 中大型模态框与设置弹窗 | `18px` | `20px` + `superellipse(1.55)` |
| `rounded-full` | 胶囊按钮、头像、徽章、进度条、开关轨道 | `9999px` | 保持 `round`（**禁止施加 squircle**） |

- **同心圆角法则**：内嵌元素圆角满足 $R_{\text{inner}} \approx R_{\text{outer}} - \text{padding}$（一般降一档，如 `inno-corner-card` 内嵌 `inno-corner-md`，顶栏与外框贴合用 `inno-corner-card-t`），避免出现“外圆内方”或弧线打架。
- **不再新增任意圆角值**（如 `rounded-[21px]`、`rounded-[13px]`）。

---

## 4. 视觉基础（Tokens）

### 颜色、表面与阴影

色值真源在 `themes.css`，不在普通业务组件中硬编码裸 `#hex`：

| 语义 | 变量 / 工具类 | 用途 |
| --- | --- | --- |
| 页面与中性表面 | `--inno-background`、`--inno-surface`、`--inno-surface-muted`、`--inno-surface-raised` | 全站及所有焦点卡片统一使用中性表面，禁止单卡片自建冷/暖私有暗底 |
| 结构区域 | `--inno-sidebar-*`、`--inno-window-chrome-bg`、`--inno-chat-bg`、`--inno-workspace-bg` / `chrome`、`--inno-settings-*` | 对应布局区域与设置面板层级，禁止跨语义借用 |
| 边界与四层文字 | `--inno-border`、`--inno-border-strong`、`--inno-text`、`--inno-text-muted`、`--inno-text-subtle`、`--inno-text-faint` | 细边界与四层文字对比；不得对已弱化的 `--inno-text-subtle` 再叠加低 `opacity` |
| 品牌、状态与主动作 | `--inno-accent` / `soft`、`--inno-brand-1` / `2`、`--inno-art-gold` / `mint`、`--inno-primary-*`、`--inno-brand-btn-*`、`--inno-send-*`、`--inno-success` / `warning` / `danger` | 状态色仅表达真实状态，不作装饰色 |
| 阴影三阶 | 无阴影 / `shadow-inno-card`（`--inno-shadow-card`）/ `shadow-inno-panel`（`--inno-shadow-panel`） | 壳层与静态 Banner 无阴影；所有焦点卡片共用 `shadow-inno-card`；浮层与模态框用 `shadow-inno-panel` |
| 氛围光晕两类 | `PAGE_BANNER_WASH` / `PAGE_BANNER_TONE`（Banner 统一 `115deg` 线性洗色）；`--inno-focus-card-wash`（焦点卡顶部淡柔光） | 氛围仅停留在顶部浅层，不得影响正文可读性 |
| 滑杆与开关 | `--inno-slider-*`、`--inno-thinking-max-gradient`、`--inno-switch-on` / `off` | 离散滑杆与 `Switch` 轨道 |

- **待发送附件**：文件、内联图片和长文本共用单行等高卡片，外框用 `inno-corner-card`，卡片与「全部」入口用 `inno-corner-md`。允许在中性表面叠加 `--inno-att-*` 类型色渐变，亮色混入比例不超过 9%，暗色从 10% 渐淡至 5%。失败状态统一用危险色。
- **模块局部装饰 Token**：`themes.css` 中 `--inno-welcome-*`、`--inno-terminal-*`、`--inno-reminder-*`、`--inno-ask-*`、`--inno-perm-*`、`--inno-cover-*`、`--inno-session-*`、`--inno-smart-*` 仅限所属模块作用域内维护，禁止跨语义借用。

### 静态多色 `AssetIcon` 资产目录（`apps/inno-agent/web/public/`）

全站彩色图形统一收敛为静态 SVG 资产并按 `28 / 36 / 40 / 44px` 标准档位渲染：

| 资产目录 | 用途与说明 |
| --- | --- |
| `answer-keys/` | 问答卡片 3D 渐变 `A–Z` 选项字母标 |
| `permission-icons/` | 权限审批卡片 6 类多色渐变盾牌（搭配 `--inno-perm-*` 场景主按钮） |
| `review-icons/` | 待审阅流 5 类审阅类型徽章 |
| `content-card-icons/` | Markdown 代码与内容卡片类型图标 |
| `job-icons/`、`learner-themes/`、`workspace-icons/`、`tab-icons/` | 定时任务、学习者画像主题插画、工作区与文件类型图标 |
| `tab-icons/paste.svg` | 输入框长文本附件的紫色双页图标 |
| `skill-icons/`、`skill-packs/`、`plugin-icons/`、`plugin-spotlight/`、`settings-icons/`、`model-facets/`、`provider-icons/` | 技能、插件、设置与模型提供方标识（`provider-icons/` 适配明暗主题单色标） |

### 字体、密度与排版

使用 `styles/base.css` 定义的 CJK 优先字体栈与 `--inno-ui-font-size`，支持 **舒适（14px）** 与 **高效（`:root[data-ui-scale="compact"]`，13px）**，**禁止修改 `html { font-size }`**。

| 角色 | 语义变量 / Tailwind 类 | 舒适 | 高效 |
| --- | --- | ---: | ---: |
| 纯英文/数字角标与键帽（禁用中文） | `--inno-font-size-2xs` / `text-inno-2xs` | 10px | 10px |
| 微型辅助标签（**中文下限**） | `--inno-font-size-micro` / `text-inno-micro` | 11px | 11px |
| 极弱辅助信息 | `--inno-font-size-body-xs` / `text-xs` | 12px | 11px |
| 次级说明/过程行/胶囊 | `--inno-font-size-caption` / `text-inno-caption` | 13px | 12px |
| 默认正文与常规控件 | `--inno-font-size-body-sm` / `text-sm` | 14px | 13px |
| 主要列表标题 | `--inno-font-size-body-md` / `text-base` | 16px | 15px |
| 区块标题 | `--inno-font-size-body-lg` / `text-lg` | 18px | 16px |
| 页面大标题 / 展示标题 | `text-xl` / `text-2xl` | 20 / 24px | 18 / 22px |

- **字重、数字与正文**：全站仅用 `400` / `500` / `600`（禁止 `550`/`650`、小字 `700`、中文斜体与 Tab 选中态切字重位移）；`body` 默认 `tabular-nums`（`.inno-markdown` 正文与 `.inno-trace-work-status` 回退 `normal`）；`.inno-markdown` 与 `.inno-trace-body` 行高锁定整数像素（舒适 `25px` / 高效 `23px`），禁止在 `.inno-markdown--compact` 上叠乘缩字。存量待收口硬编码字号清单统一登记在 [migration-roadmap.md](./docs/guidelines/migration-roadmap.md)。
- **间距与滚动条**：间距以 4px 为基准；常用图标 14 / 16 / 18 / 20px；常规控件高度 28 / 32 / 36px（`compact` 文本按钮 24/22px，图标按钮 20px）。纵向滚动区域禁止裸写 `overflow-y-auto` 而不预留槽位——居中容器用 `.inno-centered-scroll`，非居中列表/侧栏/弹窗用 `.inno-stable-scroll` / `.workspace-scroll` / `.sidebar-scroll`。

---

## 5. 页面 Banner

页面顶部概览、打卡与精选横幅共用 [PageBanner.ts](./apps/inno-agent/web/src/react/ui/PageBanner.ts)（从 `react/ui/index.ts` 导入 `PAGE_BANNER`），加载骨架复用同一布局：

| 布局 | 使用位置 | 最小高度 | 内容边距与插画 |
| --- | --- | --- | --- |
| `overview` | 学习者画像 | 184px | 左右 24px（≥840px 增至 32px）、上下 20px；简介默认两行，标签超宽合并 `+N` |
| `checkIn` | 定时任务 | 184px | 上下 20px、右侧 24px；≥760px 左侧显示日历插画（宽 22%，高 ≤140px） |
| `spotlight` | 插件市场精选 | 184px | 文字起点与画像对齐，右侧预留 36% 插画区；<480px 隐藏插画 |
| `pack` | 技能仓库专题 | 144px | 四周 16px（≥920px 增至 20px），同排等高，插画靠右下，标题与副标题各最多两行 |
| `settings` | 模型、外部服务、MCP | 144px | 左右 24px、上下 20px；<480px 四周 16px 并隐藏插画 |

外框统一 `1px` `--inno-border`、`inno-corner-card`、默认无投影；配色统一 `115deg`（`PAGE_BANNER_WASH` / `PAGE_BANNER_TONE` / 设置表面）；前三种常规横幅在 `<620px` 时最小高度降至 `160px`。

---

## 6. 共享控件族契约（`react/ui/`）

| 语义场景 | 强制复用组件 | 核心规则 |
| --- | --- | --- |
| 按钮 / 图标按钮 | `Button` / `IconButton` | `primary`（壳层中性黑白）、`brand`（焦点卡片蓝紫渐变，权限审批卡允许按场景覆写）、`secondary` / `ghost` / `danger` / `link`；支持 `compact` / `xs` / `sm` / `md` 与 `shape="pill"`；筛选胶囊用 `variant="ghost"` + `shape="pill"` + `filterPillClass(active)`；`IconButton` 必传 `aria-label`；按钮按下仅变色不缩放（整卡可点击允许微弱 `scale-[0.99]`） |
| 悬停提示 | `Tooltip` | 统一替代触发器原生 `title`（iframe/禁用态除外）；延迟 `action`(220ms) / `info`(380ms) / `passive`(520ms)；截断文本用 `onlyWhenTruncated` |
| 页签 / 单选分段 | `Tabs` / `SegmentedControl` | `Tabs` 支持 `underline` / `pill` / `browser` / `steps`；`SegmentedControl` 为互斥单选组（`aria-checked`）带滑动 `.inno-ui-segmented-control__thumb` |
| 输入、日期与开关 | `Input` / `Textarea` / `Switch` / `Checkbox` / `Radio` / `DatePicker` / `TimePicker` | 聚焦加深边界，外层已有输入面时内层用 `variant="bare"`；操作区右对齐「左次右主」 |
| 离散档位滑杆 | `Slider` + `RollingLabel` | 拖动预览、松手提交；最高档支持双色极光与动效（`prefers-reduced-motion` 关闭）；普通数值滑杆传 `maxMotion={false}` |
| 菜单与选择器 | `DropdownMenu*` / `ContextMenu` / `MenuOption` / `SearchableSelect` / `Select` / `Popover` | 菜单非模态；**下拉菜单与弹出列表已选中行不给底色、不改强调字色或字重，仅保留正文色 + 中性勾选 `✓`**，底色仅用于 hover/键盘定位高亮；含滑杆等复杂面板用 `Popover` |
| 页面与弹层容器 | `WorkbenchPage` / `PageSkeletons` / `Dialog` / `ConfirmCard` / `NoticeHost` / `PromptHost` / `PanelErrorBoundary` | 模态框用 `Dialog`（原生 `showModal()` / 局部 `scoped` + `inert`）；输入/确认统一经 `PromptHost`（禁 `window.confirm/alert/prompt`）；通知统一用 `pushNotice` |
| 其它基础原语 | `IconBadge`（`AssetIcon` / `IconBadgeFrame`）/ `Collapsible` / `PopoverSurface` / `Skeleton` / `Spinner` / `ProgressRing` / `ResizeHandle` / `Separator` / `BrandLogo` / `chat/AiDisclaimer` | 静态彩色 SVG 走 `AssetIcon`；悬浮层避让顶栏用 `PopoverSurface` |

---

## 7. 动效、文案与原型落地清单

### 动效基础

优先仅动画 `opacity` / `transform`，持续动画仅用于真实加载或运行态，**必须响应 `prefers-reduced-motion`**。CSS 与 `motion/react`（`useUITransition`）统一消费以下时长层级：

| 变量 | 当前值 | 主要用途 |
| --- | ---: | --- |
| `--inno-dur-fast` | `120ms` | 图标、颜色与短反馈 |
| `--inno-dur-ui` | `160ms` | hover、选中、紧凑菜单与一般控件 |
| `--inno-dur-modal` | `220ms` | 对话框或焦点卡片进出 |
| `--inno-ease-out` / `--inno-ease-in-out` | `cubic-bezier(0.23, 1, 0.32, 1)` / `(0.77, 0, 0.175, 1)` | 进入响应 / 连续展开收起 |

### 文案与术语红线（全站走 `i18next`）

- 中文固定术语：**「提供方」**（不用提供商/服务商/Provider）、**「思考强度」**（不用推理强度）、**「启用 / 停用」**（不用禁用）、**「对话」**、**「Inno Agent」**（带空格），人称统一用**「你」**；
- 搜索占位符统一为**「搜索<对象>…」**（标准省略号 `…`）；中文使用全角标点，中英文/数字间留空格；英文表单标签用 **Sentence case**。

### 原型稿转生产落地核对清单

从 HTML/设计原型（如 `Inno-Questions`、`Inno-Review`、`Inno-Approval`）落入源码时逐项核对：
1. **剥离私有底色与硬圆角**：外框用 `bg-inno-surface` + `inno-corner-card` + `shadow-inno-card`，内嵌块降档用 `inno-corner-md`；
2. **拆静态 SVG 与主按钮**：彩色渐变 SVG 拆入 `public/<module>-icons/` 走 `AssetIcon`；焦点卡主按钮用 `Button variant="brand"`（仅权限审批卡按场景着色）；
3. **补真实边界**：接入两档字号密度、暗色模式、多行/超长内容滚动（`.inno-stable-scroll`）、`@container` 窄分栏与无障碍焦点/`hasOpenModalDialog()` 守卫；
4. **验证门禁**：补单测并跑 `npm run lint`、`npm run build`、`npm run check:translations`、`npm run check:css-budget` 与 `web-boundaries.test.ts`。

---

## 8. 模块级 UI 规格索引（按需阅读）

- **桌面工作台、分栏与侧栏**：[docs/features/desktop-workbench.md](./docs/features/desktop-workbench.md)
- **起始页、文件预览与 Office 编辑器**：[docs/features/workspace-and-office-editors.md](./docs/features/workspace-and-office-editors.md)、[docs/features/word-editor.md](./docs/features/word-editor.md)
- **欢迎页、时间线、问卷与知识图谱**：[docs/features/chat-and-notebook.md](./docs/features/chat-and-notebook.md)
- **权限审批卡片与沙箱**：[docs/features/permissions-and-sandbox.md](./docs/features/permissions-and-sandbox.md)
- **上下文用量指示器 & 思考强度选择器**：[docs/features/context-usage.md](./docs/features/context-usage.md)、[docs/features/reasoning-effort.md](./docs/features/reasoning-effort.md)
- **生成式卡片（OpenUI Lang 围栏）**：[docs/features/generative-ui.md](./docs/features/generative-ui.md)
