# Docker 部署与 CI/CD 发版

## Docker 镜像

### 生产镜像（`Dockerfile`）

基于预装系统依赖的定制基础镜像（`inno-agent-base:v0.1`）进行多阶段构建：

- **Build / Prod-Deps 阶段**：apt 源强制走 HTTPS；Build 阶段安装 `node-pty` 原生编译工具并执行 `npm ci` + `npm run build`（设置 `INNO_PRECOMPRESS=1` 生成 `.br`/`.gz` 静态资源预压缩，仅复制所需的 `vendor/xlsx-*.tgz`）；独立的 `prod-deps` 阶段以 `npm ci --omit=dev` 产出干净的生产依赖。
- **Runtime 阶段**：仅复制编译产物 `dist/` 与 `prod-deps` 的生产 `node_modules`，设置 `NODE_ENV=production` 与生产路径环境变量（`/etc/inno-agent` 存放配置、`/var/lib/inno-agent` 存放数据与技能、`/srv/inno-workspace` 作为默认工作区），暴露端口 `3000`。
- **`docker-compose.yml`**：单服务默认仅将端口 `3000` 绑定到宿主机回环地址（`127.0.0.1:3000:3000`，避免无鉴权服务直接暴露到外部网络；如需远程访问，请前置带鉴权的反向代理），挂载 `runtime/config/`、`runtime/data/`、`runtime/skills/` 和 `workspace/`。
- **`.dockerignore`**：排除 `node_modules/`、`dist/`、`runtime/`、`workspace/`、`.env` / `.env.*`、`*.p12` / `*.pem` / `*.key`、`vendor/libreoffice/`、`.git`。

### 基础镜像（`Dockerfile.base`）

基于 `node:22-bookworm` 构建基础镜像，预装全部系统级依赖（`make`、`g++`、`unzip`、`zip`、`bash`、`wget`、`ca-certificates`、`bubblewrap`、`socat`）以及 Miniforge（Python >= 3.11 与科学计算包）。完整系统依赖列表见 [system-dependencies.md](./system-dependencies.md)。

---

## CI/CD 工作流（`.github/workflows/`）

- **`ci.yml`**：针对 `main` 的 `pull_request` / `push`（及手动触发）自动运行统一持续集成门禁，在 `ubuntu-latest`（Node 22）上执行 `npm run verify -- --profile ci`（依次覆盖 Biome `lint`、`knip`、`test:unit`、`test:integration`、`test:release`、`sync-version --check`、`check:translations`、`check:css-budget`、`check:file-size`、`check:skills-plugins`、`check:docs`，以及后端 `tsc`、前端 `vite` 与 `showcase:build` 构建校验）。

所有桌面发版工作流同样统一以 `npm run verify -- --profile ci` 作为前置门禁：

- **`release-mac.yml`**：在 `macos-14`（ARM64）上执行签名与公证，输出 `.dmg`、`.zip`、`.blockmap` 与 `latest-mac.yml`（供 `electron-updater` 自动更新）。详情见 [electron-and-mac-release.md](./electron-and-mac-release.md)。
- **`release-win.yml`**：在 `windows-latest`（x64）上构建 NSIS 安装包与 MSI（含 `.blockmap` 与 `latest.yml`）。
- **`release-linux.yml`**：构建 Linux AppImage（`x64` + `arm64`）与 `latest-linux*.yml`。
