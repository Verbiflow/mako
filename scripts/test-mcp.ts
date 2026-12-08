import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import type { McpJsonFormat } from "@mako/host/tools/mcp-source"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { access, chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"
import { acpMcpServers, codexMcpConfig } from "@mako/host/tools/mcp-runtime"
import { integrationCatalog } from "@mako/host/tools/integrations"
import { BROWSER_TOOL_INPUTS } from "../packages/control-runtime/src/browser-tools-main.js"
import { COMPUTER_TOOL_INPUTS } from "../packages/control-runtime/src/control-session.js"
import { CuaEmbedded } from "@mako/host/control/cua-embedded"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)
const cua = new CuaEmbedded()
import { jsonMcpMerge, mcpSync, mergeJsonMcpConfig } from "@mako/host/tools/mcp-sync"
import { AuthoringFiles } from "@mako/host/tools/authoring-files"
import { parseJsonc } from "@mako/host/tools/authoring-text"
import { mcpRegistry, mergeMcpDefinitions, parseProviderJson, type McpDiscoveredDefinition } from "@mako/host/tools/mcp-registry"
import { toolHarnesses } from "@mako/host/harnesses/tool-harnesses"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import type { McpProvider, McpRegistrySnapshot } from "@mako/host/contracts/mcp-skills-integrations"
import { migrateRetiredMakoMcpFile } from "@mako/host/tools/retired-mcp"
import { conversationServers } from "@mako/host/harnesses/live-driver"
import { isMakoExternal, projectedMcpServers, reachableMcpServers } from "@mako/host/contracts/mcp-reach"
import { McpServerNameSchema } from "@mako/host/contracts/config-kinds"

const providerHost = createHarnessHost(detachedHarnessContext(nativeStores))

function readFormat(provider: string) {
  const source = providerHost.mcpSources.get(provider)
  assert.ok(source, `MCP source registered for ${provider}`)
  return source.readFormat
}

function discovered(
  provider: McpProvider,
  name: string,
  config: JsonValue
): McpDiscoveredDefinition {
  const [definition] = parseProviderJson(
    readFormat(provider),
    JSON.stringify({ mcpServers: { [name]: config } })
  )
  assert.ok(definition)
  return {
    definition,
    origin: {
      provider,
      account: "default",
      scope: "user",
      provenance: `${provider} test config`,
    },
  }
}

function testProtocolVersion(): void {
  assert.equal(LATEST_PROTOCOL_VERSION, "2025-11-25")
  assert.deepEqual(
    mergeMcpDefinitions([
      discovered("cursor", "mako-browser-use", {
        command: "/usr/bin/env",
        args: [
          "ELECTRON_RUN_AS_NODE=1",
          "/Applications/Mako.app/Contents/MacOS/Mako",
          join("/app", "dist-electron", "browser-tools-main.js"),
        ],
      }),
      discovered("claude", "mako-local-control", {
        command: "/usr/bin/env",
        args: [
          "ELECTRON_RUN_AS_NODE=1",
          "/Applications/Mako.app/Contents/MacOS/Mako",
          join("/app", "dist-electron", "computer-tools-main.js"),
        ],
      }),
      discovered("codex", "mako-control", {
        command: "/usr/bin/env",
        args: ["ELECTRON_RUN_AS_NODE=1", "/Applications/Mako.app/Contents/MacOS/Mako", "/app/node_modules/@mako/control-runtime/dist/computer-tools-main.js"],
      }),
      discovered("codex", "mako-local-tools", {
        command: "/usr/bin/env",
        args: [
          "ELECTRON_RUN_AS_NODE=1",
          "/Applications/Mako.app/Contents/MacOS/Mako",
          join("/app", "dist-electron", "local-tools-main.js"),
        ],
      }),
    ]),
    [],
    "retired Mako control registrations are tombstoned during discovery"
  )
  assert.equal(
    mergeMcpDefinitions([
      discovered("cursor", "mako-browser-use", {
        command: "/usr/local/bin/user-owned-server",
        args: ["/work/dist-electron/browser-tools-main.js"],
      }),
    ]).length,
    1,
    "a user-owned server is not removed merely because it reuses an old name"
  )
}

async function testRetiredMcpMigration(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "mako-retired-mcp-"))
  const file = join(root, "mcp.json")
  try {
    await writeFile(
      file,
      JSON.stringify({
        mcpServers: {
          "mako-browser-use": {
            command: "/usr/bin/env",
            args: [
              "ELECTRON_RUN_AS_NODE=1",
              "/Applications/Mako.app/Contents/MacOS/Mako",
              "/app/dist-electron/browser-tools-main.js",
            ],
          },
          "mako-local-control": {
            command: "/usr/local/bin/user-owned-server",
          },
          docs: { command: "/usr/local/bin/docs" },
        },
      })
    )
    assert.equal(await migrateRetiredMakoMcpFile(file), true)
    const migrated = JSON.parse(await readFile(file, "utf8"))
    assert.deepEqual(Object.keys(migrated.mcpServers).sort(), [
      "docs",
      "mako-local-control",
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

function testProviderFixtures(): void {
  const json = JSON.stringify({
    mcpServers: { shared: { command: "/bin/server", args: ["serve"] } },
  })
  for (const provider of ["claude", "cursor", "devin"] as const) {
    const [definition] = parseProviderJson(readFormat(provider), json)
    assert.equal(definition?.name, "shared")
    assert.equal(definition?.transport, "stdio")
  }
  const [codex] = parseProviderJson(
    readFormat("codex"),
    JSON.stringify([
      {
        name: "remote",
        transport: { type: "streamable_http", url: "https://example.test/mcp" },
      },
    ])
  )
  const [grok] = parseProviderJson(
    readFormat("grok"),
    JSON.stringify([
      {
        name: "events",
        transport: { type: "sse", url: "https://example.test/events" },
      },
    ])
  )
  const [opencode] = parseProviderJson(
    readFormat("opencode"),
    JSON.stringify({
      mcp: {
        local: {
          type: "local",
          command: ["node", "server.js"],
          environment: { API_KEY: "secret" },
        },
      },
    })
  )
  assert.equal(codex?.transport, "http")
  assert.equal(grok?.transport, "sse")
  assert.equal(opencode?.transport, "stdio")
  assert.equal(opencode?.command, "node")
  assert.deepEqual(opencode?.args, ["server.js"])
  assert.deepEqual(opencode?.envNames, ["API_KEY"])
}

function testAxiomPreview(): void {
  const definition = parseProviderJson(
    readFormat("codex"),
    JSON.stringify([
      {
        name: "axiom",
        enabled: true,
        auth_status: "o_auth",
        transport: {
          type: "streamable_http",
          url: "https://mcp.axiom.co/mcp",
        },
      },
    ])
  )[0]
  assert.deepEqual(definition, {
    name: "axiom",
    transport: "http",
    url: "https://mcp.axiom.co/mcp",
    envNames: [],
    headerNames: [],
    portable: true,
    enabled: true,
  })
  const claude = z
    .object({
      mcpServers: z.record(
        z.string(),
        z.object({ type: z.string(), url: z.string() })
      ),
    })
    .parse(JSON.parse(mergeJsonMcpConfig("", definition, writtenFormat("claude"))))
  assert.deepEqual(claude.mcpServers.axiom, {
    type: "http",
    url: "https://mcp.axiom.co/mcp",
  })
  const opencode = z
    .object({
      mcp: z.object({ servers: z.record(
        z.string(),
        z.object({ type: z.string(), url: z.string() })
      ) }),
    })
    .parse(JSON.parse(mergeJsonMcpConfig("", definition, writtenFormat("opencode"))))
  assert.deepEqual(opencode.mcp.servers.axiom, {
    type: "remote",
    url: "https://mcp.axiom.co/mcp",
  })
}

/** The JSON format a harness declares it writes MCP servers in. */
function writtenFormat(harness: string): McpJsonFormat {
  const write = providerHost.mcpSources.get(harness)?.write
  assert.ok(write?.kind === "file", `${harness} writes an MCP file`)
  return write.format
}

/** A config holding `value` at `root`, a path of keys. */
function nested(root: readonly string[], value: JsonValue): JsonObject {
  return root.reduceRight<JsonObject>((inner, key, index) => ({ [key]: index === root.length - 1 ? value : inner }), {})
}

/** What a merged config holds at `root`. */
function at(config: JsonValue, root: readonly string[]): JsonObject {
  return root.reduce<JsonObject>((current, key) => z.record(z.string(), z.json()).parse(current[key]), z.record(z.string(), z.json()).parse(config))
}

function testDisabledNativeSources(): void {
  const disabled = discovered("cursor", "disabled", { command: "node", args: ["server.js"], disabled: true })
  const enabled = discovered("claude", "disabled", { command: "node", args: ["server.js"] })
  const snapshot: McpRegistrySnapshot = { cwd: tmpdir(), generatedAt: 1, providers: [], servers: mergeMcpDefinitions([disabled]) }
  assert.equal(snapshot.servers[0]?.origins[0]?.enabled, false)
  assert.deepEqual(projectedMcpServers(snapshot, "future-harness", ["stdio"]), [])
  assert.deepEqual(reachableMcpServers(snapshot, "cursor", ["stdio"]), [])
  snapshot.servers = mergeMcpDefinitions([disabled, enabled])
  assert.equal(projectedMcpServers(snapshot, "future-harness", ["stdio"]).length, 1)
  assert.equal(projectedMcpServers(snapshot, "cursor", ["stdio"]).length, 0, "a peer cannot override native disablement")
  assert.equal(reachableMcpServers(snapshot, "cursor", ["stdio"]).length, 0)
  assert.equal(reachableMcpServers(snapshot, "claude", ["stdio"]).length, 1)
  snapshot.servers = mergeMcpDefinitions([enabled, { ...enabled, definition: { ...enabled.definition, enabled: false }, origin: { ...enabled.origin, scope: "workspace" } }])
  assert.deepEqual(projectedMcpServers(snapshot, "future-harness", ["stdio"]), [], "workspace disablement supersedes user enablement")
  const [openCode] = parseProviderJson("command-array-map", JSON.stringify({ mcp: { disabled: { type: "local", command: ["node", "server.js"], enabled: false } } }))
  assert.equal(openCode?.enabled, false)
  const definition = { name: "disabled", transport: "stdio" as const, command: "new-server", args: [], envNames: [], headerNames: [], portable: true }
  for (const format of [writtenFormat("claude"), writtenFormat("cursor"), writtenFormat("opencode")]) {
    const previous = { enabled: false, disabled: true, command: "old-server", args: ["old"], timeout: 10_000, environment: { KEEP: "original" }, oauth: false }
    const source = `// kept\n${JSON.stringify({ extra: true, ...nested(format.root, { disabled: previous }) }, null, 2)}\n`
    const text = mergeJsonMcpConfig(source, definition, format)
    assert.match(text, /^\/\/ kept/, "a comment in the config stays")
    const merged = parseJsonc(text, "fixture")
    const entry = z.record(z.string(), z.json()).parse(at(merged, format.root).disabled)
    assert.equal(z.object({ extra: z.boolean() }).parse(merged).extra, true)
    assert.equal(entry.enabled, false)
    assert.equal(entry.disabled, true, "a disabled server copied over stays disabled: the switch is the target's own")
    assert.equal(entry.timeout, 10_000)
    assert.deepEqual(entry.environment, { KEEP: "original" })
    assert.equal(entry.oauth, false)
    assert.equal(entry.args, undefined, "empty new arguments remove stale transport arguments")
  }
}

/**
 * Mako's remote server for outside agents, added by hand to a harness's config, is never copied into another harness's
 * launch, by its name or, under another name, by its address; the harness whose config holds it keeps it there.
 */
function testExternalServerNotCopied(): void {
  const byName = discovered("claude", "mako-external", { type: "http", url: "https://example.test/mcp" })
  const byUrl = discovered("cursor", "my-mako", { url: "https://api.runmako.co/mcp" })
  const other = discovered("claude", "docs", { type: "http", url: "https://api.runmako.co/docs/mcp" })
  const snapshot: McpRegistrySnapshot = { cwd: tmpdir(), generatedAt: 1, providers: [], servers: mergeMcpDefinitions([byName, byUrl, other]) }
  for (const provider of ["codex", "grok", "future-harness"])
    assert.deepEqual(projectedMcpServers(snapshot, provider, ["http"]).map((server) => server.name), ["docs"], `${provider} is handed neither copy of mako-external`)
  assert.deepEqual(reachableMcpServers(snapshot, "codex", ["http"]).map((server) => server.name), ["docs"])
  assert.deepEqual(codexMcpConfig(snapshot), { mcp_servers: { docs: { url: "https://api.runmako.co/docs/mcp" } } })
  assert.deepEqual(acpMcpServers(snapshot, "grok", ["http"]).map((server) => server.name), ["docs"])
  assert.equal(isMakoExternal({ name: "x", url: "https://API.runmako.co/mcp/?a=1" }), true)
  assert.equal(isMakoExternal({ name: "x", url: "https://api.runmako.co/mcpx" }), false)
  assert.equal(McpServerNameSchema.safeParse("mako-external").success, false, "Mako's list refuses the name")
}

async function testAxiomSyncPreview(): Promise<void> {
  const servers = mergeMcpDefinitions([
    {
      ...discovered("codex", "axiom", {
        transport: { type: "streamable_http", url: "https://mcp.axiom.co/mcp" },
      }),
      origin: {
        provider: "codex",
        account: "work",
        scope: "effective",
        provenance: "codex fixture",
      },
    },
  ])
  const snapshot: McpRegistrySnapshot = {
    cwd: tmpdir(),
    generatedAt: 1,
    servers,
    providers: [
      {
        id: "claude",
        label: "Claude Code",
        account: "default",
        available: true,
        source: "fixture",
      },
    ],
  }
  const harnesses = toolHarnesses(providerHost)
  const sync = mcpSync(harnesses, mcpRegistry(harnesses), new AuthoringFiles(join(tmpdir(), "mako-mcp-sync-unused")))
  const preview = await sync.preview(snapshot, servers[0]!.id, {
    provider: "claude",
    account: "default",
    scope: "user",
  })
  assert.equal(preview.action, "add")
  const isolated = await sync.preview(snapshot, servers[0]!.id, {
    provider: "claude",
    account: "another-account",
    scope: "user",
  })
  assert.equal(isolated.action, "blocked")
  assert.match(isolated.blockReason ?? "", /selected account/)
}

function testRedaction(): void {
  const secret = "sk-test-never-cross-the-bridge"
  const records = mergeMcpDefinitions([
    discovered("claude", "private", {
      command: process.execPath,
      args: ["server.js", `--token=${secret}`, "--api-key", secret],
      env: { API_KEY: secret, MODE: "test" },
    }),
    discovered("cursor", "remote", {
      url: `https://user:pass@example.test/mcp?api_key=${secret}`,
    }),
  ])
  const serialized = JSON.stringify(records)
  assert.equal(serialized.includes(secret), false)
  assert.equal(serialized.includes("pass"), false)
  assert.equal(
    records.every((server) => !server.portable),
    true
  )
  assert.deepEqual(
    records.find((server) => server.name === "private")?.envNames,
    ["API_KEY", "MODE"]
  )
  const [authenticated] = parseProviderJson(
    readFormat("codex"),
    JSON.stringify([
      {
        name: "authenticated",
        transport: {
          type: "streamable_http",
          url: "https://secure.example.test/mcp",
          bearer_token_env_var: "MCP_TOKEN",
          env_http_headers: { "X-Workspace": "WORKSPACE_ID" },
        },
      },
    ])
  )
  assert.equal(authenticated?.portable, false)
  assert.deepEqual(authenticated?.envNames, ["MCP_TOKEN", "WORKSPACE_ID"])
  assert.deepEqual(authenticated?.headerNames, ["X-Workspace"])
}

function testDedupeAndConflicts(): void {
  const same = { command: process.execPath, args: ["same-server.js"] }
  const records = mergeMcpDefinitions([
    discovered("claude", "shared", same),
    discovered("cursor", "shared", same),
    discovered("codex", "drift", {
      command: process.execPath,
      args: ["one.js"],
    }),
    discovered("grok", "drift", {
      command: process.execPath,
      args: ["two.js"],
    }),
  ])
  const shared = records.find((server) => server.name === "shared")
  assert.equal(shared?.origins.length, 2)
  assert.equal(records.filter((server) => server.name === "shared").length, 1)
  assert.equal(
    records
      .filter((server) => server.name === "drift")
      .every((server) => server.conflict === "drift"),
    true
  )
}

async function testSerializedGuardedMerge(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "mako-mcp-serialized-"))
  const file = join(directory, "mcp.json")
  const original = `${JSON.stringify({ mcpServers: {} }, null, 2)}\n`
  const expected = createHash("sha256").update(original).digest("hex")
  const definition = (name: string) => ({
    name,
    transport: "stdio" as const,
    command: `/bin/${name}`,
    args: [],
    envNames: [],
    headerNames: [],
    portable: true,
  })
  const merge = jsonMcpMerge(new AuthoringFiles(join(directory, "backups")))
  try {
    await writeFile(file, original)
    const settled = await Promise.allSettled([
      merge(file, expected, definition("alpha"), writtenFormat("cursor")),
      merge(file, expected, definition("beta"), writtenFormat("cursor")),
    ])
    assert.deepEqual(settled.map((result) => result.status).sort(), [
      "fulfilled",
      "rejected",
    ])
    const value = z
      .object({ mcpServers: z.record(z.string(), z.json()) })
      .parse(JSON.parse(await readFile(file, "utf8")))
    assert.equal(Object.keys(value.mcpServers).length, 1)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function testGuardedAtomicMerge(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "mako-mcp-guard-"))
  const file = join(directory, "mcp.json")
  const original = `${JSON.stringify({ mcpServers: { alpha: { command: "alpha" } } }, null, 2)}\n`
  const definition = {
    name: "beta",
    transport: "stdio" as const,
    command: "/bin/beta",
    args: [],
    envNames: [],
    headerNames: [],
    portable: true,
  }
  const merge = jsonMcpMerge(new AuthoringFiles(join(directory, "backups")))
  try {
    await writeFile(file, original, { mode: 0o644 })
    const expected = createHash("sha256").update(original).digest("hex")
    await merge(file, expected, definition, writtenFormat("cursor"))
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    const current = await readFile(file, "utf8")
    const stale = createHash("sha256").update(current).digest("hex")
    await writeFile(
      file,
      mergeJsonMcpConfig(current, { ...definition, name: "gamma" }, writtenFormat("cursor"))
    )
    await assert.rejects(
      merge(file, stale, { ...definition, name: "delta" }, writtenFormat("cursor")),
      /changed after preview/
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function testAcpProjection(): void {
  const servers = mergeMcpDefinitions([
    discovered("claude", "local", {
      command: process.execPath,
      args: ["server.js"],
    }),
    discovered("cursor", "docs", {
      type: "http",
      url: "https://docs.example.test/mcp",
    }),
  ])
  const snapshot: McpRegistrySnapshot = {
    cwd: tmpdir(),
    generatedAt: 1,
    servers,
    providers: [],
  }
  assert.deepEqual(acpMcpServers(snapshot, "devin", ["stdio", "http"]), [
    {
      name: "docs",
      type: "http",
      url: "https://docs.example.test/mcp",
      headers: [],
    },
    {
      name: "local",
      command: process.execPath,
      args: ["server.js"],
      env: [],
    },
  ])
  assert.deepEqual(acpMcpServers(snapshot, "claude", ["stdio", "http"]), [
    {
      name: "docs",
      type: "http",
      url: "https://docs.example.test/mcp",
      headers: [],
    },
  ])
}

async function testMakoRuntimeProjection(): Promise<void> {
  const snapshot: McpRegistrySnapshot = {cwd:tmpdir(),generatedAt:1,providers:[],servers:[]}
  const tools = {token:"t",computerUrl:"http://127.0.0.1:43123/computer",makoUrl:"http://127.0.0.1:43123/mako"}
  assert.deepEqual(codexMcpConfig(snapshot, conversationServers(tools)), {mcp_servers:{
    "mako-computer":{url:tools.computerUrl,bearer_token_env_var:"MAKO_CONVERSATIONS_TOKEN",tool_timeout_sec:900},
    "mako":{url:tools.makoUrl,bearer_token_env_var:"MAKO_CONVERSATIONS_TOKEN",tool_timeout_sec:900},
  }}, "both of Mako's servers, opened with one grant and enough time for full checks")
  assert.deepEqual(Object.keys(codexMcpConfig(snapshot, conversationServers({token:"t",computerUrl:tools.computerUrl})).mcp_servers ?? {}), ["mako-computer"], "a host serving no Thread tools adds no mako server")
  assert.deepEqual(codexMcpConfig(snapshot), {}, "no grant, no Mako server")
}

async function testEmbeddedCuaHost(): Promise<void> {
  const previousSocket = process.env.MAKO_CUA_SOCKET
  const directory = await mkdtemp(join(tmpdir(), "mako-cua-embedded-"))
  const command = join(directory, "cua-driver")
  const state = join(directory, "long-state-" + "界".repeat(35))
  const source = `#!${process.execPath}\nconst net = require("node:net")\nif (process.env.CUA_DRIVER_EMBEDDED !== "1") process.exit(2)\nif (process.env.CUA_DRIVER_HOST_BUNDLE_ID !== "dev.mako.test") process.exit(3)\nif (!process.argv.includes("--no-overlay")) process.exit(4)\nconst index = process.argv.indexOf("--socket")\nconst socket = process.argv[index + 1]\nconst server = net.createServer(connection => connection.end())\nprocess.umask(0o077)\nserver.listen(socket)\nprocess.on("SIGTERM", () => server.close(() => process.exit(0)))\n`
  let endpoint: string | undefined
  try {
    await writeFile(command, source)
    await chmod(command, 0o755)
    const socket = await cua.ensure(state, "dev.mako.test", {
      PATH: directory,
    })
    assert.ok(socket)
    endpoint = socket
    assert.ok(Buffer.byteLength(socket) <= 103)
    assert.equal((await stat(socket)).mode & 0o077, 0)
    assert.equal(cua.socket(), socket)
    assert.equal(process.env.MAKO_CUA_SOCKET, previousSocket)
  } finally {
    cua.stop()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(cua.socket(), null)
    assert.equal(process.env.MAKO_CUA_SOCKET, previousSocket)
    if (endpoint) {
      await assert.rejects(access(endpoint))
      await assert.rejects(access(dirname(endpoint)))
    }
    await writeFile(command, `#!${process.execPath}\nprocess.stderr.write(process.argv[process.argv.indexOf("--socket")+1]);process.exit(7)\n`)
    let failedSocket: string | undefined
    await assert.rejects(cua.ensure(state, "dev.mako.test", { PATH: directory }), (error) => {
      assert.ok(error instanceof Error)
      failedSocket = error.message
      return true
    })
    assert.ok(failedSocket)
    await assert.rejects(access(dirname(failedSocket)))
    await rm(directory, { recursive: true, force: true })
  }
}

function testIntegrationCatalog(): void {
  const snapshot: McpRegistrySnapshot = {
    cwd: tmpdir(),
    generatedAt: 1,
    providers: [],
    servers: [
      ...mergeMcpDefinitions([
        discovered("codex", "slack", {
          type: "http",
          url: "https://mcp.slack.com/mcp",
        }),
      ]),
      {
        id: "local-control",
        name: "mako-control",
        transport: "stdio",
        command: process.execPath,
        args: ["computer-tools.js"],
        envNames: [],
        headerNames: [],
        origins: [
          {
            provider: "mako",
            account: "mako",
            scope: "user",
            provenance: "fixture",
          },
        ],
        portable: true,
        availability: "available",
      },
    ],
  }
  const granted = integrationCatalog(
    snapshot,
    {
      supported: true,
      persistentAcrossUpdates: true,
      accessibility: true,
      screenRecording: "granted",
    },
    false,
    [
      {
        id: "chrome",
        name: "Google Chrome",
        connection: { status: "connected", generation: "fixture" },
      },
    ],
    {
      executable: "/usr/local/bin/cua-driver",
      version: "0.28.0",
      verified: "0.28.0",
      outdated: false,
      detail: "ready",
    }
  )
  assert.deepEqual(
    granted.integrations.find((entry) => entry.id === "slack")?.connection,
    { kind: "connected", detail: "codex", providers: ["codex"] }
  )
  assert.equal(
    granted.integrations.find((entry) => entry.id === "local-browser")
      ?.connection.kind,
    "ready"
  )
  const denied = integrationCatalog(
    snapshot,
    {
      supported: true,
      persistentAcrossUpdates: false,
      accessibility: false,
      screenRecording: "denied",
    },
    false,
    [],
    {
      executable: "/usr/local/bin/cua-driver",
      version: "0.28.0",
      verified: "0.28.0",
      outdated: false,
      detail: "ready",
    }
  )
  assert.equal(
    denied.integrations.find((entry) => entry.id === "local-browser")
      ?.connection.kind,
    "setup",
    "Installed browser tools must not imply an approved Chrome connection"
  )
  assert.equal(
    denied.integrations.find((entry) => entry.id === "computer-use")?.connection
      .kind,
    "needs-permission"
  )
}

function testLocalSchemas(): void {
  assert.equal(BROWSER_TOOL_INPUTS.help.safeParse({}).success, true)
  assert.equal(
    BROWSER_TOOL_INPUTS.exec.safeParse({
      source: "return await browser.status()",
    }).success,
    true
  )
  for (const source of ["", "x".repeat(100_001)]) {
    assert.equal(BROWSER_TOOL_INPUTS.exec.safeParse({ source }).success, false)
    assert.equal(COMPUTER_TOOL_INPUTS.exec.safeParse({ source }).success, false)
  }
  assert.equal(
    BROWSER_TOOL_INPUTS.help.safeParse({ action: "click", extra: 1 }).success,
    false
  )
  assert.equal(COMPUTER_TOOL_INPUTS.help.safeParse({}).success, true)
  assert.equal(
    COMPUTER_TOOL_INPUTS.help.safeParse({ tool: "hotkey" }).success,
    true
  )
  assert.equal(COMPUTER_TOOL_INPUTS.status.safeParse({ a: 1 }).success, false)
}

testProtocolVersion()
await testRetiredMcpMigration()
testProviderFixtures()
testAxiomPreview()
testDisabledNativeSources()
testExternalServerNotCopied()
await testAxiomSyncPreview()
testRedaction()
testDedupeAndConflicts()
await testSerializedGuardedMerge()
await testGuardedAtomicMerge()
testAcpProjection()
await testMakoRuntimeProjection()
await testEmbeddedCuaHost()
testIntegrationCatalog()
testLocalSchemas()
console.log("MCP tests passed")
