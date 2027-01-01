# Electron 桌面端说明与 macOS 签名公证发布

## 桌面壳运行机制与目录

桌面端主进程代码位于 `electron/` 目录（主要包含 `main.js`、`server-process.js`、`loading-overlay.js`、`updater.js`、`desktop-menu.js`、`search-window.js`、`open-with.js`、`ipc-security.js` 等）：

- 首次启动会在 `~/.inno-agent/config/config.json` 写入默认配置（API Key 为空），用户在应用内设置页填写即可。
- `electron/main.js` 以 `ELECTRON_RUN_AS_NODE=1`、`INNO_DESKTOP=1`、`INNO_EAGER_BOOT=1` 以及每次启动随机生成的 `INNO_API_TOKEN` / `INNO_DESKTOP_BOOT_NONCE` 派生 Node 后端子进程（直接加载 asar 内的依赖与产物），默认优先使用 3000 端口，若已被占用则自动选择空闲端口，携带 Bearer 凭据轮询 `/health` 并校验 `bootNonce` 后关闭加载页并打开主界面；就绪后若后端异常崩溃，触发带上限的崩溃恢复熔断器（60s 内最多指数退避重启 3 次）。
- 安全基线（`electron/main.js`、`electron/ipc-security.js`）：主文档通过 `onHeadersReceived` 注入 `Content-Security-Policy`（保留更严格的路由级 CSP 如 PPTist）；配对注册 `setPermissionRequestHandler` 与 `setPermissionCheckHandler` 统一按受信帧来源放行/拒绝权限；`isTrustedWindowFrame` 在缺少 `mainFrame` 时 fail-closed。
- 桌面端默认开启 `INNO_EAGER_BOOT=1`，在托盘或后台运行时也会启动定时任务及飞书、微信渠道。普通退出和更新退出都等窗口接受关闭后，才在 `will-quit` 开始回收后端进程。编辑器阻止卸载或更新启动失败时，后端继续提供保存服务。关闭偏好由后端配置服务保存，请求失败时本次选择仍生效。
- 构建与打包钩子：`scripts/after-pack.cjs`（修复 `node-pty` `spawn-helper` 执行权限，并在代码签名前通过 `@electron/fuses` 翻转安全熔断位：因依赖 `ELECTRON_RUN_AS_NODE=1` 保留 `RunAsNode: true`，同时开启 `EnableCookieEncryption`、`EnableEmbeddedAsarIntegrityValidation`、`OnlyLoadAppFromAsar` 并关闭 `EnableNodeOptionsEnvironmentVariable`、`EnableNodeCliInspectArguments`、`GrantFileProtocolExtraPrivileges`）、`scripts/sync-version.cjs`（同步 workspaces 与 lockfile 版本）、`scripts/prepare-libreoffice.sh` / `.ps1`（打入内置 LibreOffice 到 `extraResources`）、`scripts/prepare-pptist.sh`（生成内置 PPTist 编辑资产）。

---

## macOS 签名身份

- Developer ID Application: Hao Hao (Q5N3RF9WVC)
- Team ID：`Q5N3RF9WVC`
- 本机证书路径：`<repo>/runtime/inno-agent-developer-id.p12`（原 `$HOME/Documents/` 位置受 macOS TCC 保护，终端/CI 脚本读不到，已迁至 gitignored 的 runtime/）
- 本机默认 Apple ID：`<your-apple-id>`（通过环境变量 `APPLE_ID` 传入）

`.p12` 包含私钥，不能提交 Git、作为 Release 附件，或发送到聊天中。
证书安装/文件存在不代表已验证密码或完成应用签名。当前证书到期时间为
2027-02-02 06:12:15（北京时间），到期前需更新本机证书和 CI Secret。

## 本机打包

先安装依赖（`npm ci`），确保 Xcode 命令行工具中的 `notarytool`、`stapler` 可用。
在 Apple Account 的“登录与安全”中生成 **App 专用密码**；它不是 Apple 登录密码。
然后在自己的终端运行：

```bash
npm run electron:build:mac:signed
```

脚本默认读取上述 `.p12`，依次隐藏输入导出密码和 Apple App 专用密码。
密码仅供本次进程使用，不写入文件或 shell 历史。不要用 `bash -x`、调试日志或录屏运行。
也可事先通过安全方式提供同名环境变量。首次签名时如 macOS 弹出私钥访问提示，
请确认是本次构建的签名操作后由本人授权。

此命令会解密检查 `.p12`、编译前后端、签名应用、将应用提交 Apple 公证、
staple 公证票据、生成 arm64 DMG，再只读挂载 DMG 验证内部应用：

- `codesign` 深度/严格校验及预期 Team ID；
- Hardened Runtime；
- `stapler validate`；
- Gatekeeper `spctl --assess`。

完成产物：`dist-electron/inno-agent-<版本>-arm64.dmg`。
需另外人工测试安装、首次启动、内置终端和后端功能；静态校验不能代替运行测试。
当前仅构建 Apple Silicon（arm64），未新增 Intel 版本。

## GitHub Actions

目标仓库：`hhyqhh/inno-agent`。在 Settings → Secrets and variables → Actions 中配置
以下 **Repository secrets**（不是 Variables）。本地路径不能供 GitHub runner 使用。

| Secret | 内容 |
| --- | --- |
| `CSC_LINK` | `.p12` 完整文件的 Base64 内容（同样属于私钥机密） |
| `CSC_KEY_PASSWORD` | `.p12` 导出密码 |
| `APPLE_ID` | Apple ID 邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | Apple App 专用密码 |
| `APPLE_TEAM_ID` | `Q5N3RF9WVC` |

同时在 **Repository variables** 中维护内置 LibreOffice 与 Noto CJK 字体的完整性校验值。macOS/Windows 发布工作流默认开启 `LO_REQUIRE_SHA256=1`（缺失任一校验值时 fail-closed 中止打包）：

| Variable | 内容 |
| --- | --- |
| `LO_REQUIRE_SHA256` | 是否强制校验 SHA-256（工作流默认 `1`） |
| `LO_MAC_SHA256` / `LO_WIN_SHA256` | macOS DMG / Windows MSI 的预期 SHA-256 |
| `NOTO_CJK_REF` | `googlefonts/noto-cjk` 的固定 commit SHA 或 ref（建议固定 commit SHA） |
| `NOTO_SANS_REGULAR_SHA256` / `NOTO_SANS_BOLD_SHA256` | `NotoSansSC-{Regular,Bold}.otf` 的预期 SHA-256 |
| `NOTO_SERIF_REGULAR_SHA256` / `NOTO_SERIF_BOLD_SHA256` | `NotoSerifSC-{Regular,Bold}.otf` 的预期 SHA-256 |

本人确认将签名私钥存入此仓库后，可在自己的终端使用已登录的 GitHub CLI：

```bash
# 直接通过 stdin 上传，不能把 base64 输出到聊天、日志或文件。
set -o pipefail
base64 < "$HOME/Documents/inno-agent-developer-id.p12" | gh secret set CSC_LINK --repo hhyqhh/inno-agent
# 以下命令分别交互输入值，不把密码放入命令行参数。
gh secret set CSC_KEY_PASSWORD --repo hhyqhh/inno-agent
gh secret set APPLE_ID --repo hhyqhh/inno-agent
gh secret set APPLE_APP_SPECIFIC_PASSWORD --repo hhyqhh/inno-agent
gh secret set APPLE_TEAM_ID --repo hhyqhh/inno-agent
```

macOS Release 工作流仍支持手动触发以及版本 tag 触发。
它使用单独的签名配置，强制签名；缺少凭据、公证失败或产物校验失败时不会上传 DMG。
`notarize: true` 本身不保证凭据缺失时失败，所以打包前额外校验必需环境变量。
上传/发布由 GitHub Actions 负责，electron-builder 使用 `--publish never`。
只有 tag 触发才自动创建 Release；手动构建只上传 Actions artifact。

仓库 CI 中持有发布私钥，请限制能修改/运行发布工作流的人员，并保护发布分支及 tag。
配置代码、上传 Secrets、推送代码和触发发布是不同操作，配置完成不代表已发布。

## 未签名内部测试

原有 `bash scripts/build-mac.sh` 继续作为内部未签名/临时签名打包方式，
不提供 Developer ID 和公证保证，不能代替对外发布的签名命令。
Windows/Linux 配置不受本次更改影响。
