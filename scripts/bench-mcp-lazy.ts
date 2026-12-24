import "./lib/scratch-git.mjs"
// What the person's own stdio MCP servers cost per open Thread, with Claude Code starting its own copies (before) and
// with Mako's endpoint starting each on its first call (after), on Claude Code's pinned build in a sealed home against
// a scripted model: nothing leaves this machine and nothing of the person's is read.
//
//   npm run bench:mcp-lazy -- [--threads 6]
//
// The stand-in for the person's setup is one stdio server in Claude Code's own `~/.claude.json` with a value in its
// environment, as an ynab or nia server is: a Node MCP server (`fixtures/mcp-proxy/lazy-server.mjs`) on the MCP SDK.
// Each mode opens `--threads` sessions that each take one turn without calling it, then measures the server processes
// running (count, RSS). After, one session calls it twice through the model: the first call's time includes its start.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { memorySecrets } from "@mako/host/base/secrets"
import { GrantedSecrets } from "@mako/host/base/secret-grants"
import { openedSecrets } from "@mako/host/base/host-secrets"
import type { McpRegistrySnapshot } from "@mako/host/contracts/mcp-skills-integrations"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { McpList } from "@mako/host/tools/mcp-list"
import { McpProxy } from "@mako/host/tools/mcp-proxy"
import { StdioListings } from "@mako/host/tools/stdio-listings"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"
import { pointAt } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

const args = process.argv.slice(2)
const THREADS = Number(args[args.indexOf("--threads") + 1] ?? 0) || 6
const FIXTURE = join(import.meta.dirname, "fixtures", "mcp-proxy", "lazy-server.mjs")
const SERVER = "ledger"
const CALL = `mcp__${SERVER}__echo`

const pinned = await pinnedProof(["claude"])
const drivers = sealedDrivers()
const found = drivers.get("claude")
if (!found?.available(process.cwd())) throw new Error("Claude Code isn't installed here")
const driver = found

/** The fixture's processes now: how many, and their resident memory together, in KB. */
interface ServerProcesses { count: number; rssKb: number }
function servers(starts: string): ServerProcesses {
  const ps = spawnSync("ps", ["-axww", "-o", "rss=,args="], { encoding: "utf8" })
  const rows = ps.stdout.split("\n").filter((line) => line.includes(FIXTURE) && line.includes(starts))
  return { count: rows.length, rssKb: rows.reduce((sum, line) => sum + Number(line.trim().split(/\s+/, 1)[0]), 0) }
}

interface Measured { mode: string; threads: number; running: number; rssMb: number; perThreadMb: number; starts: number; firstCallMs?: number; warmCallMs?: number; listedTools: boolean }

async function bench(mode: "before" | "after"): Promise<Measured> {
  return sandboxed("mako-mcp-lazy", "claude", async (sandbox) => {
    const starts = join(sandbox.root, "ledger.starts")
    /** By session: the model's script, and when each request came. */
    const steps = new Map<string, ScriptedReply[]>()
    const heard: Array<{ at: number; body: string }> = []
    const model = await scriptedModel({ reply: (body) => {
      heard.push({ at: performance.now(), body })
      const marker = /BENCH-([0-9a-f-]{36})/.exec(body)?.[1]
      const next = marker ? steps.get(marker)?.shift() : undefined
      return next ?? { text: "Done." }
    } })
    const env = await pinned.launchEnv("claude", { ...sandbox.env, ...pinned.env })
    await pointAt("claude", sandbox, model.url, env, "mcp-lazy")
    const file = join(sandbox.home, ".claude.json")
    await writeFile(file, JSON.stringify({ mcpServers: { [SERVER]: { type: "stdio", command: process.execPath, args: [FIXTURE, starts], env: { FIXTURE_VALUE: "bench-value", NODE_PATH: join(process.cwd(), "node_modules") } } } }))
    // As Mako's registry reads that file: Claude Code's own server, in the person's file.
    const snapshot: McpRegistrySnapshot = { cwd: sandbox.project, generatedAt: Date.now(), providers: [], servers: [{
      id: SERVER, name: SERVER, transport: "stdio", command: process.execPath, args: [FIXTURE, starts], envNames: ["FIXTURE_VALUE", "NODE_PATH"], headerNames: [], portable: false,
      availability: "available", origins: [{ provider: "claude", account: "default", scope: "user", provenance: file }],
    }] }
    const listings = new StdioListings(join(sandbox.root, "mcp-stdio-listings.json"))
    const conversations = new Map<string, string>()
    const proxy = new McpProxy({ list: new McpList(join(sandbox.root, "mcp-servers.json"), openedSecrets(() => new GrantedSecrets(memorySecrets()))), cwd: (id) => conversations.get(id), listings })
    const endpoint = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [], undefined, undefined, undefined, proxy)
    const open: string[] = []
    const start = async (prompt: (id: string) => string, script: ScriptedReply[] = []) => {
      const id = randomUUID()
      const project = join(sandbox.root, `project-${open.length}`)
      await mkdir(join(project, ".git"), { recursive: true })
      conversations.set(id, project)
      const grant = endpoint.mint(id, id)
      if (mode === "before") delete grant.stdio
      steps.set(id, script)
      open.push(id)
      const before = heard.length
      await driver.start(project, admitted("claude", { conversationId: id, modeId: "access:full", conversationTools: grant, primer: false, emit: (event) => {
        // Full access allows each call, as the host does for its Threads.
        if (event.type !== "live-permission") return
        const allow = event.request.options?.find((option) => option.kind === "allow_once")
        if (allow) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: allow.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
      }, mcpSnapshot: async () => snapshot }, { env }))
      await driver.prompt(id, prompt(id), [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
      for (const deadline = Date.now() + 120_000; Date.now() < deadline && heard.length <= before; ) await delay(50)
      return id
    }
    try {
      // After: what a host has kept from an earlier launch, as every launch after the person's first one finds.
      if (mode === "after") {
        const primed = await start((id) => `BENCH-${id} hello`)
        await driver.close(primed)
        endpoint.revoke(primed, primed)
        open.splice(open.indexOf(primed), 1)
        await listings.flush()
      }
      for (let index = 0; index < THREADS; index++) await start((id) => `BENCH-${id} What's in this folder?`)
      await delay(3_000)
      const idle = servers(starts)
      const startsBefore = (await readFile(starts, "utf8").catch(() => "")).split("\n").filter(Boolean).length
      const listed = heard.slice(-THREADS).every(({ body }) => body.includes(CALL))
      let firstCallMs: number | undefined
      let warmCallMs: number | undefined
      if (mode === "after") {
        // One agent calls the server twice: the model's turn after each call is when the call's answer reached it.
        const marks: number[] = []
        const at = heard.length
        await start((id) => `BENCH-${id} call it`, [
          { call: { id: "search", name: "ToolSearch", arguments: { query: `select:${CALL}`, max_results: 1 } } },
          { call: { id: "first", name: CALL, arguments: { text: "first" } } },
          { call: { id: "warm", name: CALL, arguments: { text: "warm" } } },
          { text: "Done." },
        ])
        for (const deadline = Date.now() + 120_000; Date.now() < deadline && heard.length < at + 4; ) await delay(20)
        for (const { at: when } of heard.slice(at, at + 4)) marks.push(when)
        assert.ok(heard.slice(at).some(({ body }) => body.includes("ECHO first")), "the first call's answer reached the model")
        firstCallMs = Math.round(marks[2]! - marks[1]!)
        warmCallMs = Math.round(marks[3]! - marks[2]!)
      }
      return { mode, threads: THREADS, running: idle.count, rssMb: Math.round(idle.rssKb / 1024), perThreadMb: Math.round(idle.rssKb / 1024 / THREADS * 10) / 10, starts: startsBefore, ...firstCallMs !== undefined && { firstCallMs, warmCallMs }, listedTools: listed }
    } finally {
      for (const id of open) await Promise.resolve(driver.close(id)).catch(() => {})
      driver.stop?.()
      endpoint.close()
      await model.close()
    }
  })
}

const results: Measured[] = []
try {
  for (const mode of ["before", "after"] as const) {
    results.push(await bench(mode))
    console.log(JSON.stringify(results.at(-1)))
  }
} finally {
  await pinned.remove()
}
const [before, after] = results
console.log(`\n${THREADS} open Threads, each with the person's one stdio server:`)
console.log(`  before: ${before!.running} server processes, ${before!.rssMb} MB (${before!.perThreadMb} MB a Thread)`)
console.log(`  after:  ${after!.running} server processes, ${after!.rssMb} MB (${after!.perThreadMb} MB a Thread); every session listed its tools: ${after!.listedTools}`)
console.log(`  first call through Mako, start included: ${after!.firstCallMs} ms; the next call: ${after!.warmCallMs} ms (model turn to model turn)`)
