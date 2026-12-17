# AgentMemory 接入说明

本插件把上游 npm 包 `@agentmemory/mcp`（v0.9.37，stdio MCP 服务器）桥接为 AGH 工具
（`memory_save`、`memory_recall`、`memory_smart_search`、`memory_timeline`、`memory_profile`、
`memory_sessions` 等 `memory_*` 工具）。上游包本身是一个薄壳，真正的工具实现位于
`@agentmemory/agentmemory` 的 `dist/standalone.mjs`。

## 1. 前置条件

- Node.js 20 及以上，并能通过 `npx` 从 npm 拉取 `@agentmemory/mcp@0.9.37`。
- 可选：一个正在运行的 AgentMemory 服务端（`npx @agentmemory/agentmemory`），默认监听
  `http://127.0.0.1:7373`。未启动服务端时，服务器会退化为本地受限工具集。
- 不需要 API Key。若你的网络需要 npm 镜像，请自行配置 `NPM_CONFIG_REGISTRY` 环境变量。

## 2. 在哪里配置

- `mcp.json` 中的 `mcpServers.agentmemory` 描述启动方式（`command`、`args`、`env`）。
  安装插件后可在插件目录中直接编辑该文件。
- 可调整的环境变量：

| 变量 | 默认值 | 作用 |
|---|---|---|
| `AGENTMEMORY_URL` | `http://127.0.0.1:7373` | AgentMemory 服务端地址；指向自建服务时修改此项 |
| `AGENTMEMORY_DATA_DIR` | `~/.agentmemory` | 本地数据目录（会话、记忆与索引的存放位置） |
| `AGENTMEMORY_DEBUG` | 未设置 | 设为 `1` 时在 stderr 输出 `tools/list` 等调试日志 |

## 3. 首次使用

1. 在 AGH 中安装本插件（`agh plugins add <本插件目录> --yes`）。
2. 可选：另开终端启动服务端 `npx @agentmemory/agentmemory`，并确认 `AGENTMEMORY_URL` 指向它。
3. 让代理调用 `memory_save` 记录决策，再用 `memory_recall` / `memory_smart_search` 取回带引用的结果。

若 MCP 服务器无法启动（例如离线环境中 `npx` 不可用），工具会返回可读的错误文本，提示检查
`mcp.json` 与本说明，而不会让插件激活失败。
