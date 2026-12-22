# AgentMemory 接入说明

本插件把上游 npm 包 `@agentmemory/mcp`（v0.9.37，stdio MCP 服务器）懒加载桥接为 6 个 AGH 工具：
`agentmemory_save`、`agentmemory_recall`、`agentmemory_smart_search`、`agentmemory_timeline`、`agentmemory_profile`、`agentmemory_sessions`。

插件激活阶段不会提前拉起子进程，只有在首次调用上述工具时才会按需启动 MCP 子进程，卸载时自动终止。

## 1. 前置条件

- Node.js 20 及以上，并能通过 `npx` 从 npm 拉取 `@agentmemory/mcp@0.9.37`。
- 可选：一个正在运行的 AgentMemory 服务端（`npx @agentmemory/agentmemory`），默认监听 `http://127.0.0.1:7373`。未启动服务端时，服务器会退化为本地受限模式。
- 不需要 API Key。若网络需要 npm 镜像，请配置 `NPM_CONFIG_REGISTRY` 环境变量。

## 2. 配置方式

可在 AGH 插件设置界面直接配置，也可通过宿主环境变量覆盖（插件配置优先于环境变量）：

| 插件配置字段 | 对应环境变量 | 默认值 | 作用 |
|---|---|---|---|
| `url` | `AGENTMEMORY_URL` | `http://127.0.0.1:7373` | AgentMemory 服务端地址 |
| `dataDir` | `AGENTMEMORY_DATA_DIR` | `~/.agentmemory` | 本地记忆与索引数据目录 |
| `debug` | `AGENTMEMORY_DEBUG` | `false` | 设为 `true`（或 `AGENTMEMORY_DEBUG=1`）输出调试日志 |

## 3. 首次使用

1. 在 AGH 中安装并启用本插件。
2. 可选：另开终端启动服务端 `npx @agentmemory/agentmemory`，并确认 `url` / `AGENTMEMORY_URL` 指向该地址。
3. 让代理调用 `agentmemory_save` 记录决策，再用 `agentmemory_recall` 或 `agentmemory_smart_search` 取回带引用的结果。
