# 破坏性变更台账（Breaking Changes）

本文件按版本记录**仓库外部可感知的破坏性变更**与可执行迁移步骤。触发范围、同 PR 即时记录与回退删除规则见 [documentation-standard.md](./documentation-standard.md#4-破坏性变更随-pr-即时记)。

> 历史记录若引用已移动或删除的文件，请将链接固定到对应的 release tag；不要为了保留旧链接而留存死代码。

## 记录模板

新增条目时复制到当前未发布版本分节下：

```markdown
### <简短标题（kebab-case 或直观短语）>

- **变更**：一句话说明改了什么（旧行为 → 新行为）。
- **影响面**：CLI / `config.json` / 环境变量 / 持久化数据 / HTTP-SSE-IPC 契约中的哪一类。
- **迁移操作**：升级后使用者必须执行的具体命令或配置修改；若无需手动操作，显式说明。
- **参考**：相关专题文档或 release tag 链接。
```

---

## 未发布变更（Unreleased）

### 可选请求体与错误状态码

调用 Office 引擎检查、创建会话或导出案例的客户端，如果没有选项，请省略请求体或传入 `{}`。传入 `null` 等非对象值会返回 400。模型切换找不到配置项时返回 404，工作区根目录重命名返回 400。请按[接口错误约定](../architecture/protocol.md#可选请求体与参数错误)处理这些响应，避免自动重试。

### MCP 配置与历史轨迹

通过设置保存 HTTP MCP 服务时，主机和端口必须固定。请将原来使用变量的地址改为明确的服务地址，路径和查询参数仍支持模板。服务名不能使用对象原型保留名。详见[插件架构](../architecture/agent-and-plugins.md)。

关闭跨对话记忆后，指定历史会话 ID 也不能提取其他会话的技能轨迹。需要历史证据时请先开启跨对话记忆。详见[技能生成器](../features/skill-generator.md)。

### CLI 沙箱启动失败

启用 `--sandbox` 时，CLI 在沙箱扩展缺失或导出无效时终止启动。依赖该参数的脚本应处理启动失败，恢复项目锁定的依赖后再试。详见[权限与沙箱](../features/permissions-and-sandbox.md)。

### 子代理模型配置与凭据

子代理配置 `models.json` 通过每个 Provider 的 `__inno_managed` 标记识别受管副本。旧文件中只有文件级标记的条目，需要与当前主配置的 ID、地址、密钥匹配才会被接管。请检查无法确认归属的旧凭据。若自定义条目与受管 Provider 同名，请先解决冲突，再从设置中重新开启子代理。详见[插件生命周期](../architecture/agent-and-plugins.md)。

### 工作区文件写入校验

`PUT /api/workspace/file` 现在会拒绝缺少内容、同时提供两种内容或内容类型错误的 JSON 请求，返回 400 并保留原文件。自定义客户端请只传字符串 `content` 或 `contentBase64`。需要清空文件时显式传入空字符串。详见[文件保存与冲突处理](../architecture/protocol.md#文件保存与冲突处理)。

### 模型请求日志仅保留元数据

旧环境变量 `LOG_LLM_BODY` 不再启用请求和响应正文记录。可从启动配置中删除该变量。排查请求时请使用请求标识、耗时、状态码和字节数。已有日志不会自动重写。详见[模型调用日志](../architecture/agent-and-plugins.md#boot-time-network-helpers)。

### openui-tool-submission

- **变更**：Web 会话的模型工具由 `validate_openui` 迁移为 `render_openui({code})`，校验通过的程序直接展示为卡片；`openui_guide` 不传 `scene` 时返回基础指南，完整目录需显式传 `{scene: "full"}`。
- **影响面**：模型侧工具契约。自定义提示词或直接调用这两个工具的调用方受影响；原有 Markdown 围栏与历史对话无需迁移。
- **迁移操作**：自定义调用方改为用 `render_openui({code})` 提交一次完整程序，成功后省略 Markdown 源码；配套前后端应一起升级。
- **参考**：[生成式卡片](../features/generative-ui.md)。

### word-editor-custom-vml-shapes

- **变更**：Word 编辑器随 EigenPal DOCX Editor 2.42.0 → 2.47.0 升级移除 VML 路径兼容变换后，文档内自定义的 `v:shapetype` 模板与带 `path` 属性的自定义 VML 图形不再渲染（此前显示为 SVG 轮廓）；预设形状（`rect` / `roundrect` / `oval` / `line`）与内置模板不受影响。
- **影响面**：Web 端 Word 编辑器的显示与编辑视图。DOCX 源文件与保存结果不变。
- **迁移操作**：无需手动配置。需要查看这些图形的文档请在 Word 中打开。
- **参考**：[word-editor.md](../features/word-editor.md)。

### manual-job-stream-unified-sse

- **变更**：`POST /api/jobs/:id/run/stream` 收敛到对话主干道的 `StreamEventEnvelope`（以 `stream_state: queued` 起步，携带 `turnId` 与 `clientRequestId`），移除自定义 `job_state` / `job_result` SSE 事件与 `POST /api/jobs/run/stop` 接口，取消统一改走 `POST /api/chat/:sessionId/:turnId/abort`，断线重连改走 `GET /api/chat/events/:id`；提醒类任务（`push_reminder` / `check_in_reminder`）调用 `/run/stream` 返回 `400`。同时用户主动停止定时任务时不再误记成功，改为落盘 `status: "error"`（`aborted: true`、`CheckInStore` 记 `"error"` 可重试）。
- **影响面**：HTTP / SSE 契约与 Web 前端状态订阅（`apps/inno-agent/web` 及直接消费 `/api/jobs/:id/run/stream` 的客户端）。
- **迁移操作**：使用仓库配套前端构建产物无需额外配置；外部调用方若直接消费 `POST /api/jobs/:id/run/stream`，需按标准 `StreamEventEnvelope` 解析事件，并在终止时改用 `POST /api/chat/:sessionId/:turnId/abort`（提醒类任务继续使用 `POST /api/jobs/:id/run`）。
- **参考**：[protocol.md](../architecture/protocol.md)、[memory-and-scheduler.md](../architecture/memory-and-scheduler.md)。
