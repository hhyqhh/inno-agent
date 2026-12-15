# InnoAgent Base — Backend (`innoagent-base`)

基于 PI SDK 的智能教育 Agent 开发底座后端（Node.js HTTP/WS 服务 + CLI TUI）。项目整体说明与二次开发指南见仓库根目录 [README.md](../../README.md)。

## 快速启动

```bash
# 在仓库根目录安装并构建
npm install
npm run build

# 启动后端服务（默认 :3000）
npm run dev:server -- --home ./runtime --workspace ./workspace --port 3000

# 或启动 CLI TUI
npm run start -- --home ./runtime --workspace ./workspace
```

## 目录约定

- `src/agent/`：PI SDK 会话编排、多模型路由、权限与问卷桥接、Worker 池
- `src/bootstrap/default-capabilities.ts`：默认能力装配入口（L3 记忆、Skill 生成器及领域扩展点）
- `src/server/`：HTTP/WS 组合根与 `routes/` 路由域
- `src/office/`：LibreOffice UNO 引擎与文档预览/编辑工具
- `src/terminal/`：WebSocket PTY 终端与运行记录
- `src/workspace/`：多工作区注册表与文件管理
- `src/memory/l3/`：SQLite 跨会话记忆索引与召回
- `src/storage/`：唯一 JSON/JSONL/SQLite 持久化层
