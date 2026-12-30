# 文档写作与维护规范（Documentation Standard）

本规范定义本仓文档的**单一事实归属**、**写作前核查**、**反 PR/审稿腔清单**与**破坏性变更即时记录规则**。全局开发红线见根 [AGENTS.md](../../AGENTS.md)，目录总索引见 [docs/README.md](../README.md)。

---

## 1. 单一事实归属（One Home per Fact）

每条事实只保留一个权威位置，其他文档用相对链接引用，不复制粘贴：

| 目录 / 文件 | 职责（应该放什么） | 不该放什么 |
| --- | --- | --- |
| 根 [AGENTS.md](../../AGENTS.md) | 每次会话必须遵守的简短常驻指令 + 链接 | 长示例、故障排查故事、按场景才用到的操作步骤 |
| 子目录 `AGENTS.md` | 该目录专属的架构边界、选型白名单与红线 | 根文件已覆盖的全局规范 |
| [CONTEXT.md](../../CONTEXT.md) | 领域词汇表（唯一术语裁决） | 视觉 Token（归 [DESIGN.md](../../DESIGN.md)）、实现细节 |
| `docs/architecture/` | **现行**系统架构、协议契约、模块职责 | 已落地的历史 RFC（迁入 `docs/archive/`）、事故叙事 |
| `docs/features/` | 当前已实现特性的行为规格与配置说明 | 阶段进度标记（`Phase N`、`已落地`）、PR 流水账 |
| `docs/cookbook/` | 面向贡献者的逐文件操作清单与验证步骤 | 重复解释架构背景或历史取舍 |
| `docs/guidelines/` | 跨模块工程纪律、测试策略、技术债台账、破坏性变更台账 | 单个业务的接口参数表 |
| `docs/postmortem/` | 隐蔽且系统性的事故复盘（唯一允许写排查时间线的地方） | 常规 bug 修复记录 |
| `docs/archive/` | 历史评审、已完结计划与历史 RFC 只读快照 | 现行规范（禁止作为当前代码事实依据） |
| [SAFETY.md](../../SAFETY.md) / [SAFETY.zh-CN.md](../../SAFETY.zh-CN.md) | 面向使用者的风险边界与负责任使用说明 | 内部实现细节 |

### Tutorial 与 Reference 二分

撰写或重构文档前先确定类型，避免混写：

- **Tutorial（教程）**：按前置知识由浅入深带读者达成结果（如 [QUICKSTART.md](../../QUICKSTART.md)、[skill-tutorial.md](../guides/skill-tutorial.md)），每一步只引入当步必需概念。
- **Reference（参考）**：按查询对象组织当前行为与契约（如 [protocol.md](../architecture/protocol.md)、[docs/cookbook/](../cookbook/adding-a-tool.md)），不夹杂教学铺垫。

---

## 2. 先跑再写（Fact-Check by Execution）

文档只描述**当前检出代码真实表现**：

- 每条新增或修改的 CLI 命令、配置片段、环境变量、默认行为与报错文案，必须对照当前源码并在本地实测后写入；依赖密钥、网络或真机而无法实测时，显式注明未实测与验证责任方。
- 无法复现或凭记忆推断的字段/命令直接删除，不靠“隔壁文档也这么写”类比补全。
- 改动源码路径、导出符号、配置键或默认行为时，同步更新所属文档；若为外部可感知的破坏性变更，同时更新 [breaking-changes.md](./breaking-changes.md)。

---

## 3. 反“PR/审稿腔”与反 Slop 清单

审查或润色文档、JSDoc 与代码注释时，重点清除以下 7 类噪音（**只删噪音，必须保留完整契约**：执行者、时机、must/may/never、负向保证、所有权、失败模式与后果）：

1. **PR / 分支视角残留**：删除“本 PR 新增”“上个 commit”“后续 PR 再做”等相对时间视角；改为描述当前真实机制，待办另记 issue 或 [migration-roadmap.md](./migration-roadmap.md)。
2. **变更流水账与版本戳**：删除“以前是 X，现在不再 Y”“旧版叫 Z”“v1/今天/目前”等对照叙述。**已修复的回归改写为现在时的反事实陈述**——写“如果没有 X，会发生 Y”，不写“以前曾发生 Y”。
3. **审稿编排痕迹**：删除“Rejected in review:”“reviewer 已确认”“第 3 版草案”等过程记录，只保留最终存留的决定与关键理由。
4. **向 reviewer 自证清白的语气**：删除“这个强转是安全的，因为它只是……”“这里这样写没问题是因为……”等辩护句；直接写清使其安全的不变量，代码已显然时直接删除。
5. **推导过程与代码复述**：删除逐行翻译控制流（“先做 X，再做 Y”）、显而易见分支的证明、单测步骤复读与局部废案记录；只保留非显然契约与边界。
6. **状态标签与强调通货膨胀**：避免在正文中写会迅速过期的括号状态（`已落地`、`Phase 4`、`WIP`），避免到处加粗或滥用“极其重要 / 必须注意”；把强调留给真正改变行为的约束。
7. **模糊隐喻词**：能写具体检查、API、类型、验证步骤或模块边界时，不用笼统的“门禁 / 表面 / 接缝 / 词汇”替代；相对链接指向文件与符号，**禁止 `#L123` 行号锚点与绝对 `file://` 路径**。

---

## 4. 破坏性变更随 PR 即时记

遇到**外部使用者可观察到的破坏性变更**时，在引入变更的**同一个 PR** 中更新 [breaking-changes.md](./breaking-changes.md)，不要拖到发版前集中补写。

### 触发范围

仅记录仓库外部可感知的变更：

- CLI 命令、参数名、默认值或退出语义变更；
- `config.json`、环境变量（`.env.example`）或托管配置文件的键名、结构、取值语义变更；
- 持久化数据格式变更（`state.db`、`events.jsonl`、会话 JSONL、`jobs.json`、运行期目录布局）；
- 对外 HTTP / SSE / WebSocket / IPC 消息契约变更；
- 对外导出包、预设格式或安装方式变更。

内部模块重构且仓库内全部调用方已在同一次改动中更新的，无需写入该台账。

### 维护规则

- 写入当期未发布版本段落（对齐根 `package.json` 的 `version`）；若该破坏性变更在发版前被回退，在同一 PR 中删除对应条目。
- 每条写清：**变更了什么、谁受影响、升级时必须执行的操作、关联迁移/文档链接**。
- 历史记录若引用后来移动或删除的源码文件，把链接固定到对应 release tag，**禁止为了迁就旧文档链接而保留死代码**。

---

## 5. 自动化校验门禁

`npm run check:docs`（已纳入 `npm run verify -- --profile quick|full|ci`，实现见 `scripts/check-docs.mjs`）自动校验：

1. 维护中 Markdown 文件（排除 `node_modules/`、`dist/`、`dist-electron/`、`runtime/`、`workspace/`、`pptist/`、`docs/archive/` 与示例夹具）内的相对链接目标存在；
2. 禁止 `#L123` / `#L10-L20` 源码行号锚点与硬编码 `file://` 路径；
3. 常驻指令文件（`AGENTS.md`、`CLAUDE.md`、`apps/inno-agent/AGENTS.md`、`apps/inno-agent/web/AGENTS.md`）字节数不超过 `scripts/docs-budget.json` 棘轮上限（压缩瘦身后可运行 `node scripts/check-docs.mjs --update` 收紧上限）。
