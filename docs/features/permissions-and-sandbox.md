# 权限与沙箱(Permissions & Sandbox)

Inno Agent 有两道相互独立的防线控制 agent 的工具执行。**权限层**决定"要不要问你",**沙箱层**决定"物理上能不能做"。两者可以单独开，也可以叠用。

| | 权限层(pi-permission-system) | 沙箱层(pi-sandbox) |
|---|---|---|
| 本质 | 策略网关:allow / ask / deny | OS 级强制:sandbox-exec (macOS) / bubblewrap (Linux) |
| 拦截方式 | 工具调用前裁决;ask 时弹审批卡片 | 命令在受限子进程里执行,越界由内核拒绝(EPERM) |
| 覆盖范围 | 所有工具(bash、读写、MCP、技能等) | bash 子进程的文件系统与网络;read/write/edit 工具走插件内置的路径策略 |
| 默认状态 | 开启(`plugins.permissionSystem.enabled`) | 关闭,需 `--sandbox` 启动 |
| 配置文件 | `<configDir>/extensions/pi-permission-system/config.json` | `<configDir>/sandbox.json`(全局)、`<workspace>/.pi/sandbox.json`(项目级) |

关键性质:**permission 放行 ≠ sandbox 放行**。审批卡片通过后,命令仍会被沙箱按 `allowRead/allowWrite/allowedDomains` 约束;反过来 sandbox 不管"要不要问",只管"能不能做"。

## 权限层

### 三档模式

输入框工具栏的盾牌按钮可切换权限模式。Master 先准备策略，再提交 `config.json` 的 `plugins.permissionSystem.mode` 并发布配置。空闲 Worker 立即回收，忙碌 Worker 完成本轮后退出。新轮次使用已提交的模式，无需重启应用。

策略写入失败时主配置保持不变。主配置提交失败时尝试恢复原策略。服务重启时，Master 会按主配置重新协调受管模板，保留用户自定义规则。Worker 检测到受管模板与模式不符时，会阻止高风险工具执行。

| 档位 | 值 | 行为 |
|---|---|---|
| 默认权限(默认) | `default` | 只读白名单外的 bash 命令弹审批卡片 |
| 自动审批 | `auto` | bash 不再弹卡(规则表 `"*": "allow"`) |
| 完全权限 | `yolo` | 所有表面免询问(插件 `yoloMode: true`) |

运行配置目录的读取限制覆盖 `read`、`ls`、`grep` 和 `find`。递归检索还会拒绝把配置目录的上级目录当作检索根。需要检索时，请选择不包含运行配置的资料子目录。

**deny 底线在任何档位都生效**:`sudo *`、`rm -rf /`、`rm -rf ~`、`mkfs *`、`dd *`、`shutdown`、`reboot`,以及 `~/.ssh/*`、`~/.aws/*`、`*.env`、`*.pem`、`*.key`、`**/web-search.json`、`**/pi-literature-review/config.json`、`**/models.json` 等敏感路径与运行配置目录(`configDir`)读取,始终直接拒绝且不弹卡。Git 元数据(`.git/`、`.gitmodules`、`.gitattributes`)的**写入**同样在任何档位硬拒(读取不受影响),覆盖 `write`/`edit` 以及 `create_practice_lab`/`office_create_document`/`office_edit_document` 等自定义写入工具;`skill_generator_save` 在非 `yolo` 档下也强制经服务端审批。`yoloMode` 只把 ask 改写成 allow,改不了 deny。若 `pi-permission-system` 加载失败,启动时自动挂载 fail-closed 兜底守卫拦截高危工具。

**自动审批与完全权限的差别**在于插件的防绕过机制:命令解析后"看不透"的写法(`eval …`、`bash -c "…"`、`xargs`、`find -exec`、解析失败的复杂命令)即使命中 allow 也会被降级为合成 ask(`<opaque-bash-wrapper>` 等)——自动审批档下这些仍会弹卡,完全权限档下也被放行。

### 审批卡片

`ask` 命中的命令、Computer Use 副作用工具（`act_ui` / `launch_browser` / `navigate_browser` / `evaluate_browser`），以及非 `yolo` 模式下写入 `.skills/**` 等工作区敏感路径或 `skill_generator_save` 保存技能时，会在 Web UI 对话流底部弹出权限审批卡片（按场景展示对应多色盾牌 `AssetIcon` 与命令/路径复制按钮）：

- **允许一次**（`allow_once`）：仅放行这一次（普通操作支持 `Enter` 快捷键）
- **本会话允许**（`allow_session`）：仅在当前会话中按 `sessionId`、`surface` 和 `value` 缓存，重启后重新询问
- **拒绝**（`deny`）：拒绝并带教学性说明返回给 agent（支持 `Esc` 快捷键，自动屏蔽输入框、菜单与打开的模态弹窗）

对不可逆高危操作（如 `rm -rf`、`git reset --hard`、`git push --force`、`mkfs.`、`dd if=`、`drop table`、`chmod -R 777` 或删除类工具），卡片启用强防误触模式：**隐藏「本会话允许」并禁用 `Enter` 快捷键**，第一步点击「继续执行」后展开内联二次确认并默认聚焦「返回」（按 `Esc` 退回询问态），明确点击「确认执行」后才提交 `allow_once`。审批提交后卡片卸载，决策结果由 `AgentTraceTimeline` 的 `permission_resolved` 轨迹行接管展示。

无头场景(定时任务、IM 渠道、非流式 API)没有卡片可弹,ask 一律 fail-closed 拒绝——要让它跑通,只能把对应命令加进 allow 规则或切换到自动审批档。

### 规则配置细节

托管默认策略(首次运行时写入,之后不覆盖;在 UI 切换档位会按模板重写,手改会丢):

```jsonc
{
  "yoloMode": false,
  "authorizerChain": ["inno-web"],   // web 审批卡片的应答链路,勿删
  "permission": {
    "*": "allow",                     // inno 自有工具(记忆/调度/wiki 等)不打扰
    "bash": {
      "*": "ask",                     // 默认档;自动审批档为 "allow"
      "ls": "allow", "cat *": "allow", /* …只读白名单(不含任何 git 命令) */
      "sudo *": "deny",               // 危险命令硬拒,可带 reason 字段
      "rm -rf ~": { "action": "deny", "reason": "Refusing to delete the home directory." }
    },
    "path": {
      "*": "allow",
      "~/.ssh/*": "deny", "*.env": "deny", "*.pem": "deny" /* …敏感路径 */
    },
    "path_write": {                   // Git 元数据禁止写入(所有档位)
      "**/.git": "deny", "**/.git/**": "deny",
      "**/.gitmodules": "deny", "**/.gitattributes": "deny"
    },
    "external_directory": "allow"     // 该表面的 ask 无法从 web 批准,故不产生 ask
  }
}
```

规则匹配**最具体者胜出**,deny 优先于 ask 优先于 allow。想给常用命令免卡,在 `bash` 里加一行 `"npm *": "allow"` 即可,改文件后下次会话切换自动重载(插件在 `session_start`/`resources_discover` 时重读)。

### 为什么 git 命令不在只读白名单里

`git status`、`git diff`、`git log`、`git show` 看起来只读,但 Git 会执行仓库配置里指定的程序:`core.fsmonitor` 在 `git status` 时运行,`diff.external` 在 `git diff` 时运行,此外还有 hooks、`.gitattributes` 过滤器、`.gitmodules` 等。只要 agent 能写入这些元数据,一条"只读"的 git 命令就等于免审批的任意命令执行(提示注入可借此绕过 bash 审批卡片)。因此有两道防线:

1. **所有 git 命令都要审批**:只读白名单不含任何 `git` 条目,默认档下每条 git 命令弹卡。
2. **Git 元数据禁止写入**:`write`/`edit` 工具对工作区内任意层级的 `.git/`、`.gitmodules`、`.gitattributes` 直接拦截(含大小写变体与符号链接别名),权限策略的 `path_write` 也对这些路径硬拒,覆盖 bash 命令里出现的路径。需要改 Git 配置时请自己动手。

从 0.8.1 及更早版本升级时,启动会对已有策略文件做**一次性**安全迁移:移除自动放行的 `git …` 规则并补上述 `path_write` 拒绝项,其余自定义规则原样保留(带注释无法解析的文件不会被改写,请手动检查)。迁移后如果你确实想给某条 git 命令免卡,可以自己加回 allow——风险自负,且不要在不可信内容的工作区里这么做。

## 沙箱层

用 `--sandbox` 启动(`npm run server:sandbox`)后:

- **bash 命令**被 `sandbox-exec`(macOS)/ `bubblewrap`(Linux)包裹执行,文件系统与网络按配置约束,越界报 `Operation not permitted`;同时经 `sandbox-bash-adapter.ts` 保留敏感环境变量清理(`scrub`)与 60s 默认/600s 上限超时。若启用 `--sandbox` 但 `pi-sandbox` 加载失败或导出无效，CLI 和 Agent Worker 都会停止启动该会话。
- **read/write/edit 工具**由插件在 Node 层做同样的路径策略(这些工具不走子进程,OS 沙箱管不到)
- 越界时 TUI 会弹交互提示;**server 模式是无头的,提示自动视为 abort**——即拦截即拒绝,无卡片

### 默认配置

无 `sandbox.json` 时的内置默认:

```jsonc
{
  "enabled": true,
  "network": {
    "allowedDomains": [
      "npmjs.org", "registry.npmjs.org", "registry.yarnpkg.com",
      "pypi.org", "github.com", "api.github.com", "raw.githubusercontent.com"
      /* 包管理与 GitHub;其余域名出网被代理拦截 */
    ]
  },
  "filesystem": {
    "denyRead": ["/Users", "/home"],                       // 先大面拒绝
    "allowRead": [".", "~/.config", "~/.local", "Library"], // 再开工作区等小口
    "allowWrite": [".", "/tmp"],                           // "." = 工作区目录
    "denyWrite": [".env", ".env.*", "*.pem", "*.key"]
  }
}
```

读规则:`allowRead` 可以在 `denyRead` 里打洞;写规则相反,`denyWrite` 永远优先。项目级 `<workspace>/.pi/sandbox.json` 与全局合并,项目级优先。

已知怪癖:macOS 上 `/tmp` 是 `/private/tmp` 的软链,sandbox-exec 按真实路径匹配,所以默认配置里写 `/tmp` 实际放不进 `/tmp`——需要写 `/private/tmp`。

## 推荐组合

| 场景 | 权限档 | 沙箱 | 效果 |
|---|---|---|---|
| 日常学习使用 | 默认权限 | 关 | 关键操作有卡片把关 |
| 嫌卡片烦 | 自动审批 | **开** | 不弹卡,但命令物理上出不了工作区 |
| 定时任务/IM 渠道(无人看卡) | 自动审批或完全权限 | **开** | 无头可跑,越界仍被内核拒绝 |
| 完全信任的全自动 | 完全权限 | 开 | 无任何询问,deny 底线 + 沙箱双兜底 |

一句话:**卡片交给 permission,底线交给 deny 规则和 sandbox**。
