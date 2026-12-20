import "./lib/scratch-git.mjs"
// What a stdio server on Mako's list costs with one copy per harness session (before) and one shared copy served
// through Mako's endpoint (after), the way the harness-memory report measured it: N sessions of one harness's pinned
// build, each in a sealed home against a scripted model, opened side by side, one turn each, then the whole process
// tree's footprint (macOS `footprint`: dirty private plus compressed memory) once they're idle. Then the server's own
// tool-call latency, directly over stdio and through Mako's endpoint, and N clients calling at once.
//
//   npx tsx scripts/bench-shared-mcp.ts [--harness claude] [--sessions 4,8] [--json <file>]
//
// Nothing leaves this machine and no account is used.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify, parseArgs } from "node:util"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { memorySecrets } from "@mako/host/base/secrets"
import type { McpServerRecord } from "@mako/host/contracts/mcp-skills-integrations"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { McpList } from "@mako/host/tools/mcp-list"
import { McpProxy } from "@mako/host/tools/mcp-proxy"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"

const { values } = parseArgs({ options: { harness: { type: "string", default: "claude" }, sessions: { type: "string", default: "4,8" }, json: { type: "string" } } })
const harness = values.harness
const counts = values.sessions.split(",").map(Number)
const run = promisify(execFile)
const FIXTURE = join(import.meta.dirname, "fixtures", "mcp-proxy", "shared-server.mjs")
const SERVER = "standin"
const MB = (bytes: number) => Math.round(bytes / 1048576)
const pinned = await pinnedProof([harness])
const driver = sealedDrivers().get(harness)
assert.ok(driver?.available(process.cwd()), `${harness} isn't installed here`)

interface Process { pid: number; ppid: number; command: string; footprint: number }

/** Every process under this one, with its footprint. */
async function tree(): Promise<Process[]> {
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,args="], { maxBuffer: 1 << 24 })
  const rows = stdout.split("\n").filter(Boolean).map((line) => {
    const [pid, ppid, ...command] = line.trim().split(/\s+/)
    return { pid: Number(pid), ppid: Number(ppid), command: command.join(" "), footprint: 0 }
  })
  const found: Process[] = []
  const walk = (parent: number) => {
    for (const row of rows) if (row.ppid === parent && !/^(ps|footprint)$/.test(row.command.split(" ")[0]!.split("/").pop()!)) {
      found.push(row)
      walk(row.pid)
    }
  }
  walk(process.pid)
  if (found.length) {
    const { stdout: out } = await run("footprint", ["-f", "bytes", "--noCategories", ...found.flatMap((each) => ["-p", String(each.pid)])], { maxBuffer: 1 << 24 }).catch(() => ({ stdout: "" }))
    for (const match of out.matchAll(/\[(\d+)\]:.*?Footprint:\s*(\d+)\s*B/g)) {
      const each = found.find((candidate) => candidate.pid === Number(match[1]))
      if (each) each.footprint = Number(match[2])
    }
  }
  return found
}

/** `count` sealed sandboxes, each made and removed by `sandboxed`. */
async function sandboxes<T>(count: number, work: (all: Sandbox[]) => Promise<T>, made: Sandbox[] = []): Promise<T> {
  if (made.length === count) return work(made)
  return sandboxed("mako-bench-shared-mcp", harness, (sandbox) => sandboxes(count, work, [...made, sandbox]))
}

interface Phase { sessions: number; shared: boolean; openMs: number; footprintMB: number; serverCopies: number; serverMB: number; processes: number }

async function phase(count: number, shared: boolean): Promise<Phase> {
  const root = await mkdtemp(join(tmpdir(), "mako-bench-list-"))
  const list = new McpList(join(root, "mcp-servers.json"), memorySecrets())
  await list.change({ action: "put", server: { name: SERVER, enabled: true, secrets: [], transport: "stdio", command: process.execPath, args: [FIXTURE] } })
  if (!shared) await list.change({ action: "share", name: SERVER, shared: false })
  const proxy = new McpProxy({ list, cwd: () => undefined })
  const endpoint = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [], undefined, undefined, undefined, proxy)
  // Before: the server as every launch was handed it, for the harness to start (`projectedMcpServers`).
  const projected: McpServerRecord[] = shared ? [] : (await list.definitions()).map(({ definition, origin }) => ({ ...definition, id: definition.name, origins: [origin] }))
  try {
    return await sandboxes(count, async (all) => {
      const ids = all.map(() => randomUUID())
      const models = await Promise.all(all.map(() => scriptedModel({ reply: () => ({ text: "Done." }), answers: SCRIPTED_GETS })))
      const opened: number[] = []
      await Promise.all(all.map(async (sandbox, index) => {
        const env = await pinned.launchEnv(harness, { ...sandbox.env, ...pinned.env })
        await pointAt(harness, sandbox, models[index]!.url, env, "bench-shared-mcp")
        if (harness === "codex") env.CODEX_HOME = join(sandbox.home, ".codex")
        const began = performance.now()
        await driver!.start(sandbox.project, admitted(harness, {
          conversationId: ids[index]!, modeId: "access:full", emit: () => {},
          conversationTools: endpoint.mint(ids[index]!, ids[index]!),
          mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: projected, providers: [] }),
        }, { env }))
        opened.push(performance.now() - began)
      }))
      await Promise.all(ids.map((id) => driver!.prompt(id, "Say done.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })))
      await delay(8000)
      const processes = await tree()
      // A harness that was handed the server names it in its own arguments too, so match the server's own command line.
      const copies = processes.filter((each) => each.command.startsWith(`${process.execPath} ${FIXTURE}`))
      await Promise.all(ids.map((id) => Promise.resolve(driver!.close(id)).catch(() => undefined)))
      await Promise.all(models.map((model) => model.close()))
      opened.sort((left, right) => left - right)
      return {
        sessions: count, shared, openMs: Math.round(opened[Math.floor(opened.length / 2)]!),
        footprintMB: MB(processes.reduce((sum, each) => sum + each.footprint, 0)), processes: processes.length,
        serverCopies: copies.length, serverMB: MB(copies.reduce((sum, each) => sum + each.footprint, 0)),
      }
    })
  } finally {
    await proxy.stopAll()
    endpoint.close()
    await rm(root, { recursive: true, force: true })
  }
}

const quantile = (samples: number[], at: number) => [...samples].sort((left, right) => left - right)[Math.floor(samples.length * at)]!
async function timed(client: Client, calls: number): Promise<{ p50: number; p95: number }> {
  const samples: number[] = []
  for (let call = 0; call < calls; call++) {
    const began = performance.now()
    await client.callTool({ name: "pid", arguments: {} })
    samples.push(performance.now() - began)
  }
  return { p50: Number(quantile(samples, 0.5).toFixed(2)), p95: Number(quantile(samples, 0.95).toFixed(2)) }
}

/** The server's own latency: directly over stdio, through Mako's endpoint, and `count` sessions calling at once. */
async function latency(count: number) {
  const direct = new Client({ name: "bench", version: "1.0.0" })
  let began = performance.now()
  await direct.connect(new StdioClientTransport({ command: process.execPath, args: [FIXTURE], stderr: "ignore" }))
  const directConnect = Math.round(performance.now() - began)
  const directCalls = await timed(direct, 300)
  await direct.close()
  const root = await mkdtemp(join(tmpdir(), "mako-bench-list-"))
  const list = new McpList(join(root, "mcp-servers.json"), memorySecrets())
  await list.change({ action: "put", server: { name: SERVER, enabled: true, secrets: [], transport: "stdio", command: process.execPath, args: [FIXTURE] } })
  const proxy = new McpProxy({ list, cwd: () => undefined })
  const endpoint = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [], undefined, undefined, undefined, proxy)
  try {
    const clients: Client[] = []
    let joined = 0
    for (let index = 0; index < count; index++) {
      const grant = endpoint.mint(`bench-${index}`, `bench-${index}`)
      const client = new Client({ name: `bench-${index}`, version: "1.0.0" })
      began = performance.now()
      await client.connect(new StreamableHTTPClientTransport(new URL(grant.servers![0]!.url), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
      if (index === 1) joined = Math.round(performance.now() - began)
      clients.push(client)
    }
    const through = await timed(clients[0]!, 300)
    began = performance.now()
    await Promise.all(clients.map(async (client) => {
      for (let call = 0; call < 50; call++) await client.callTool({ name: "pid", arguments: {} })
    }))
    const concurrent = Math.round(performance.now() - began)
    await Promise.all(clients.map((client) => client.close()))
    return { directConnectMs: directConnect, joinMs: joined, direct: directCalls, throughMako: through, concurrentMs: concurrent, concurrentCalls: count * 50, processes: proxy.running().length }
  } finally {
    await proxy.stopAll()
    endpoint.close()
    await rm(root, { recursive: true, force: true })
  }
}

interface Report {
  harness: string
  version?: string
  phases: Phase[]
  latency: Record<number, Awaited<ReturnType<typeof latency>>>
}
const report: Report = { harness, version: pinned.builds[harness]?.version, phases: [], latency: {} }
try {
  for (const count of counts) {
    for (const shared of [false, true]) {
      const result = await phase(count, shared)
      report.phases.push(result)
      console.log(`${harness} ${count} sessions, ${shared ? "after (one shared copy)" : "before (a copy per session)"}: open median ${result.openMs} ms; tree ${result.footprintMB} MB in ${result.processes} processes; server ${result.serverCopies} copies, ${result.serverMB} MB`)
    }
    report.latency[count] = await latency(count)
    const each = report.latency[count]!
    console.log(`calls: direct stdio p50 ${each.direct.p50} ms p95 ${each.direct.p95} ms (connect ${each.directConnectMs} ms, spawning); through Mako p50 ${each.throughMako.p50} ms p95 ${each.throughMako.p95} ms (join ${each.joinMs} ms); ${count} sessions x 50 calls at once ${each.concurrentMs} ms on ${each.processes} process`)
  }
} finally {
  await pinned.remove()
}
if (values.json) await writeFile(values.json, `${JSON.stringify(report, null, 2)}\n`)
process.exit(0)
