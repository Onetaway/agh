// AgentMemory — AGH MCP bridge
//
// Lazily bridges @agentmemory/mcp (v0.9.37) stdio MCP server to 6 AGH
// agentmemory_* tools. No subprocess is started during plugin activation; the
// server is spawned only on the first tool call and terminated on plugin unload.

import { spawn } from "node:child_process"

const Kind = Symbol.for("TypeBox.Kind")

const MCP_PACKAGE = "@agentmemory/mcp"
const MCP_VERSION = "0.9.37"
const PLUGIN_VERSION = "0.9.38"
const DEFAULT_AGENTMEMORY_URL = "http://127.0.0.1:7373"
const STARTUP_TIMEOUT_MS = 15_000
const CALL_TIMEOUT_MS = 60_000

const ALLOWED_ENV_PREFIXES = ["AGENTMEMORY_", "NPM_", "npm_", "NODE_", "LC_", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"]
const ALLOWED_ENV_KEYS = new Set([
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "TMPDIR",
    "TMP",
    "TEMP",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "SYSTEMROOT",
    "SystemRoot",
    "COMSPEC",
    "ComSpec",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
])

const Type = {
    Object: (properties, options = {}) => ({ [Kind]: "Object", type: "object", properties, ...options }),
    Array: (items, options = {}) => ({ [Kind]: "Array", type: "array", items, ...options }),
    String: (options = {}) => ({ [Kind]: "String", type: "string", ...options }),
    Number: (options = {}) => ({ [Kind]: "Number", type: "number", ...options }),
    Boolean: (options = {}) => ({ [Kind]: "Boolean", type: "boolean", ...options }),
}

function toolMeta({ readOnly = false, destructive = false, openWorld = true } = {}) {
    return {
        isReadOnly: readOnly,
        isDestructive: destructive,
        isConcurrencySafe: false,
        isOpenWorld: openWorld,
    }
}

function textResult(text, isError = false) {
    return isError ? { content: [{ type: "text", text }], isError: true } : { content: [{ type: "text", text }] }
}

export function buildServerEnv(config = {}, baseEnv = process.env) {
    const env = {}
    for (const [key, value] of Object.entries(baseEnv ?? {})) {
        if (typeof value !== "string") continue
        if (ALLOWED_ENV_KEYS.has(key) || ALLOWED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) {
            env[key] = value
        }
    }
    env.AGENTMEMORY_URL = env.AGENTMEMORY_URL?.trim() || DEFAULT_AGENTMEMORY_URL
    if (config && typeof config === "object") {
        if (typeof config.url === "string" && config.url.trim()) env.AGENTMEMORY_URL = config.url.trim()
        if (typeof config.dataDir === "string" && config.dataDir.trim()) env.AGENTMEMORY_DATA_DIR = config.dataDir.trim()
        if (config.debug === true) env.AGENTMEMORY_DEBUG = "1"
        else if (config.debug === false) delete env.AGENTMEMORY_DEBUG
    }
    return env
}

class McpStdioClient {
    constructor(config = {}) {
        this.config = config
        this.child = null
        this.disposed = false
        this.nextId = 1
        this.pending = new Map()
        this.buffer = ""
        this.initialized = false
        this.initPromise = null
    }

    ensureStarted() {
        if (this.disposed) throw new Error("AgentMemory plugin has been unloaded")
        if (this.child) return
        this.child = spawn("npx", ["-y", `${MCP_PACKAGE}@${MCP_VERSION}`], {
            shell: false,
            stdio: ["pipe", "pipe", "pipe"],
            env: buildServerEnv(this.config, process.env),
            detached: false,
        })
        this.child.on("exit", () => {
            this.child = null
            this.initialized = false
            this.initPromise = null
            for (const [, entry] of this.pending) entry.reject(new Error("AgentMemory MCP server exited"))
            this.pending.clear()
        })
        this.child.on("error", (err) => {
            for (const [, entry] of this.pending) entry.reject(err)
            this.pending.clear()
            this.child = null
            this.initialized = false
            this.initPromise = null
        })
        this.child.stdout.on("data", (chunk) => this.onData(chunk.toString("utf8")))
        this.child.stderr.on("data", () => {})
    }

    onData(text) {
        this.buffer += text
        let idx
        while ((idx = this.buffer.indexOf("\n")) >= 0) {
            const line = this.buffer.slice(0, idx).trim()
            this.buffer = this.buffer.slice(idx + 1)
            if (!line) continue
            let message
            try {
                message = JSON.parse(line)
            } catch {
                continue
            }
            if (message.id !== undefined && this.pending.has(message.id)) {
                const entry = this.pending.get(message.id)
                this.pending.delete(message.id)
                if (message.error) entry.reject(new Error(message.error.message || "AgentMemory MCP error"))
                else entry.resolve(message.result)
            }
        }
    }

    request(method, params = {}, timeoutMs = CALL_TIMEOUT_MS) {
        this.ensureStarted()
        const id = this.nextId++
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id)
                reject(new Error(`AgentMemory MCP request timed out: ${method}`))
            }, timeoutMs)
            timer.unref?.()
            this.pending.set(id, {
                resolve: (value) => {
                    clearTimeout(timer)
                    resolve(value)
                },
                reject: (err) => {
                    clearTimeout(timer)
                    reject(err)
                },
            })
            this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
        })
    }

    notify(method, params = {}) {
        this.ensureStarted()
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`)
    }

    async initialize() {
        if (this.initialized) return
        if (!this.initPromise) {
            this.initPromise = (async () => {
                await this.request(
                    "initialize",
                    {
                        protocolVersion: "2024-11-05",
                        capabilities: {},
                        clientInfo: { name: "agh-agentmemory", version: PLUGIN_VERSION },
                    },
                    STARTUP_TIMEOUT_MS,
                )
                this.notify("notifications/initialized")
                this.initialized = true
            })().catch((err) => {
                this.initPromise = null
                throw err
            })
        }
        await this.initPromise
    }

    async callTool(name, args) {
        await this.initialize()
        return this.request("tools/call", { name, arguments: args ?? {} })
    }

    close() {
        this.disposed = true
        for (const [, entry] of this.pending) entry.reject(new Error("AgentMemory plugin unloaded"))
        this.pending.clear()
        if (this.child) {
            try {
                this.child.kill()
            } catch {}
            this.child = null
        }
        this.initialized = false
        this.initPromise = null
    }
}

function mcpResultToText(result) {
    const parts = Array.isArray(result?.content) ? result.content : []
    const texts = parts
        .filter((p) => p && p.type === "text" && typeof p.text === "string")
        .map((p) => p.text)
    const text = texts.join("\n").trim()
    return text || JSON.stringify(result ?? {})
}

export function aghToolName(upstreamName) {
    return `agentmemory_${String(upstreamName).replace(/^memory_/, "")}`
}

function registerTool(ctx, client, tool, disposers) {
    const dispose = ctx.tools.register({
        name: aghToolName(tool.name),
        description: tool.description,
        parameters: tool.parameters,
        meta: toolMeta({ readOnly: tool.readOnly, destructive: tool.destructive, openWorld: true }),
        async execute(args) {
            try {
                const result = await client.callTool(tool.name, args ?? {})
                const text = mcpResultToText(result)
                if (!text) return textResult(`AgentMemory returned no content for ${tool.name}`, true)
                return textResult(text, result?.isError === true)
            } catch (err) {
                return textResult(
                    `AgentMemory MCP server unavailable: ${err?.message ?? String(err)}. ` +
                        "Start it with `npx @agentmemory/agentmemory` or check AGENTMEMORY_URL in plugin settings (see SETUP.md).",
                    true,
                )
            }
        },
    })
    if (typeof dispose === "function") disposers.push(dispose)
}

const TOOLS = [
    {
        name: "memory_save",
        description: "Explicitly save an important insight, decision, or pattern to long-term memory.",
        readOnly: false,
        parameters: Type.Object(
            {
                content: Type.String({ description: "The insight or decision to remember" }),
                type: Type.String({ description: "Memory category; omit to save a fact" }),
                concepts: Type.String({ description: "Comma-separated key concepts" }),
                files: Type.String({ description: "Comma-separated relevant file paths" }),
                ttlDays: Type.Number({ description: "Days until expiry; omit for a permanent memory" }),
                project: Type.String({ description: "Stable canonical project identifier" }),
                agentId: Type.String({ description: "Agent identity to scope this memory to" }),
            },
            { required: ["content"], additionalProperties: false },
        ),
    },
    {
        name: "memory_recall",
        description: "Recall durable memories relevant to a query.",
        readOnly: true,
        parameters: Type.Object(
            {
                query: Type.String({ description: "What to recall" }),
                limit: Type.Number({ description: "Max results to return (default 10)" }),
                project: Type.String({ description: "Filter by project path" }),
                agentId: Type.String({ description: "Filter by owning agent; '*' reads across agents" }),
            },
            { required: ["query"], additionalProperties: false },
        ),
    },
    {
        name: "memory_smart_search",
        description: "Search indexed memories and observations with ranked, cited hybrid retrieval.",
        readOnly: true,
        parameters: Type.Object(
            {
                query: Type.String({ description: "Search query" }),
                limit: Type.Number({ description: "Max results to return (default 10)" }),
                format: Type.String({ description: "full (default), compact, narrative, or evidence" }),
                token_budget: Type.Number({ description: "Optional content budget in tokens or bytes (default 200)" }),
                targetLayer: Type.String({ enum: ["all", "memory", "observation"], description: "Which layers to search" }),
                project: Type.String({ description: "Filter by project path" }),
                cwd: Type.String({ description: "Filter by session working directory" }),
                agentId: Type.String({ description: "Filter by owning agent; '*' reads across agents" }),
            },
            { required: ["query"], additionalProperties: false },
        ),
    },
    {
        name: "memory_timeline",
        description: "Show the chronological timeline of stored memories and observations.",
        readOnly: true,
        parameters: Type.Object(
            {
                project: Type.String({ description: "Filter by project path" }),
                limit: Type.Number({ description: "Max entries to return" }),
            },
            { additionalProperties: false },
        ),
    },
    {
        name: "memory_profile",
        description: "Return the memory profile of an agent or project.",
        readOnly: true,
        parameters: Type.Object(
            {
                project: Type.String({ description: "Filter by project path" }),
                agentId: Type.String({ description: "Agent identity to profile" }),
            },
            { additionalProperties: false },
        ),
    },
    {
        name: "memory_sessions",
        description: "List recorded agent sessions.",
        readOnly: true,
        parameters: Type.Object(
            {
                project: Type.String({ description: "Filter by project path" }),
                limit: Type.Number({ description: "Max sessions to return" }),
            },
            { additionalProperties: false },
        ),
    },
]

export const main = {
    name: "@agentmemory/agh",
    apply(ctx, config) {
        const client = new McpStdioClient(config ?? {})
        const disposers = []
        for (const tool of TOOLS) registerTool(ctx, client, tool, disposers)
        return () => {
            for (const dispose of disposers) if (typeof dispose === "function") dispose()
            client.close()
        }
    },
}

export const inject = ["tools"]
export default main
