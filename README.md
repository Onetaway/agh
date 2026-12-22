# @agentmemory/agh

AGH bridge for [AgentMemory](https://github.com/rohitg00/agentmemory)
(`@agentmemory/mcp` 0.9.37) to retrieve project decisions and cited evidence across AI agents.

- `index.mjs` registers 6 `agentmemory_*` tools on the AGH `tools` surface (`agentmemory_save`,
  `agentmemory_recall`, `agentmemory_smart_search`, `agentmemory_timeline`, `agentmemory_profile`,
  `agentmemory_sessions`).
- No subprocess is started on plugin activation; the first tool call lazily launches
  `npx -y @agentmemory/mcp@0.9.37` over stdio JSON-RPC with a filtered environment and shuts it
  down cleanly on plugin unload.
- Configure server URL, data directory, and debug logging in AGH plugin settings (`configSchema`)
  or through `AGENTMEMORY_URL`, `AGENTMEMORY_DATA_DIR`, and `AGENTMEMORY_DEBUG`.
- See `SETUP.md` (Chinese) for configuration and first-run steps.

License: Apache-2.0 (see `LICENSE`).
