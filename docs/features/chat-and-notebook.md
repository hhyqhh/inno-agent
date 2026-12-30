# 对话欢迎页、时间线、问卷与知识图谱规格

> 本文档从根目录 `DESIGN.md` 拆出，约束欢迎页、聊天时间线、问卷卡片、模型/工作区弹窗及知识图谱的局部交互细节；全局 Token 与共享控件规则见 [DESIGN.md](../../DESIGN.md)。

## 新建会话欢迎页与 Composer

- **欢迎页视觉布局**：在 `themes.css` 双主题语义令牌驱动下呈现三层环境光晕、细指针桌面悬浮跟随辉光（尊重 `prefers-reduced-motion`）与渐变细边欢迎输入卡；顶部居中展示内联 `IA` 矢量标识、问候语（`welcome.greeting`）与笔刷下划线（含首屏分步入场编排，交互即提前收敛）。
- **输入区与常用技能栏**：`ChatComposer` 欢迎态将工作区选择、权限开关与 `ModelPicker` 内联嵌入工具栏；输入卡下方由 `SkillQuickBar` 展示最多 4 个工作区可见真实技能（合并全局技能与当前/关联工作区 `<workspace>/.skills/` 私有技能）及分裂胶囊「更多｜管理首页技能」，点击胶囊插入 `$skill` 气泡（兼容关闭气泡时降级文本）与对应预设提示词。切换工作区时若输入框内的技能在目标工作区不可用：未改动的快捷起手稿自动整段清空，用户已编辑草稿则仅移除失效技能气泡并保留正文与轻提示。「更多」浮层支持搜索、上下键导航与快捷跳转「技能仓库 / 管理首页技能」；「管理首页技能」弹窗（`HomeQuickSkillsDialog` + `QuickSkillSlotDock`）支持 4 槽位 `@dnd-kit/react` 拖拽排序、双向替换/交换位置、分类与关键词筛选、一键恢复推荐与未保存退出确认，允许清空全部 4 槽并仅保留「更多｜管理」胶囊。配置按工作区（含 `"__temp__"` 临时工作区）持久化至 `InnoUiConfig.homeQuickSkills`（`PUT /api/settings/home-quick-skills`）并经 `useHomeQuickSkillsStore` 与 `localStorage` 双向同步。
- **可折叠概览面板与快捷区管理**：分隔栏下方通过 `#brief` 展示双栏概览（默认折叠；可在「设置 → 通用 → 界面与布局」切换 `collapsed` / `expanded` / `remember` / `hidden` 并存入 `inno.homeBriefDisplayMode`，`remember` 模式下手动折叠状态持久化到 `inno.homeBriefCollapsed`）：左侧 `RecentConversationsCard` 展示最近 3 条未归档对话（点击直达会话、支持 inline 搜索 `AllConversationsView` 与重命名）；右上 `ShortcutShelf` 每页展示 3 张快捷卡片（支持 `workspace:` / `skill:` / `chat:` / `reminder:` / `reminders`）；右下 `ReminderStackCard` 展示堆叠日历提醒卡片，支持一键完成（一次性 `runAt` 停用，周期 `cron` 按方案 A 仅标记当前周期完成并推演下一周期）与撤销，`ReminderTimelineDialog` 按天分组展示全部待办。点击「管理」可在同页舞台切入 `HomeShortcutsOrganizer`（`@dnd-kit/react` 拖拽排序、实时 3 格预览与撤销提示）及多选 `ShortcutLibraryDialog`。
- **Composer 组合表面与纯展示边界**：`ChatWelcome` 与 `ChatComposer` 保持纯 props 驱动，不直接依赖 store。聚焦时只加深外层边界，不加额外外发光；内部集成 `SmartInput` 令牌层、`ComposerActionMenu`、`ChatUploadChips` 与 `ContextUsage`。活跃对话与 BTW 输入框下方统一挂载共享 `AiDisclaimer` 组件。
- **窄列响应**：输入区按容器宽度响应；会话工具栏优先保持单行（附件与权限靠左，模型与发送靠右，模型名优先省略），窄列下允许换行。

## 聊天时间线与过程展示

- **字号联动**：工作状态使用 `--inno-font-size-body-sm`，过程行使用 `--inno-font-size-caption`，系统事件与展开详情使用 `--inno-font-size-body-xs`，微标签使用 `--inno-font-size-micro`，均随舒适/高效界面密度同步缩放。
- **过程与思考内容**：默认展开方式遵循 `taskProcessDisplay`（`summary` / `expanded` / `collapsed`；`collapsed` 在运行中与完成后均默认收起过程，点击时间线状态行按需展开，问卷/权限审批/错误仍直接展示）。思考正文保留 Markdown 段落与代码语义，长内容在详情内滚动；工具优先展示最终文本与实时输出，错误直接可见；参数与完整返回值收进可折叠「原始数据」共享页签（等宽可复制）。原始工具名作次级信息保留；展开正文只保留淡竖线，连续过程行边框保持完整。

## 问卷与回答存档卡片

- 卡片最大宽度 28rem（带代码预览时 44rem），窄列随可用宽度收缩；自定义答案保持常驻 36px 紧凑多行输入并允许纵向拖拽调整（选中选项时禁用但保留草稿）；卡片随当前内容自然排版，不锁定历史最大高度。
- **小标题（`header`）与回退**：`bundled-plugins.ts` 在注册 `ask_user_question` 时克隆参数 schema，将 `header.maxLength` 收紧为 `12` 并在描述与系统提示词中引导中文 2–4 字 / 英文 1–2 词（不直接硬锁 `maxLength: 4` 以免误伤英文与混排短标签）；前端 `readQuestions` 在 `header` 缺失时留空并由 UI 回退为 `question.shortTab`（`题1` / `Q1`），避免整句题干撑爆页签，溢出部分使用 `Tooltip onlyWhenTruncated`。
- **多题导航与跳题**：2–4 题采用书签分叶 `Tabs`（`layoutId` 滑块，固定 `500` 字重防抖动，完成态序号切换为勾选）+ 右侧圆形完成度 `QuestionMeter`（`k / n`，点击展开内嵌概览抽屉跳题）；主按钮统一走 `buildNextBlankIndex` 跳过已答题并在存在前置未答题时显示「去补答」。
- **选项字母标与快捷键**：`OptionRow` 保留原生 `<Radio>` / `<Checkbox>`，左侧使用 `public/answer-keys/A–Z.svg` 3D 渐变字母标（`DESIGN.md` 显式局部例外，超过 26 项回退圆角键帽），支持 `A–Z`、`1–9`、`←`/`→`、`Enter`（输入框内 `Cmd/Ctrl+Enter`）快捷键并在 IME 组合态、修饰键、输入框与模态框打开时自动屏蔽；单题单选提交时执行字母标飞入摘要动效（尊重 `prefers-reduced-motion`）。
- **提交后折叠与展开明细**：本轮回复进行中，1 题与 4 题提交后默认折叠（单题摘要为 `进度环 | 主题 | 答案`，展开后头部收敛为 `进度环 | 主题 · 状态`，不重复挂答案；多题摘要为 `进度环  答案1 · 答案2  已提交 · N 题`，不叠加多余状态胶囊），2–3 题提交后自动展开逐题明细列表（`.pair` 单行：`字母标 + 主题 + 答案 + 旋转箭头`，按手风琴一次仅展开一题；展开后与单题展开态一致，直接显示完整题干、全部 A–D 只读选项、自定义回答或预览；`CancelledQuestionCard` 同步采用 `01…0N` `.pair` 行手风琴与完整只读选项）；**本轮任务完成后（`autoCollapse`），1–4 题卡片统一自动收起为单行摘要**（打开历史会话同理），仍可随时点击展开。展开态顶栏在渐变背景之上叠加半透明 `::before` 悬停高亮层（`enabled:hover:before:opacity-100`），避免渐变简写遮挡 hover 反馈。展开状态支持 `Escape` 收起并把焦点归位至触发按钮。
- 冷启动恢复的问卷在卡片内显示「等待回答」与提问时间；取消后保留可展开的「已取消」卡片供回看；续答被停止时在后续过程显示「续答已停止」。
- **字号与层级**（含 `embedded` 已取消卡片，统一覆盖 `.inno-markdown--compact`）：头部与题签保持 `500` 字重（选中靠颜色/底线区分，不切字重；舒适 `min-height: 36px` / 高效 `32px`）；题干舒适 `14/21px` `500` / 高效 `13/20px` `500`；选项标题舒适 `14/20px` `500` / 高效 `13/19px` `500`；选项描述舒适 `13/18px` `400` / 高效 `12/17px` `400`；行内代码 `0.92em`。侧边栏副标题与悬停预览遇到持久化问卷续答载荷时自动摘要为可读答案文本。

## 模型面板、工作区选择器与图标

- **工作区菜单**：可搜索列表纵向滚动（长选项省略、禁止横向滚动，选项行高 36px）；底部固定操作区放「不使用工作区」与「新建工作区」（不随列表滚动）。已选名称保持正文色，仅在最右侧使用中性勾选标记；排序菜单同理。
- **模型选择面板**：使用 `Popover`（而非 `DropdownMenu`，避免菜单悬停/首字母跳转打断滑杆拖动）。上方模型列表滚动，下方固定「思考强度」与 `Slider`（只列出当前模型后端能力表支持的档位，不支持推理时不显示，单档只显示名称），末尾是「管理模型」；选模型或调档后保持打开，外部点击或 Escape 关闭。
- **模型与提供方图标**：优先提供方图标（如火山方舟下的模型均用火山引擎标），无提供方图标时回退模型图标，均不识别时用统一机器人标；平台预设用平台图标。图标均为 ≤ 3 KB 单行 SVG（MIT，来源记录在 `apps/inno-agent/web/public/provider-icons/README.md`），单色标记适配明暗主题对齐 `--inno-text`。

## 知识图谱（Wiki Graph）

- **阅读视角优先**：默认居中于选中节点及其邻居，或最大连通节点群；标签基础字号 12px，默认缩放至少为 `1`；孤立节点受中心吸引靠近主体并保持防重叠间距。「查看全图」展示全量可见节点，「回到默认视图」恢复阅读视角。
- **视角锁定**：力布局结束后只自动调整一次视角；用户开始平移、缩放、拖动节点或切换全图后不再自动拉回。全图缩放下隐藏过密普通标签，悬停或选中时显示完整名称及关系。
