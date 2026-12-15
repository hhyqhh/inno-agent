# Electron 桌面端说明与 macOS 签名公证发布

## 桌面壳运行机制与目录

桌面端主进程代码位于 `electron/` 目录（主要包含 `main.js`、`server-process.js`、`loading-overlay.js`、`updater.js`、`desktop-menu.js`、`search-window.js`、`open-with.js`、`ipc-security.js` 等）：

- 首次启动会在 `~/.innoagent-base/config/config.json` 写入默认配置（API Key 为空），用户在应用内设置页填写即可。
- `electron/main.js` 以 `ELECTRON_RUN_AS_NODE=1`、`INNOAGENT_BASE_DESKTOP=1`、`INNOAGENT_BASE_EAGER_BOOT=1` 派生 Node 后端子进程（直接加载 asar 内的依赖与产物），默认优先使用 3000 端口，若已被占用则自动选择空闲端口，轮询 `/health` 就绪后关闭加载页并打开主界面。
- 因默认开启 `INNOAGENT_BASE_EAGER_BOOT=1`，桌面端启动后立即完成应用初始化并预热工作区与技能库；退出时最多等待 4.5s 让后端完成优雅关闭。
- 构建与打包钩子：`scripts/after-pack.cjs`（修复 `node-pty` `spawn-helper` 执行权限）、`scripts/sync-version.cjs`（同步 workspaces 与 lockfile 版本）、`scripts/prepare-libreoffice.sh` / `.ps1`（打入内置 LibreOffice 到 `extraResources`）、`scripts/prepare-pptist.sh`（生成内置 PPTist 编辑资产）。

---

## macOS 签名与公证配置

如需对外分发带签名的 macOS `.dmg`，需自行准备 Apple Developer ID Application 证书（`.p12`）与 App 专用密码：

- 本机证书建议存放于 gitignored 的 `<repo>/runtime/` 目录，并通过环境变量或交互输入提供。
- 必需环境变量：`CSC_LINK`（`.p12` 路径或 Base64）、`CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`。
- `.p12` 包含私钥，禁止提交 Git、作为 Release 附件或发送到聊天中。

## 本机打包

先安装依赖（`npm ci`），确保 Xcode 命令行工具中的 `notarytool`、`stapler` 可用。在 Apple Account 的“登录与安全”中生成 **App 专用密码**，然后运行：

```bash
npm run electron:build:mac:signed
```

此命令会检查凭据、编译前后端、签名应用、提交 Apple 公证、staple 公证票据、生成 arm64 DMG，并校验 `codesign`、Hardened Runtime、`stapler validate` 与 Gatekeeper `spctl --assess`。

完成产物：`dist-electron/innoagent-base-<版本>-arm64.dmg`。

## GitHub Actions Secrets

在目标仓库的 Settings → Secrets and variables → Actions 中配置以下 **Repository secrets**（不要用 Variables）：

| Secret | 内容 |
| --- | --- |
| `CSC_LINK` | `.p12` 完整文件的 Base64 内容 |
| `CSC_KEY_PASSWORD` | `.p12` 导出密码 |
| `APPLE_ID` | Apple ID 邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | Apple App 专用密码 |
| `APPLE_TEAM_ID` | Apple Developer Team ID |

macOS Release 工作流使用单独的签名配置，强制校验必需环境变量；缺少凭据、公证失败或产物校验失败时不会上传 DMG。

## 未签名内部测试

`bash scripts/build-mac.sh` 可作为内部未签名/临时签名打包方式，不提供 Developer ID 和公证保证。Windows/Linux 打包脚本见 `scripts/build-linux.sh` 与 `package.json`。
