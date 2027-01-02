# 安全说明（Safety）

[English](./SAFETY.md) | **简体中文**

## 本地单用户定位

Inno Agent 是面向单个学习者的本地个人工作台，**不是多租户生产服务**，不提供多账号鉴权、租户隔离或水平分片。运行命令、启用插件或接入 IM 渠道前，请先阅读本说明。

## 具有实际风险的能力

按你的配置不同，Inno Agent 可以：

- 执行模型生成的 shell 命令（`bash`）与交互式终端命令（Practice Lab）；
- 读取、写入与修改所配置工作区（及允许目录）内的文件；
- 加载第三方扩展/插件与 MCP 服务；
- 访问网络（模型供应商 API、网页检索、文献检索、Content Hub、IM 渠道）；
- 在启用 `computer-use` 时观察并操控本机屏幕（桌面端默认开启，独立服务端/CLI 默认关闭）。

错误的模型输出、配置失误、不可信文件/网页中的提示注入、程序缺陷或不可信插件，都可能修改或删除文件、泄露凭据，或在宿主机上产生非预期副作用。

## 权限层与 OS 沙箱的边界

Inno Agent 提供两道相互独立的防线（完整配置见 [permissions-and-sandbox.md](./docs/features/permissions-and-sandbox.md)）：

- **权限层（`pi-permission-system`）**：决定工具调用前是否弹审批卡（`default` / `auto` / `yolo` 三档）。硬 `deny` 底线在任意档位均拦截所列危险命令（如 `sudo *`、`rm -rf /`、`rm -rf ~`、`mkfs *`、`dd *`、`shutdown`、`reboot`）、敏感路径（如 `~/.ssh/*`、`~/.aws/*`、`*.env`、`*.pem`、`*.key`）以及 Git 元数据写入（`.git/`、`.gitmodules`、`.gitattributes`）。无头场景（定时任务、IM 渠道、非流式 API）下 `ask` 一律 fail-closed 拒绝。
- **OS 沙箱（`--sandbox`）**：通过 `sandbox-exec`（macOS）或 `bubblewrap`（Linux）限制 `bash` 子进程的文件系统与网络访问，并在 Node 层对 `read`/`write`/`edit` 应用路径策略。**默认关闭**。显式指定 `--sandbox` 后，如果沙箱扩展无法加载，CLI 和 Agent Worker 都会拒绝启动会话。

审批通过不能绕过沙箱边界；同时，**权限审批与 OS 沙箱均不保证绝对隔离**。即使规则正确生效，也无法保护已显式授权访问的文件、凭据或网络。请勿把 Inno Agent 当作处理不可信工作负载的唯一安全边界。

## 负责任使用建议

- 按最小权限原则运行，只挂载当前任务所需的工作区目录。
- 处理陌生仓库或外部文档时，建议开启 `--sandbox` 并保持 `default` 权限档位。
- 不要把高敏感凭据或不可替代的个人文件放在 agent 可访问的工作区内，并保持定期备份。
- 妥善保管 `config.json`（内含模型 API key 与渠道/bridge token），切勿提交到仓库或外发含密钥的日志/截图。
- 开启子代理时，`models.json` 也可能包含模型凭据。移除模型提供商后请检查历史副本，已经泄露的密钥应到提供商处撤销。详见[插件配置管理](./docs/architecture/agent-and-plugins.md)。
- 审批第三方 skill、preset、MCP 服务及有副作用的命令/界面动作前，先核对其内容。
- 使用 `computer-use` 时，逐次核对副作用审批卡，仅在确有需要时授予 macOS 辅助功能与屏幕录制权限。

## 无担保与免责声明

Inno Agent 基于 [MIT License](./LICENSE) 提供，不附带任何担保。使用风险由使用者自行承担；在适用法律允许的最大范围内，作者与贡献者不对因使用本软件导致的设备损坏、文件丢失、凭据泄露或其他损失承担责任。
