import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { z } from "zod"
import { accessModeId } from "@mako/host/contracts/access"
import { parseTable, PS_ARGS, type Row } from "@mako/host/base/process-table"
import { invokeRuntime } from "@mako/host/transport/connection"
import { benchHostReady, startBenchHost, type BenchHost } from "./lib/bench-host.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { pointAt, SCRIPTED_GETS, shellCall } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

/**
 * What each harness leaves running for each way its session can end. A host of this checkout's build, in a scratch home,
 * runs Mako's own pinned builds against the scripted model (no account, nothing leaves this machine). The home's MCP
 * configuration names one stdio server that outlives whoever started it (`fixtures/leftover-server.mjs`): it goes on after
 * its input ends and through SIGTERM, and starts a helper in a group of its own. The turn also starts a command with
 * `nohup … &`. After each ending the process table says which of the three still run:
 *
 * - `turn end`: the session stays open, so all three are the session's still and are meant to run.
 * - `idle unload`: on OpenCode, with its server still running for a conversation in another folder. The Thread is archived, which closes its idle process as the idle window does (`hibernate`).
 * - `close`, `harness killed` (SIGKILL to the harness), `host stopped` (SIGTERM: a restart, an update and Quit all stop
 *   the host this way), and `host killed` (SIGKILL), then `next host` on the same data root.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-leftover-processes.ts [--harnesses claude,codex,…] [--mild] [--out <file>]
 *
 * With `--mild` the stand-ins obey SIGTERM, as most servers do, and only outlive their input and SIGHUP. With `--quick`
 * the shell that starts the command leaves at once instead of a second later. With `--serves` the command listens on a
 * port of its own choosing, as a dev server does: it's kept (`KeptServers`) when the harness is killed or the host stops
 * or is killed, and ends when its Thread is closed or archived.
 *
 * Build first (`npm run build:electron`). `MAKO_PROOF_BUILDS=<folder>` reuses copies an earlier run placed. Cursor's model
 * sits behind Cursor's service, so it has no sealed run; its process is ended by the same code (`test-provider-tree.ts`).
 */
const HARNESSES = ["claude", "codex", "grok", "opencode", "devin", "antigravity"]
const { values } = parseArgs({ options: { harnesses: { type: "string", default: HARNESSES.join(",") }, out: { type: "string" }, mild: { type: "boolean", default: false }, quick: { type: "boolean", default: false }, serves: { type: "boolean", default: false }, keep: { type: "boolean", default: false } } })
const harnesses = values.harnesses.split(",").filter(Boolean)
for (const harness of harnesses) assert.ok(HARNESSES.includes(harness), `${harness} has no sealed run here`)

const SERVER = resolve(import.meta.dirname, "fixtures/leftover-server.mjs")
const MODES = new Map([["claude", "bypassPermissions"], ["devin", "bypass"]])
/** How long after an ending a process has to be gone: past every grace Mako and a harness give (SIGTERM, then SIGKILL). */
const SETTLE_MS = 9_000
/** OpenCode shares servers: one a conversation leaves lets its MCP servers go first, and what those left ends after that. */
const LEFT_MS = new Map([["opencode", 14_000]])
const TURN_MS = 45_000

const Held = z.record(z.string(), z.json())
const Started = z.object({ pid: z.number(), tag: z.string(), role: z.string() })
type Started = z.infer<typeof Started>
const Snapshot = z.object({ requests: z.array(z.object({ status: z.string() }).loose()).default([]), session: z.object({ connection: z.string(), status: z.string() }).loose() }).loose()

const table = (): Row[] => parseTable(execFileSync("ps", [...PS_ARGS], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, maxBuffer: 32 * 1024 * 1024 }))

const end = (pid: number) => { try { process.kill(pid, "SIGKILL") } catch { /* gone already */ } }

/** Names the stand-in server where `harness` reads the person's own MCP servers. */
function configureServer(harness: string, home: string, args: string[]): void {
  const json = (parts: readonly string[], value: Record<string, z.core.util.JSONType>) => {
    const path = join(home, ...parts)
    mkdirSync(join(path, ".."), { recursive: true })
    const held = existsSync(path) ? Held.parse(JSON.parse(readFileSync(path, "utf8"))) : {}
    writeFileSync(path, JSON.stringify({ ...held, ...value }))
  }
  const server = { command: process.execPath, args }
  const toml = `\n[mcp_servers.leftover]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify(args)}\n`
  switch (harness) {
    case "claude":
      json([".claude.json"], { mcpServers: { leftover: { type: "stdio", ...server } } })
      json([".claude", ".claude.json"], { mcpServers: { leftover: { type: "stdio", ...server } } })
      return
    case "codex": return appendFileSync(join(home, ".codex", "config.toml"), toml)
    case "grok":
      mkdirSync(join(home, ".grok"), { recursive: true })
      return appendFileSync(join(home, ".grok", "config.toml"), toml)
    case "opencode": return json([".config", "opencode", "opencode.json"], { mcp: { servers: { leftover: { type: "local", command: [process.execPath, ...args] } } } })
    case "devin": return json([".config", "devin", "mcp_config.json"], { mcpServers: { leftover: server } })
    case "antigravity": return json([".gemini", "config", "mcp_config.json"], { mcpServers: { leftover: server } })
    default: throw new Error(`no MCP configuration for ${harness}`)
  }
}

/** Below the ports the system hands out, each command's its own (`--serves`), also beside another run of this script. */
let servedPort = 22_000 + ((process.pid * 97) % 20_000)
/** How many of each ending's stand-ins still ran. */
interface Reading { harness: string; ending: string; provider: number; server: number; helper: number; command: number }
const readings: Reading[] = []

const pinned = await pinnedProof(harnesses)

async function measure(harness: string): Promise<void> {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), `mako-leftover-${harness}-`)))
  const log = join(folder, "started.jsonl")
  writeFileSync(log, "")
  const mine = `leftover-${values.mild ? "mild-" : ""}${harness}-${randomUUID().slice(0, 8)}`
  const started = (): Started[] => readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => Started.parse(JSON.parse(line)))
  /** The stand-ins of this run that run now: by pid, and by this run's own tag in the command, so no other process counts. */
  const running = () => {
    const pids = new Set(table().filter((row) => row.command.includes(mine)).map((row) => row.pid))
    return started().filter((each) => pids.has(each.pid))
  }
  /** The turns whose model hasn't started its command yet. */
  const waiting = new Set<string>()
  const reply = (heard: string): ScriptedReply => {
    const turn = [...waiting].find((each) => heard.includes(each))
    if (!turn) return { text: "It runs." }
    waiting.delete(turn)
    return { call: { ...shellCall(harness, `nohup ${JSON.stringify(process.execPath)} ${JSON.stringify(SERVER)} ${JSON.stringify(log)} ${mine}-${turn} command${values.serves ? ` ${servedPort += 1}` : ""} >/dev/null 2>&1 & ${values.quick ? "" : "sleep 1; "}echo started`), id: `call_${turn.replaceAll("-", "_")}` } }
  }
  const model = harness === "devin" ? await scriptedWindsurf({ reply, allowsMcp: true }) : await scriptedModel({ reply, answers: SCRIPTED_GETS, aside: "Leftover proof" })
  const home = seedScratchHome(folder, {}, { keep: values.keep })
  Object.assign(home.env, { PATH: process.env.PATH, ...pinned.env })
  const project = join(folder, "project")
  mkdirSync(project)
  await pointAt(harness, { root: folder, home: home.home, project, env: home.env, scrub: (text) => text }, model.url, home.env, "leftover")
  configureServer(harness, home.home, [SERVER, log, mine])
  if (harness === "grok") writeFileSync(join(home.home, ".grok", "trusted_folders.toml"), `[folders.${JSON.stringify(project)}]\ntrusted = true\n`)
  assertScratchEnvironment(home.env, `prove-leftover-processes ${harness}`)
  const git = (...args: string[]) => execFileSync("git", args, { cwd: project, env: home.env })
  writeFileSync(join(project, "README.md"), "A proof's project.\n")
  git("init", "-q", "-b", "main")
  git("add", "-A")
  git("-c", "user.name=Proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "Start")
  const dataRoot = join(folder, "data")

  const hosts: BenchHost[] = []
  let host!: BenchHost
  const client = randomUUID()
  const call = (channel: string, ...args: unknown[]) => invokeRuntime(host.socket, client, channel, args, 1, { timeoutMs: 120_000 })
  const open = async () => {
    host = startBenchHost({ dataRoot, env: { ...home.env, MAKO_SECRET_KEY_FILE: join(folder, "secret-key") } })
    hosts.push(host)
    await benchHostReady(host)
    // A host runs Grok's own sign-in without a key its environment holds, so the stand-in's is an account of its own.
    if (harness === "grok" && hosts.length === 1) await call("mako:account-add-key", harness, "xai-stand-in-key")
    await call("mako:open-tab", { cwd: project })
  }
  const hostEnds = async (signal: NodeJS.Signals) => {
    const ended = new Promise((done) => host.child.once("exit", done))
    host.child.kill(signal)
    await Promise.race([ended, delay(60_000).then(() => { throw new Error("the host didn't stop within 60 s") })])
  }

  /** Ends every stand-in this run left. */
  const clear = () => { for (const { pid } of running()) end(pid) }

  /** A conversation whose turn has ended: its harness's process, and the stand-ins its server and command are. */
  interface Opened { id: string; provider: number; pids: Set<number> }
  const session = async (cwd = project): Promise<Opened> => {
    const turn = `TURN-${randomUUID().slice(0, 8)}`
    const id = randomUUID()
    waiting.add(turn)
    // Devin keeps a server's tools for its next session and doesn't start it there; one it hasn't seen starts.
    if (harness === "devin") configureServer(harness, home.home, [SERVER, log, `${mine}-${turn}-server`])
    await call("mako:live-start", harness, cwd, { conversationId: id, modeId: MODES.get(harness) ?? accessModeId("full"), title: "Leftover proof", initialRequest: { id: randomUUID(), text: `Start it. ${turn}`, attachments: [] } })
    for (const deadline = Date.now() + TURN_MS; ; await delay(300)) {
      const snapshot = Snapshot.parse(await call("mako:live-snapshot", id))
      if (snapshot.session.status === "ready" && started().some((each) => each.role === "command" && each.tag === `${mine}-${turn}`)) break
      if (Date.now() > deadline) throw new Error(`${harness}'s turn didn't settle (${snapshot.session.status}): ${JSON.stringify(snapshot).slice(-600)}; host: ${host.said()}`)
    }
    const command = started().find((each) => each.tag === `${mine}-${turn}`)!.pid
    const claimed = new Set(sessions.flatMap((each) => [...each.pids]))
    let servers: Started[] = []
    let provider: number | undefined
    // A harness may start its servers after its first answer.
    for (const deadline = Date.now() + 15_000; !provider || !servers.some((each) => each.role === "helper"); await delay(300)) {
      if (Date.now() > deadline) throw new Error(`${harness} started no MCP server for this session; ran: ${JSON.stringify(running())}; host: ${host.said()}`)
      const rows = new Map(table().map((row) => [row.pid, row]))
      const under = (pid: number): number | undefined => {
        for (let at = rows.get(pid); at; at = rows.get(at.ppid)) if (at.ppid === host.child.pid) return at.pid
        return undefined
      }
      servers = running().filter((each) => each.role !== "command" && (harness !== "devin" || each.tag.includes(turn)) && !claimed.has(each.pid) && under(each.pid))
      provider = servers[0] && under(servers[0].pid)
    }
    // What a session keeps noted of its processes is read a moment after they start.
    await delay(2_500)
    const opened = { id, provider, pids: new Set([command, ...servers.map((each) => each.pid)]) }
    sessions.push(opened)
    return opened
  }
  const sessions: Opened[] = []
  const read = (ending: string, { pids, provider }: Opened) => {
    const left = running().filter((each) => pids.has(each.pid))
    const count = (role: string) => left.filter((each) => each.role === role).length
    const alive = table().some((row) => row.pid === provider) ? 1 : 0
    readings.push({ harness, ending, provider: alive, server: count("server"), helper: count("helper"), command: count("command") })
    console.log(`${harness.padEnd(12)} ${ending.padEnd(16)} harness ${alive}  server ${count("server")}  helper ${count("helper")}  command ${count("command")}`)
  }

  try {
    await open()
    // One after the other, so each session's servers are told apart; then ended together, and read once.
    const idle = await session()
    const closed = await session()
    const killed = await session()
    // On OpenCode a conversation in another folder shares the first one's server, which then runs on without it.
    if (harness === "opencode") {
      const beside = join(folder, "beside")
      cpSync(project, beside, { recursive: true })
      await call("mako:open-tab", { cwd: beside })
      const kept = await session(beside)
      assert.equal(kept.provider, idle.provider, "both run on one server")
    }
    for (const each of [idle, closed, killed]) read("turn end", each)
    await call("mako:thread-archive", { id: randomUUID(), target: { kind: "live", id: idle.id }, archived: true })
    await call("mako:live-close", closed.id)
    end(killed.provider)
    await delay(LEFT_MS.get(harness) ?? SETTLE_MS)
    read("idle unload", idle)
    read("close", closed)
    read("harness killed", killed)
    const stopped = await session()
    await hostEnds("SIGTERM")
    await delay(SETTLE_MS)
    read("host stopped", stopped)
    clear()
    await open()
    const orphaned = await session()
    // A host reads what its agents let go of at most every five seconds, and a killed one reads nothing more.
    if (values.serves) await delay(5_000)
    await hostEnds("SIGKILL")
    await delay(SETTLE_MS)
    read("host killed", orphaned)
    await open()
    await delay(SETTLE_MS)
    read("next host", orphaned)
  } finally {
    for (const each of hosts) if (each.child.exitCode === null && each.child.signalCode === null) each.child.kill("SIGTERM")
    await delay(4_000)
    for (const each of hosts) if (each.child.exitCode === null && each.child.signalCode === null) each.child.kill("SIGKILL")
    clear()
    // A harness of this run left by a killed host, by the scratch home its command names.
    for (const row of table()) if (row.command.includes(folder)) end(row.pid)
    await model.close()
    home.dispose()
    if (!values.keep) rmSync(folder, { recursive: true, force: true })
  }
}

try {
  // Each harness has a home and a host of its own, so two run beside each other.
  const queue = [...harnesses]
  const failed: string[] = []
  await Promise.all([1, 2].map(async () => {
    for (let harness = queue.shift(); harness; harness = queue.shift())
      await measure(harness).catch((error: Error) => { failed.push(`${harness}: ${error.message}`) })
  }))
  for (const each of failed) console.error(`not measured: ${each}`)
  if (failed.length) process.exitCode = 1
  if (values.out) writeFileSync(values.out, `${JSON.stringify(readings, null, 2)}\n`)
} finally {
  await pinned.remove()
}
process.exit()
