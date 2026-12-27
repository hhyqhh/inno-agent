# 文献检索与论文精读

Inno Agent 可选集成 `pi-literature-review`，在对话中提供多源论文检索、开放获取 PDF 下载、引文追踪，以及带页码引用的 PDF 问答和跨论文综述。

## 启用

打开 **设置 → 集成 → 文献检索与论文精读**，开启“启用文献工具”并保存。在桌面端（`worker-pool` 模式）下将在新对话自动热重载生效；在 `in-process` 模式下保存后需重启服务。

运行要求：Node.js 22.19 或更高版本。旧版本仍可使用 Inno Agent 的其他功能，但不会注册文献工具。

## 模型配置

### 论文问答与综述模型

默认跟随当前对话模型，也可以统一选择一个已配置的 PI 模型。论文问答与跨论文比较共用该模型，不要求额外的 OpenAI 聊天接口。

### Embedding

PDF 问答和跨论文综述需要一个 **OpenAI-compatible embeddings API**：

- `Base URL`：例如 `https://api.example.com/v1`，也可以填写完整的 `/embeddings` 地址。
- `Model`：服务商提供的 embedding 模型 ID。
- `API Key`：可选，无认证服务可留空。

Inno 不会自动下载或调用 Ollama。未配置 embedding 时，论文检索、引文分析和 PDF 下载仍可使用，PDF 语义问答与综述不可用。

“测试连接”会分别发送一个最小聊天请求和一条无论文内容的 embedding 测试文本，不会保存草稿配置。

## 可选检索配置

- **Semantic Scholar API Key**：未配置时跳过 Semantic Scholar，其他来源不受影响。
- **Unpaywall 联系邮箱**：用于开放获取地址查询及学术 API polite pool。

## 使用

启用并生效后，可以直接在对话中提出：

- “检索最近两年关于检索增强生成的论文，去重并给出出处。”
- “从这些 DOI 出发，查找引用它们的论文，并筛出与这个主题相关的结果。”
- “下载这些论文中可开放获取的 PDF。”
- “基于文献库中的这几篇 PDF，比较它们的方法，并给出页码级引用。”
- “围绕这个主题比较文献库中的多篇论文，区分证据与模型推断，并给出页码引用。”

检索结果、下载的 PDF 和语义索引保存在 `<dataDir>/literature-review/`；默认工作区中的 PDF 也会纳入文献库。Inno 适配只提供对话内工具，不注册上游的 `/lit-search`、`/lit-selection`、`/lit-synthesis` 终端向导或独立浏览器服务；跨论文综述以带引用的对话答案形式返回，不生成上游 HTML 综述报告。

检索词会发送给相应学术数据源。PDF 问答和综述会把相关论文片段发送给所选聊天与 embedding 服务；使用远程服务前请确认论文内容和数据合规要求。

配置保存在 `config.json` 的 `literatureReview` 与 `plugins.literatureReview` 中。API 返回的设置视图会对所有密钥脱敏。
