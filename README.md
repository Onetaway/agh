# @agentmemory/agh

AGH bridge for [AgentMemory](https://github.com/rohitg00/agentmemory)
(`@agentmemory/mcp` 0.9.37) — retrieve project decisions and cited evidence across AI agents.

- `index.mjs` registers the AgentMemory `memory_*` tools on the AGH `tools` surface.
- Each tool forwards its arguments over stdio JSON-RPC to
  `npx -y @agentmemory/mcp@0.9.37`, which owns memory storage, indexing and retrieval.
- The full tool catalogue (names, descriptions, input schemas) is read from the server's
  `tools/list`, so tools added upstream become callable without a plugin release.
- `mcp.json` records the same server configuration for standard MCP clients.
- See `SETUP.md` (Chinese) for configuration and first-run steps.

License: Apache-2.0 (see `LICENSE`).
