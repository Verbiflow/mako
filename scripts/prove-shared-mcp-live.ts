import "./lib/scratch-git.mjs"
// A stdio server on Mako's list that runs once for every Thread, reached by each harness's real build as Mako's own
// live driver launches it: every launch is handed the server as Mako's endpoint (`McpProxy`), lists its tools and
// calls one, and every call is answered by the same process. Each harness runs Mako's pinned build in a sealed home
// against a scripted model (no account; nothing leaves this machine). Cursor's model sits behind Cursor's service, so it
// has no sealed run here.
//
//   npx tsx scripts/prove-shared-mcp-live.ts [harness ...] [--keep <dir>]
//
// Prints, per harness, the tool name its model was offered, the process that answered and how many sessions the
// shared server had; fails unless every harness read the one process's answer.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { memorySecrets } from "@mako/host/base/secrets"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { McpList } from "@mako/host/tools/mcp-list"
import { McpProxy } from "@mako/host/tools/mcp-proxy"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"

const args = process.argv.slice(2)
const keepAt = args.indexOf("--keep")
const keep = keepAt === -1 ? undefined : args[keepAt + 1]
const named = args.filter((arg, index) => !arg.startsWith("--") && (keepAt === -1 || index !== keepAt + 1))
const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"] as const
const harnesses = named.length ? named : [...HARNESSES]
const pinned = await pinnedProof(harnesses)

const SERVER = "shared"
const FIXTURE = join(import.meta.dirname, "fixtures", "mcp-proxy", "shared-server.mjs")
const root = await mkdtemp(join(tmpdir(), "mako-shared-mcp-"))
const list = new McpList(join(root, "mcp-servers.json"), memorySecrets())
await list.change({ action: "put", server: { name: SERVER, enabled: true, secrets: [], transport: "stdio", command: process.execPath, args: [FIXTURE] } })
assert.ok(list.shares((await list.server(SERVER))!), "a server of every Thread is shared")
const proxy = new McpProxy({ list, cwd: () => undefined })
const servers = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [], undefined, undefined, undefined, proxy)
// One grant holds the server for the whole run, as a long Thread would, so every harness meets the same process.
servers.mint("anchor", "anchor")
const deadline = Date.now() + 15_000
while (!proxy.running()[0]?.pid && Date.now() < deadline) await delay(50)
const pid = proxy.running()[0]?.pid
assert.ok(pid, "the shared server started")

/** The tool names each harness gives a server's tool: `mcp__shared__pid`, `mcp_shared_pid`, `shared__pid`, `shared_pid`. */
const NAMES = [`mcp__${SERVER}__pid`, `mcp_${SERVER}_pid`, `${SERVER}__pid`, `${SERVER}_pid`, `${SERVER}.pid`]
/** The answer the shared process gives, as it reads inside a request's JSON, escaped once or twice. */
const ANSWERED = new RegExp(`pid\\\\*"\\s*:\\s*${pid}\\b`)

interface Seen {
  harness: string
  tool?: string
  bodies: string[]
  sessions: number
}

async function capture(harness: string, sandbox: Sandbox): Promise<Seen> {
  const driver = drivers.get(harness)!
  const seen: Seen = { harness, bodies: [], sessions: 0 }
  // Devin lists a server's tools only when its model asks, and calls one through its own tool.
  const steps: NonNullable<ScriptedReply["call"]>[] = harness === "devin"
    ? [{ id: "call_list", name: "mcp_list_tools", arguments: { server_name: SERVER } }, { id: "call_pid", name: "mcp_call_tool", arguments: { server_name: SERVER, tool_name: "pid", arguments: {} } }]
    : []
  let searched = false
  const next = (body: string): ScriptedReply => {
    seen.bodies.push(body)
    if (keep) void writeFile(join(keep, `${harness}-${seen.bodies.length}.json`), sandbox.scrub(body))
    if (harness === "devin") {
      const call = steps.shift()
      if (call?.name === "mcp_call_tool") seen.tool = "mcp_call_tool shared.pid"
      return call ? { call } : { text: "Done." }
    }
    if (seen.tool) return { text: "Done." }
    const tool = NAMES.find((name) => body.includes(`"${name}"`))
    // A harness whose model runs code (Codex's `exec`) reaches a deferred server's tools on its `tools` object.
    if (!tool && body.includes(`mcp__${SERVER}`) && /"type":"custom","name":"exec"/.test(body)) {
      seen.tool = `exec: tools.mcp__${SERVER}__pid`
      return { call: { id: "call_pid", name: "exec", input: `text(JSON.stringify(await tools.mcp__${SERVER}__pid({})))` } }
    }
    // A harness whose Code Mode lists a server's tools by search (OpenCode's `execute`): it finds the tool, then calls it.
    if (!tool && body.includes(`${SERVER} (`) && /"name":"execute"/.test(body)) {
      seen.tool = `execute: tools.${SERVER}.pid`
      return { call: { id: "call_pid", name: "execute", arguments: { code: `const found = (await search({ query: "pid", namespace: "${SERVER}" })).items.map((item) => item.path)\nreturn JSON.stringify({ found, answer: await tools.${SERVER}.pid({}) })` } } }
    }
    // A harness that calls every MCP tool through one of its own (Grok's `search_tool`, then `use_tool`).
    if (!tool && body.includes('"name":"use_tool"')) {
      if (!searched) {
        searched = true
        return { call: { id: "call_search", name: "search_tool", arguments: { query: `${SERVER} pid` } } }
      }
      const found = NAMES.find((name) => body.includes(name))
      if (!found) return { text: "Done." }
      seen.tool = `use_tool ${found}`
      return { call: { id: "call_pid", name: "use_tool", arguments: { tool_name: found, tool_input: {} } } }
    }
    // A harness that defers MCP tools behind a search names the tool before offering it: the model loads it first.
    if (!tool) {
      const deferred = NAMES.find((name) => body.includes(name))
      if (deferred && !searched && body.includes("ToolSearch")) {
        searched = true
        return { call: { id: "call_search", name: "ToolSearch", arguments: { query: `select:${deferred}` } } }
      }
      return { text: "Done." }
    }
    seen.tool = tool
    // agy adds a summary field of its own to every tool's arguments.
    return { call: { id: "call_pid", name: tool, arguments: body.includes('"toolSummary"') ? { toolSummary: "Process check" } : {} } }
  }
  const env = await pinned.launchEnv(harness, { ...sandbox.env, ...pinned.env })
  let close: () => Promise<void>
  if (harness === "devin") {
    const model = await scriptedWindsurf({ reply: next, allowsMcp: true })
    await pointAt(harness, sandbox, model.url, env, "shared-mcp")
    close = model.close
  } else {
    const model = await scriptedModel({ reply: next, ...harness !== "antigravity" && { answers: SCRIPTED_GETS } })
    await pointAt(harness, sandbox, model.url, env, "shared-mcp")
    if (harness === "codex") env.CODEX_HOME = join(sandbox.home, ".codex")
    close = model.close
  }
  const id = randomUUID()
  const grant = servers.mint(id, id)
  assert.deepEqual(grant.servers?.map((server) => server.name), [SERVER], "the launch is handed the shared server as Mako's endpoint")
  try {
    await driver.start(sandbox.project, admitted(harness, {
      conversationId: id, modeId: "access:full", conversationTools: grant,
      emit: (event) => {
        if (event.type !== "live-permission") return
        const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
        if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
      },
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    await driver.prompt(id, "Call the shared server's pid tool and tell me which process answered.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const by = Date.now() + 120_000
    while (Date.now() < by && !seen.bodies.some((body) => ANSWERED.test(body))) await delay(100)
    seen.sessions = proxy.running().find((each) => each.name === SERVER)?.sessions ?? 0
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await close()
    servers.revoke(id, id)
  }
  return seen
}

const drivers = sealedDrivers()
const failed: string[] = []
try {
  for (const harness of harnesses) {
    const driver = drivers.get(harness)
    if (!driver?.available(process.cwd())) {
      console.log(`SKIP ${harness}: not installed here`)
      continue
    }
    if (keep) await mkdir(keep, { recursive: true })
    const seen = await sandboxed("mako-shared-mcp", harness, (sandbox) => capture(harness, sandbox))
    const answered = seen.bodies.some((body) => ANSWERED.test(body))
    const running = proxy.running().filter((each) => each.name === SERVER)
    if (!answered) failed.push(`${harness}'s model never read the shared process's answer (${seen.tool ? `called ${seen.tool}` : "no pid tool offered"}, ${seen.bodies.length} requests)`)
    if (running.length !== 1 || running[0]?.pid !== pid) failed.push(`${harness}: the shared server ran as ${running.map((each) => each.pid).join(", ")}, not ${pid} alone`)
    console.log(`${answered ? "ok  " : "FAIL"} ${harness} ${pinned.builds[harness]?.version ?? ""}: offered ${seen.tool ?? "no pid tool"}, read the answer of process ${answered ? pid : "none"}; ${seen.sessions} sessions on it then, ${running.length} process running`)
  }
} finally {
  await proxy.stopAll()
  servers.close()
  for (const driver of drivers.values()) await driver.stop?.()
  await pinned.remove()
  await rm(root, { recursive: true, force: true })
}
for (const failure of failed) console.log(`FAIL ${failure}`)
assert.deepEqual(failed, [], "every harness listed and called the shared server's tool, answered by one process")
