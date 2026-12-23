import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, cpSync, mkdirSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { CommandGroupLedger, ProviderGroups } from "@mako/host/base/command-groups"
import { endProviderPart, shareProvider } from "@mako/host/base/followed-child"
import { PROVIDER_MARK } from "@mako/host/base/host-environment"
import { HostStopping } from "@mako/host/base/host-stopping"
import type { Row } from "@mako/host/base/process-table"
import { closeProviderProcess, spawnProviderProcess } from "@mako/host/harnesses/provider-process"
import { Git } from "@mako/git"
import { AppKeySchema, type ThreadEnvironment } from "@mako/host/contracts/thread-environments"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { systemPortsFrom, TraceRefresh } from "@mako/host/workspaces/app-probe"
import { environmentTools } from "@mako/host/workspaces/environment-tools"
import { KeptServers, serverName } from "@mako/host/workspaces/kept-servers"
import { ThreadProcesses } from "@mako/host/workspaces/thread-processes"

/**
 * A server an agent left running with `nohup … &` outlives the harness it was started from, and nothing else it left
 * does (`KeptServers`): not a command that serves nothing, a tool's daemon on a port the system picked, or an MCP
 * server's helper, though that listens on a port of its own choosing too. It ends with its Thread.
 */
if (process.platform === "win32") {
  console.log("PASS (skipped): on Windows a provider's tree is in a job that ends with it")
  process.exit(0)
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-kept-servers-")))
const SERVER = resolve(import.meta.dirname, "fixtures/leftover-server.mjs")
const Started = z.object({ pid: z.number(), tag: z.string(), role: z.string() })
const log = join(root, "started.jsonl")
writeFileSync(log, "")
const all = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => Started.parse(JSON.parse(line)))
const pidOf = (tag: string, role = "command") => {
  const found = all().find((each) => each.tag === tag && each.role === role)
  assert.ok(found, `${tag} started a ${role}`)
  return found.pid
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async (what: string, done: () => boolean, ms = 12_000) => {
  for (const deadline = Date.now() + ms; !done(); await delay(25)) assert.ok(Date.now() < deadline, what)
}

/** Ports nothing holds, below those the system hands out, two apart for a helper's. */
let next = 21_000 + (process.pid % 4_000) * 2
const freePort = async (): Promise<number> => {
  for (;;) {
    const port = next += 2
    const free = await Promise.all([port, port + 1].map((each) => new Promise<boolean>((done) => {
      const server = createServer().once("error", () => done(false)).listen(each, "127.0.0.1", () => server.close(() => done(true)))
    })))
    if (free.every(Boolean)) return port
  }
}

/**
 * A harness whose agent's one shell left four things and went: a server under the script that runs it (as `npm run dev`
 * is), a command beside it in the same group, a daemon on a port the system picked; and which holds an MCP server.
 */
const harness = join(root, "harness.mjs")
writeFileSync(harness, `
import { spawn } from "node:child_process"
const [log, tag, port] = process.argv.slice(2)
const run = (name, ...more) => [process.execPath, ${JSON.stringify(SERVER)}, log, tag + name, "command", ...more].map((word) => JSON.stringify(word)).join(" ")
spawn(process.execPath, [${JSON.stringify(SERVER)}, log, tag + "-mcp-mild", "server", String(Number(port) + 1000)], { detached: true, stdio: ["pipe", "ignore", "ignore"] })
const shell = "nohup sh -c '" + run("-web-mild", port) + "; true' >/dev/null 2>&1 & nohup " + run("-quiet-mild") + " >/dev/null 2>&1 & nohup " + run("-daemon-mild", "0") + " >/dev/null 2>&1 &"
spawn("/bin/sh", ["-c", shell], { detached: true, stdio: "ignore" })
process.stdin.resume().on("end", () => process.exit(0))
`)

const spawned: ChildProcess[] = []
// The kernel's own, as the daemon's port 0 is picked from it: 49152 on a Mac, 32768 on Linux, so a fixed 49152 took a
// Linux daemon's port for one an agent chose.
const SYSTEM_PORTS = await systemPortsFrom()
interface Case { tag: string; child: ReturnType<typeof spawnProviderProcess>; host: HostStopping; groups: ProviderGroups; port: number }
async function open(tag: string, servers: KeptServers, options: { groups?: ProviderGroups; read?: boolean } = {}): Promise<Case> {
  const host = new HostStopping()
  const groups = options.groups ?? new ProviderGroups()
  groups.servers = servers
  host.groups = groups
  const port = await freePort()
  const child = host.run(() => spawnProviderProcess(process.execPath, [harness, log, tag, String(port)], { cwd: root, env: { ...process.env, MAKO_THREAD_ID: tag, MAKO_SESSION_ID: `${tag}-session` } }, { kind: "test", owner: tag }))
  spawned.push(child)
  await until(`${tag}: everything starts`, () => all().filter((each) => each.tag.startsWith(`${tag}-`)).length === 5)
  if (options.read !== false) await groups.read()
  return { tag, child, host, groups, port }
}
/** The web server goes on and answers; the rest has ended. */
async function onlyServerLeft({ tag, port }: Case): Promise<void> {
  const others = [pidOf(`${tag}-quiet-mild`), pidOf(`${tag}-daemon-mild`), pidOf(`${tag}-mcp-mild`, "server"), pidOf(`${tag}-mcp-mild`, "helper")]
  await until(`${tag}: what serves nobody ends`, () => !others.some(alive))
  assert.equal(await fetch(`http://127.0.0.1:${port}/`).then((answer) => answer.text(), (error: Error) => String(error.cause)), "here", `${tag}: the server still answers`)
}
const kept = (name: string, extra: Partial<ConstructorParameters<typeof KeptServers>[0]> = {}) =>
  new KeptServers({ root: join(root, name), systemPorts: async () => SYSTEM_PORTS, graceMs: 2_000, ...extra })

/** What this test reads of a ledger record: the noted groups, by their members. */
const LedgerRecord = z.looseObject({ groups: z.array(z.looseObject({ pgid: z.number(), members: z.array(z.string()) })) })
type LedgerRecord = z.infer<typeof LedgerRecord>

/**
 * The host dies with its harness: the next one keeps the server from the ledger's record alone, and ends the rest.
 * `edit` changes the record the dead host left, given the MCP server's helper's pid.
 */
async function killedHost(tag: string, edit?: (record: LedgerRecord, helper: number) => LedgerRecord): Promise<void> {
  const dataRoot = join(root, `${tag}-data`)
  const servers = kept(tag)
  const groups = new ProviderGroups({ ledger: new CommandGroupLedger(dataRoot, { host: 9_999_999 }), kill: () => {} })
  const running = await open(tag, servers, { groups })
  groups.servers = undefined
  const folder = join(dataRoot, "runtime", "command-groups")
  const copy = join(root, `${tag}-copy`)
  const records = () => { try { return readdirSync(folder).filter((name) => name.endsWith(".json")) } catch { return [] } }
  const record = () => { const [name] = records(); try { return name ? readFileSync(join(folder, name), "utf8") : "" } catch { return "" } }
  // The record the host's last read wrote, which names the MCP server and its helper, not an earlier one still on
  // disk: the ledger writes in turn, and on a slow runner the first was taken before the helper had started. From
  // that one the next host took the helper, listening on a port of its own, for a server the agent left.
  const helper = pidOf(`${tag}-mcp-mild`, "helper")
  const noted = [pidOf(`${tag}-mcp-mild`, "server"), helper]
  await until(`${tag}: what it started is kept`, () => records().length === 1 && noted.every((pid) => record().includes(`"${pid}:`)))
  cpSync(folder, copy, { recursive: true })
  running.child.kill("SIGKILL")
  await once(running.child, "close")
  await groups.settled()
  if (edit) for (const name of readdirSync(copy)) {
    const path = join(copy, name)
    writeFileSync(path, JSON.stringify(edit(LedgerRecord.parse(JSON.parse(readFileSync(path, "utf8"))), helper)))
  }
  mkdirSync(folder, { recursive: true })
  cpSync(copy, folder, { recursive: true })
  const sweep = new CommandGroupLedger(dataRoot)
  sweep.servers = servers
  await sweep.sweep()
  await onlyServerLeft(running)
  await servers.end({ thread: tag }, "test")
  assert.ok(!alive(pidOf(`${tag}-web-mild`)))
}

try {
  await Promise.all([
    (async () => {
      const servers = kept("closed")
      const running = await open("closed", servers)
      await running.host.run(() => closeProviderProcess(running.child, "input"))
      await running.groups.settled()
      await onlyServerLeft(running)
      const [server, ...more] = await servers.running()
      assert.deepEqual(more, [], "one server is one record, though its script and its program are two processes")
      assert.ok(server)
      assert.deepEqual([server.thread, server.session, server.ports, server.folder, server.pids.length], ["closed", "closed-session", [running.port], root, 2])
      assert.ok(server.memoryBytes > 1_000_000, "with what it holds")
      // Another host sharing the store, as after a restart, sees and stops it.
      const later = kept("closed")
      assert.equal((await later.running())[0]?.id, server.id)
      let heard = 0
      later.onChange(() => { heard += 1 })
      assert.equal(await later.stop(server.id, "test"), true)
      assert.ok(!alive(pidOf("closed-web-mild")), "Stop ends the program with the script it ran under")
      assert.equal(heard, 1, "and is heard")
      assert.equal(await later.stop(server.id, "test"), false, "a second Stop finds none")
      assert.deepEqual(readdirSync(join(root, "closed")), [], "and its record is gone")
      console.log("PASS: closing a harness leaves its agent's server running and ends everything else; Stop ends that")
    })(),
    (async () => {
      const servers = kept("crashed")
      const running = await open("crashed", servers)
      running.child.kill("SIGKILL")
      await once(running.child, "close")
      await running.groups.settled()
      await onlyServerLeft(running)
      await servers.end({ session: "another-session" }, "test")
      assert.ok(alive(pidOf("crashed-web-mild")), "another Session's close leaves it")
      await servers.end({ thread: "crashed" }, "test")
      assert.ok(!alive(pidOf("crashed-web-mild")))
      console.log("PASS: a harness that crashes leaves its agent's server too, which ends with its Thread")
    })(),
    (async () => {
      // Its last agents go after its Thread store has closed, which then answers nothing.
      const servers = kept("stopped", { archived: () => { throw new Error("statement has been finalized") } })
      const running = await open("stopped", servers)
      await running.host.run(async () => {
        await running.host.stop()
        await running.groups.settled()
      })
      await onlyServerLeft(running)
      await servers.end({ session: "stopped-session" }, "test")
      assert.ok(!alive(pidOf("stopped-web-mild")))
      console.log("PASS: a host that stops leaves the server to the next one")
    })(),
    (async () => {
      const servers = kept("done")
      const running = await open("done", servers)
      await servers.end({ thread: "done" }, "test")
      await running.host.run(() => closeProviderProcess(running.child, "input"))
      await running.groups.settled()
      await until("done: nothing is left", () => !all().filter((each) => each.tag.startsWith("done-")).some((each) => alive(each.pid)))
      assert.deepEqual(await servers.running(), [])
      console.log("PASS: a Thread closed or archived first leaves nothing running")
    })(),
    (async () => {
      const servers = kept("unread")
      // Never read while it ran, so nothing says what the agent had let go of.
      const running = await open("unread", servers, { groups: new ProviderGroups({ noteAfterMs: 60_000 }), read: false })
      running.child.kill("SIGKILL")
      await once(running.child, "close")
      await running.groups.settled()
      assert.deepEqual(await servers.running(), [])
      await until("unread: its commands end", () => !alive(pidOf("unread-web-mild")))
      console.log("PASS: a harness gone before it was ever read leaves no guess at a server")
    })(),
    killedHost("killed").then(() => console.log("PASS: the next host keeps the server of a harness that died with its host, and ends the rest")),
    // The host died before the record of its last reading landed, so the one on disk was written before the MCP
    // server's helper started and only the mark finds the helper, which listens on a port of its own choosing. What an
    // attached process started is attached too, so it ends with its server rather than being kept.
    killedHost("stale", (record, helper) => ({
      ...record,
      groups: record.groups.map((group) => ({ ...group, members: group.members.filter((id) => !id.startsWith(`${helper}:`)) })).filter((group) => group.members.length),
    })).then(() => console.log("PASS: a record written before an MCP server's helper started still ends the helper with its server")),
  ])

  {
    // One OpenCode server for two conversations: each leaves its server running, and the shared one's end spares both.
    const shared = join(root, "shared.mjs")
    writeFileSync(shared, `
import { spawn } from "node:child_process"
const [name, ...ports] = process.argv.slice(2)
for (const [part, port] of [["one", ports[0]], ["two", ports[1]]])
  spawn("/bin/sh", ["-c", "nohup " + [process.execPath, ${JSON.stringify(SERVER)}, ${JSON.stringify(log)}, name + "-" + part + "-mild", "command", port].map((word) => JSON.stringify(String(word))).join(" ") + " >/dev/null 2>&1 &"], { detached: true, stdio: "ignore", env: { ...process.env, ${PROVIDER_MARK}: process.env.${PROVIDER_MARK} + "." + part } })
process.stdin.resume().on("end", () => process.exit(0))
`)
    const share = async (name: string, servers: KeptServers, groups: ProviderGroups) => {
      const host = new HostStopping()
      host.groups = groups
      groups.servers = servers
      const ports = [String(await freePort()), String(await freePort())]
      const child = host.run(() => spawnProviderProcess(process.execPath, [shared, name, ...ports], { cwd: root, env: { ...process.env, MAKO_THREAD_ID: undefined } }, { kind: "test", owner: name }))
      spawned.push(child)
      for (const part of ["one", "two"]) shareProvider(child, part, { thread: `thread-${part}`, session: part, since: Date.now() })
      await until(`${name}: both start`, () => all().filter((each) => each.tag.startsWith(`${name}-`)).length === 2)
      await groups.read()
      return { host, groups, child }
    }
    const servers = kept("shared")
    const { host, groups, child } = await share("shared", servers, new ProviderGroups({ leftMs: 50 }))
    const leave = async (part: string) => {
      await host.run(() => endProviderPart(child, part, async () => {}))
      for (const deadline = Date.now() + 10_000; !(await servers.kept()).has([...await servers.kept()].find((id) => id.startsWith(`${pidOf(`shared-${part}-mild`)}:`)) ?? ""); await delay(50)) assert.ok(Date.now() < deadline, `${part}'s server is kept`)
    }
    await leave("one")
    await leave("two")
    await host.run(() => closeProviderProcess(child, "input"))
    await groups.settled()
    await delay(300)
    assert.ok(alive(pidOf("shared-one-mild")) && alive(pidOf("shared-two-mild")), "neither ends with the server they shared")
    await servers.end({ thread: "thread-one" }, "test")
    assert.ok(!alive(pidOf("shared-one-mild")) && alive(pidOf("shared-two-mild")), "each ends with its own Thread")
    await servers.end({ thread: "thread-two" }, "test")
    console.log("PASS: conversations of one shared harness each leave their own server")

    const byThread = async (servers: KeptServers) => (await servers.running()).map((server) => server.thread).sort()
    const crashed = kept("split")
    const split = await share("split", crashed, new ProviderGroups())
    split.child.kill("SIGKILL")
    await once(split.child, "close")
    await split.groups.settled()
    assert.deepEqual(await byThread(crashed), ["thread-one", "thread-two"])
    await Promise.all(["one", "two"].map((part) => crashed.end({ thread: `thread-${part}` }, "test")))
    assert.ok(!alive(pidOf("split-one-mild")) && !alive(pidOf("split-two-mild")))
    console.log("PASS: a shared harness that crashes under them leaves each its own too")

    // Its host dies with it, signalling nothing: the next one reads whose each is from the record.
    const dataRoot = join(root, "orphan-data")
    const later = kept("orphan")
    const orphan = await share("orphan", later, new ProviderGroups({ ledger: new CommandGroupLedger(dataRoot, { host: 9_999_999 }), kill: () => {} }))
    orphan.groups.servers = undefined
    const folder = join(dataRoot, "runtime", "command-groups")
    await until("orphan: whose each is is kept", () => { try { return readdirSync(folder).some((name) => name.endsWith(".json") && readFileSync(join(folder, name), "utf8").includes("thread-two")) } catch { return false } })
    cpSync(folder, join(root, "orphan-copy"), { recursive: true })
    orphan.child.kill("SIGKILL")
    await once(orphan.child, "close")
    await orphan.groups.settled()
    cpSync(join(root, "orphan-copy"), folder, { recursive: true })
    const sweep = new CommandGroupLedger(dataRoot)
    sweep.servers = later
    await sweep.sweep()
    assert.deepEqual(await byThread(later), ["thread-one", "thread-two"])
    await Promise.all(["one", "two"].map((part) => later.end({ thread: `thread-${part}` }, "test")))
    console.log("PASS: and so does one whose host died with it")
  }

  {
    // The rest needs no process: a table, sockets and command lines as they're given.
    const at = 1_000_000
    const row = (pid: number, ppid: number, pgid: number, startedMs: number): Row => ({ pid, ppid, pgid, rssKb: 1_000, startedMs, command: "" })
    let now = at
    let rows = [row(20, 1, 20, 10), row(21, 20, 20, 20), row(30, 1, 30, 10), row(40, 1, 40, 10)]
    let used = new Set<number>()
    const signals: number[] = []
    const listening = new Map([[21, [5173]], [30, [9222]], [40, [SYSTEM_PORTS + 5, 8080]]])
    const servers = kept("told", {
      now: () => now,
      table: async () => rows,
      sockets: async () => ({ listening, used }),
      describe: async (pids) => new Map(pids.map((pid) => [pid, { command: pid === 30 ? "chrome --remote-debugging-port=9222" : `/usr/local/bin/node ${root}/serve.js --api-key=sk-ant-api03-${"a".repeat(40)}`, folder: root }])),
      kill: (pid) => { signals.push(pid); rows = rows.filter((each) => each.pid !== pid) },
    })
    const owner = { thread: "T", session: "S", since: at }
    await servers.keep({ owner, left: rows, rows })
    const running = await servers.running()
    assert.deepEqual(running.map((server) => server.pids.sort()).sort(), [[20, 21], [40]], "a browser open to a debugger isn't one")
    assert.ok(running.every((server) => server.command.startsWith("node serve.js") && !server.command.includes("sk-ant")), "named shortly, its secret masked")
    await servers.keep({ owner, left: rows, rows })
    assert.equal(readdirSync(join(root, "told")).length, 2, "kept once however often it's seen")

    const HOUR = 60 * 60_000
    now = at + 5 * HOUR
    used = new Set([21])
    assert.deepEqual(await servers.stopIdle(6 * HOUR), [])
    now = at + 7 * HOUR
    used = new Set()
    await delay(2_100)
    assert.deepEqual(await servers.stopIdle(6 * HOUR), ["server-40-10"], "nobody used it for six hours; the other had someone connected two hours ago")
    assert.deepEqual(signals, [40])
    now = at + 12 * HOUR
    servers.touch("T")
    now = at + 14 * HOUR
    await delay(2_100)
    assert.deepEqual(await servers.stopIdle(6 * HOUR), [], "its Thread at work counts as use")

    // Its script ends and leaves the program: it's still known by itself.
    rows = [row(21, 1, 20, 20), row(22, 21, 20, 30)]
    await delay(2_100)
    assert.deepEqual((await servers.running())[0]?.pids, [21, 22])
    await servers.endIn(join(root, ".."))
    assert.deepEqual(signals.sort(), [21, 22, 40], "a folder that goes ends what works in it, and what that started since")
    rows = []
    assert.deepEqual(await servers.running(), [])
    assert.equal(serverName(""), "A server")
    console.log("PASS: unused for hours it ends, in use it stays, and it's known by its own processes once its script is gone")
  }

  {
    // What agents and the desk see of them, in a project with no recipe.
    const project = join(root, "project")
    mkdirSync(project)
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project })
    const thread = ThreadIdSchema.parse(randomUUID())
    const other = randomUUID()
    const app = AppKeySchema.parse(thread)
    const environment: ThreadEnvironment = { app, thread, host: "shop.thread.localhost", port: 24_000, ports: 10, dataDir: join(root, "app-data") }
    const now = Date.now()
    const row = (pid: number): Row => ({ pid, ppid: 1, pgid: pid, rssKb: 2_048, startedMs: now, command: "" })
    let rows = [row(process.pid), row(4_100_001), row(4_100_002)]
    const servers = kept("seen", {
      table: async () => rows,
      sockets: async () => ({ listening: new Map([[4_100_001, [5173]], [4_100_002, [8000]]]), used: new Set() }),
      describe: async (pids) => new Map(pids.map((pid) => [pid, { command: pid === 4_100_001 ? "npm run dev" : "python3 -m http.server 8000", folder: project }])),
      kill: (pid) => { rows = rows.filter((each) => each.pid !== pid) },
    })
    await servers.keep({ owner: { thread, session: "S", since: now }, left: [row(4_100_001)], rows })
    await servers.keep({ owner: { thread: other, session: "S2", since: now }, left: [row(4_100_002)], rows })
    const mine = `server-4100001-${now}`
    const theirs = `server-4100002-${now}`
    const tools = environmentTools({
      git: new Git(),
      cwd: () => project,
      environment: async () => environment,
      launchedWith: () => environment,
      folder: async () => ({ project: "shop", root: project, checkout: project, app, environment }),
      processes: new ThreadProcesses({ root: join(root, "apps"), listening: async () => false, containers: async () => undefined }),
      traces: new TraceRefresh(),
      owner: (key) => ({ id: key, title: key === app ? "Fix the shop" : "Another job" }),
      servers,
    })
    const status = await tools.status("c")
    assert.match(status, new RegExp(`${mine}: .*npm run dev on port 5173; up since .*app_stop with this name`, "s"))
    assert.match(status, new RegExp(`${theirs}: .*python3 -m http.server 8000 on port 8000; .*started by the Thread .*Another job.*leave it alone`, "s"))
    const view = await tools.desk.view(project)
    assert.equal(view.kind, "none")
    assert.deepEqual(view.servers?.map(({ id, command, ports, thread: title, address }) => ({ id, command, ports, title, address })), [
      { id: mine, command: "npm run dev", ports: [5173], title: "Fix the shop", address: { host: "localhost", port: 5173 } },
      { id: theirs, command: "python3 -m http.server 8000", ports: [8000], title: "Another job", address: { host: "localhost", port: 8000 } },
    ])
    const look = await tools.look()
    assert.ok(look.alive && look.signature.includes(mine), "windows hear one come and go")
    const room = await tools.desk.room()
    assert.deepEqual(room.apps.map(({ app: id, kind, runs, port }) => ({ id, kind, runs, port })), [
      { id: mine, kind: "server", runs: ["npm run dev"], port: 5173 },
      { id: theirs, kind: "server", runs: ["python3 -m http.server 8000"], port: 8000 },
    ])
    assert.match(await tools.stop("c", [theirs]), /Another Thread's agent started/)
    assert.equal(rows.length, 3, "an agent never stops another Thread's")
    assert.match(await tools.stop("c", [mine]), /^Stopped npm run dev/)
    await tools.desk.stopApps([theirs])
    assert.equal(rows.length, 1, "the person's Stop ends any")
    assert.equal((await tools.desk.view(project)).servers, undefined)
    console.log("PASS: app_status, the desk's app and the Room list what was left running, and Stop ends it, an agent's only its own Thread's")
  }
} finally {
  for (const child of spawned) if (child.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  for (const { pid } of all()) if (alive(pid)) try { process.kill(pid, "SIGKILL") } catch { /* ended meanwhile */ }
  rmSync(root, { recursive: true, force: true })
}
