// AgentMemory — AGH MCP bridge
//
// The source package (@agentmemory/mcp 0.9.37) is a thin shim: its bin.mjs
// imports @agentmemory/agentmemory/dist/standalone.mjs, which speaks the MCP
// stdio protocol and owns every tool (`memory_save`, `memory_recall`,
// `memory_smart_search`, ...). The upstream server is documented in the source
// README and is configured through the standard MCP client config in
// mcp.json.
//
// This plugin forwards each registered AGH tool to that server over
// newline-delimited JSON-RPC. The tool catalogue (names, descriptions and
// input schemas) is read from the server's `tools/list`, so the bridge stays
// correct when the upstream release adds tools. A small static catalogue of
// core tools is registered up front so the plugin works before the server has
// answered, and any tool whose server is unreachable returns readable error
// text instead of throwing.

import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"

const Kind = Symbol.for("TypeBox.Kind")

const here = new URL(".", import.meta.url)
const mcpConfig = JSON.parse(readFileSync(new URL("mcp.json", here), "utf8"))
const serverConfig = mcpConfig?.mcpServers?.agentmemory ?? {}

const MCP_COMMAND = serverConfig.command ?? "npx"
const MCP_ARGS = Array.isArray(serverConfig.args) ? serverConfig.args : ["-y", "@agentmemory/mcp@0.9.37"]
const MCP_ENV = { ...(serverConfig.env ?? {}) }
const STARTUP_TIMEOUT_MS = 8_000
const CALL_TIMEOUT_MS = 60_000

// Minimal TypeBox-shaped builders. Each schema carries the TypeBox.Kind symbol
// AGH requires on tool parameters plus the plain JSON Schema keywords the host
// validates, so a schema declared here is both a valid AGH parameter schema
// and the exact shape forwarded over JSON-RPC.
const Type = {
    Object: (properties, options = {}) => ({ [Kind]: "Object", type: "object", properties, ...options }),
    Array: (items, options = {}) => ({ [Kind]: "Array", type: "array", items, ...options }),
    String: (options = {}) => ({ [Kind]: "String", type: "string", ...options }),
    Number: (options = {}) => ({ [Kind]: "Number", type: "number", ...options }),
    Boolean: (options = {}) => ({ [Kind]: "Boolean", type: "boolean", ...options }),
    Any: (options = {}) => ({ [Kind]: "Any", ...options }),
}

const PRIMITIVES = {
    string: Type.String,
    number: Type.Number,
    integer: (options) => Type.Number({ type: "integer", ...options }),
    boolean: Type.Boolean,
}

// Convert an upstream JSON Schema fragment (tools/list inputSchema) into the
// TypeBox-shaped schema AGH accepts. Unknown keywords are dropped; the
// argument names, types, required list and closed-object marker are kept so
// upstream validation accepts calls shaped by this schema.
function toTypeBox(schema) {
    if (!schema || typeof schema !== "object") return Type.Any()
    if (Array.isArray(schema.anyOf)) {
        return Type.Any({ anyOf: schema.anyOf.map(toTypeBox), ...(schema.description ? { description: schema.description } : {}) })
    }
    if (Array.isArray(schema.enum)) {
        const base = PRIMITIVES[schema.type] ?? Type.String
        return base({ ...(schema.description ? { description: schema.description } : {}), enum: schema.enum })
    }
    if (schema.type === "array") {
        return Type.Array(toTypeBox(schema.items), schema.description ? { description: schema.description } : {})
    }
    if (schema.type === "object" || schema.properties) {
        const properties = {}
        for (const [key, value] of Object.entries(schema.properties ?? {})) properties[key] = toTypeBox(value)
        const options = { additionalProperties: schema.additionalProperties === true }
        if (Array.isArray(schema.required) && schema.required.length > 0) options.required = [...schema.required]
        if (schema.description) options.description = schema.description
        return Type.Object(properties, options)
    }
    const base = PRIMITIVES[schema.type]
    return base ? base(schema.description ? { description: schema.description } : {}) : Type.Any()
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

class McpStdioClient {
    constructor() {
        this.child = null
        this.nextId = 1
        this.pending = new Map()
        this.buffer = ""
        this.initialized = false
        this.tools = null
    }

    ensureStarted() {
        if (this.child) return
        this.child = spawn(MCP_COMMAND, MCP_ARGS, {
            stdio: ["pipe", "pipe", "pipe"],
            env: { ...process.env, ...MCP_ENV },
            detached: false,
        })
        this.child.on("exit", () => {
            this.child = null
            this.initialized = false
            for (const [, entry] of this.pending) entry.reject(new Error("AgentMemory MCP server exited"))
            this.pending.clear()
        })
        this.child.on("error", (err) => {
            for (const [, entry] of this.pending) entry.reject(err)
            this.pending.clear()
            this.child = null
            this.initialized = false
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
        await this.request(
            "initialize",
            {
                protocolVersion: "2024-11-05",
                capabilities: {},
                clientInfo: { name: "agh-agentmemory", version: "0.9.37" },
            },
            STARTUP_TIMEOUT_MS,
        )
        this.notify("notifications/initialized")
        this.initialized = true
    }

    async listTools() {
        if (this.tools) return this.tools
        await this.initialize()
        const result = await this.request("tools/list", {}, STARTUP_TIMEOUT_MS)
        this.tools = Array.isArray(result?.tools) ? result.tools : []
        return this.tools
    }

    async callTool(name, args) {
        await this.initialize()
        return this.request("tools/call", { name, arguments: args ?? {} })
    }

    close() {
        if (this.child) {
            try {
                this.child.kill()
            } catch {}
            this.child = null
            this.initialized = false
        }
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

// Register one AGH tool that forwards to the upstream MCP server. `mcpName` is
// the upstream tool name; the registered AGH name is the same because the
// upstream catalogue is already `memory_*` / `workspace_*` and carries no
// host-specific prefix.
// AGH reserves `memory_*` for its core memory tools, so the upstream
// `memory_<x>` / `workspace_<x>` names are registered as
// `agentmemory_<x>` / `agentmemory_workspace_<x>`; `mcpName` keeps the exact
// upstream name used in the tools/call request.
function aghToolName(upstreamName) {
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
                        "Start it with `npx @agentmemory/agentmemory` or check AGENTMEMORY_URL in mcp.json (see SETUP.md).",
                    true,
                )
            }
        },
    })
    if (typeof dispose === "function") disposers.push(dispose)
}

// Core tools registered before the server has answered, so the plugin is
// callable as soon as it is activated. Names and required fields match the
// upstream catalogue; the live `tools/list` reply replaces these descriptions
// and schemas and adds every other upstream tool.
const STATIC_TOOLS = [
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
    apply(ctx) {
        const client = new McpStdioClient()
        const disposers = []
        const registered = new Set()

        const register = (tool) => {
            if (!tool || typeof tool.name !== "string") return
            const name = aghToolName(tool.name)
            if (registered.has(name)) return
            registered.add(name)
            registerTool(ctx, client, tool, disposers)
        }

        for (const tool of STATIC_TOOLS) register(tool)

        // Reconcile against the live catalogue. The server may be installing on
        // first use, so failures leave the static tools in place and each call
        // reports readable error text instead of failing activation.
        const reconcile = async () => {
            try {
                const listed = await client.listTools()
                for (const entry of listed ?? []) {
                    if (!entry || typeof entry.name !== "string") continue
                    if (!/^[a-z0-9_]+$/.test(entry.name)) continue
                    register({
                        name: entry.name,
                        description:
                            typeof entry.description === "string" && entry.description
                                ? entry.description
                                : `AgentMemory tool ${entry.name}`,
                        readOnly: /(^|_)(recall|search|query|list|sessions|timeline|profile|audit|diagnose|export|history|patterns|frontier|insight|lesson_recall|signal_read|team_feed|commits|commit_lookup|relations|facet_query|verify|next|reflect|governance)/.test(
                            entry.name,
                        ),
                        destructive: /(^|_)(delete|governance_delete|heal|consolidate)/.test(entry.name),
                        parameters: toTypeBox(entry.inputSchema),
                    })
                }
            } catch {
                // Server not reachable yet; static tools stay registered.
            }
        }
        reconcile()

        return () => {
            for (const dispose of disposers) if (typeof dispose === "function") dispose()
            client.close()
        }
    },
}

export const inject = ["tools"]
export default main
