import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { delimiter, join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import { holdHostLease } from "@mako/host/base/host-idle"
import { accessModeId } from "@mako/host/contracts/access"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { hostCommand, runtimeLocation } from "@mako/host/transport/service"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { assertScratchEnvironment, scratchKeychain, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel } from "./scripted-model.ts"

/**
 * A daemon command agy leaves running is ended by the next host when the host that ran agy was killed
 * (`CommandGroupLedger`). On a real host of this checkout's build, in a scratch home, the real agy (`--agy`, Mako's
 * pinned 1.5.22) whose model is the scripted Gemini endpoint starts an `IsDaemon` `run_command` and ends its turn.
 *
 * agy runs each command on a terminal of its own, the command its session's leader in a group of its own, so when agy
 * goes the terminal closes and a command that doesn't ignore SIGHUP ends with it; one that does (`nohup`, a server that
 * daemonizes) runs on under init, where nothing of Mako's names it. Each daemon here ignores SIGHUP.
 *
 * 1. The host alone is SIGKILLed: agy reads its stdin's end and exits, and its daemon runs on. The next host on the same
 *    data root ends it as it starts, and forgets the record.
 * 2. The host and agy are SIGKILLed together (a crash of both, the memory killer): the same, by the host after.
 *
 *   npx tsx scripts/prove-command-groups-host-kill.ts --root <empty folder> --agy <agy 1.5.22> [--keep]
 *
 * Build first (`npm run build:electron`): the host runs from `dist-electron` and `packages/host/dist`.
 */
const { values } = parseArgs({ options: { root: { type: "string" }, agy: { type: "string" }, keep: { type: "boolean", default: false } } })
const root = values.root && resolve(values.root)
if (!root || !values.agy) throw new Error("name an empty folder with --root and an agy executable with --agy")
await mkdir(root, { recursive: true })
if ((await readdir(root)).length) throw new Error(`${root} isn't empty: give the proof a folder of its own`)
const run = promisify(execFile)

const scratch = seedScratchHome(root, {}, { keep: values.keep })
scratchKeychain(scratch.home)
const home = scratch.home
const project = join(home, "project")
await mkdir(project, { recursive: true })
await writeFile(join(project, "README.md"), "A proof's project.\n")
await run("git", ["-C", project, "init", "-q", "-b", "main"], { env: { ...scratch.env } })
await run("git", ["-C", project, "add", "-A"], { env: { ...scratch.env } })
await run("git", ["-C", project, "-c", "user.name=proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "start"], { env: { ...scratch.env } })

// The host's PATH: this run's agy and the system's tools, and nothing else.
const tools = join(home, "proof-tools")
await mkdir(tools, { recursive: true })
await symlink(resolve(values.agy), join(tools, "agy"))
await symlink(process.execPath, join(tools, "node"))

// Each daemon: a process no other on this Mac runs, so the table names it alone (Mako's hook refuses a plain `sleep`), and
// that ignores SIGHUP, as one run with `nohup` does.
await writeFile(join(project, "daemon.mjs"), "process.on(\"SIGHUP\", () => {})\nsetInterval(() => {}, 1_000)\n")
let daemon = ""
let called = false
// Only the prompt naming this daemon starts it, once: agy runs its model by itself on a conversation a host left (its
// resume notice), which must not take the call.
const issued = new Set<string>()
const model = await scriptedModel({
  reply: (heard) => {
    if (!daemon || !heard.includes(`Start ${daemon}.`) || issued.has(daemon)) return { text: "The daemon runs." }
    issued.add(daemon)
    called = true
    return { call: { id: randomUUID(), name: "run_command", arguments: { CommandLine: daemon, IsDaemon: true, WaitMsBeforeAsync: 500, toolSummary: "Start the daemon" } } }
  },
  aside: "A daemon",
})

const { NVM_BIN: _theirs, ...scratchEnv } = scratch.env
const hostEnv: NodeJS.ProcessEnv = {
  ...scratchEnv, PATH: [tools, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter), MAKO_SCREENLESS: "1",
  // agy on PATH, never a copy of the person's; no account: a Gemini key the scripted endpoint takes.
  MAKO_HARNESS_BUILDS: "none", GEMINI_API_KEY: "mako-command-groups-proof", GOOGLE_GEMINI_BASE_URL: model.url,
  AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true",
}
assertScratchEnvironment(hostEnv, "the command groups proof's host")
// SAFETY: the electron package's main export is the path of its executable.
const electron = createRequire(import.meta.url)("electron") as string
const dataRoot = join(home, "Library", "Application Support", "mako-command-groups-proof", "profile")
const ledger = join(dataRoot, "runtime", "command-groups")
const location = runtimeLocation(dataRoot)

interface Row { pid: number; ppid: number; pgid: number; command: string }
function table(): Row[] {
  return execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,command="], { encoding: "utf8" }).split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), command: match[4]! }] : []
  })
}
const daemonRow = (line = daemon) => table().find((row) => row.command.endsWith(line.slice("node ".length)) && !/\b(?:sh|bash|zsh)\b/.test(row.command.split(" ")[0]!))
const kept = async (): Promise<string[]> => readdir(ledger).catch(() => [])
const KeptRecord = z.object({ leader: z.object({ pid: z.number() }), groups: z.array(z.object({ pgid: z.number() })) })
async function until<T>(what: string, look: () => T | undefined | Promise<T | undefined>, ms = 60_000): Promise<T> {
  for (const deadline = Date.now() + ms; ; await delay(200)) {
    const found = await look()
    if (found) return found
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; the host's log is ${join(dataRoot, "logs", "host.log")}`)
  }
}

async function startHost(): Promise<{ host: ChildProcess; call: (channel: string, args: unknown[]) => Promise<void>; release: () => Promise<void> }> {
  const command = hostCommand({ executable: electron, args: [process.cwd()], env: { ...hostEnv, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: location.socket } })
  const host = spawn(command.executable, command.args, { env: command.env, stdio: "ignore" })
  await until("the host to start", async () => runtimeInfo(location.socket).catch(() => null))
  const lease = await holdHostLease(location.directory)
  const client = randomUUID()
  const call = (channel: string, args: unknown[]) => invokeRuntime(location.socket, client, channel, args)
  await assertOwnHarnessStores(call, dataRoot)
  return { host, call: async (channel, args) => { await call(channel, args) }, release: async () => { await lease() } }
}

const hosts: ChildProcess[] = []
const daemons: string[] = []
const alive = (pid: number) => table().some((row) => row.pid === pid)

/** A conversation on `host` whose agy starts a daemon and ends its turn: the daemon, agy's own process, and the record kept of it. */
async function daemonTurn(host: Awaited<ReturnType<typeof startHost>>) {
  daemon = `node daemon.mjs ${randomUUID().slice(0, 8)}`
  daemons.push(daemon)
  called = false
  const requests = model.requests.length
  await host.call("mako:live-start", ["antigravity", project, { conversationId: randomUUID(), title: "Command groups proof", modeId: accessModeId("full"), initialRequest: { id: randomUUID(), text: `Start ${daemon}.`, attachments: [] } }])
  const started = await until("the daemon to start", () => daemonRow(), 120_000)
  const tty = execFileSync("ps", ["-o", "tty=", "-p", String(started.pid)], { encoding: "utf8" }).trim()
  assert.match(tty, /^ttys?\d+/, "agy runs the command on a terminal of its own")
  const agy = await until("agy", () => table().find((row) => row.ppid === host.host.pid && /\bagy acp\b|antigravity acp/.test(row.command) && !row.command.includes("--worker")))
  assert.notEqual(started.pgid, agy.pgid, "the daemon leads a group of its own, apart from agy's")
  const name = await until("the host to keep the daemon's group", async () => {
    for (const name of await kept()) {
      const record = KeptRecord.safeParse(JSON.parse(await readFile(join(ledger, name), "utf8").catch(() => "{}"))).data
      if (record?.leader.pid === agy.pid && record.groups.some((group) => group.pgid === started.pgid)) return name
    }
    return undefined
  })
  await until("the turn to end", () => called && model.requests.length >= requests + 2 ? true : undefined)
  await delay(1_500)
  console.log(`  host ${host.host.pid}: agy ${agy.pid} started the daemon ${started.pid} on ${tty}, which leads group ${started.pgid}; kept as ${name}`)
  return { started, agy, name }
}

async function killed(host: ChildProcess): Promise<void> {
  host.kill("SIGKILL")
  if (host.exitCode === null && host.signalCode === null) await new Promise((done) => host.once("exit", done))
}

/** The next host's log line for what it ended of a group, once it has ended it and forgotten the record. */
async function endedBy(next: string, daemon: { pid: number; pgid: number }, name: string): Promise<string> {
  const began = Date.now()
  await until(`${next} to end the daemon`, () => !alive(daemon.pid) || undefined, 60_000)
  const endedIn = Date.now() - began
  await until("the record to go", async () => !(await kept()).includes(name) || undefined, 10_000)
  const log = await readFile(join(dataRoot, "logs", "host.log"), "utf8").catch(() => "")
  const line = log.split("\n").find((entry) => entry.includes("ended the commands an earlier host's provider left running") && entry.includes(`groups=${daemon.pgid}`))
  assert.ok(line, `${next} logs what it ended`)
  return `${next} ended it ${endedIn} ms after it answered, and forgot ${name}: ${line.replace(/^\S+ /, "").trim().slice(0, 200)}`
}

/** The daemon runs on under init, and the killed host's record of it stays. */
async function orphaned(turn: Awaited<ReturnType<typeof daemonTurn>>): Promise<Row> {
  await until("agy to go", () => !alive(turn.agy.pid) || undefined, 30_000)
  await delay(1_000)
  const orphan = table().find((row) => row.pid === turn.started.pid)
  assert.ok(orphan, "the daemon outlives its host and its agy")
  assert.equal(orphan.ppid, 1, "it runs on under init")
  assert.equal(orphan.pgid, turn.started.pgid, "in its own group")
  assert.ok((await kept()).includes(turn.name), "the killed host's record stays")
  return orphan
}

try {
  // 1. The host alone is killed: agy reads its stdin's end and exits; the daemon runs on.
  const one = await startHost()
  hosts.push(one.host)
  const first = await daemonTurn(one)
  await killed(one.host)
  const firstOrphan = await orphaned(first)
  console.log(`  1. host SIGKILLed alone: agy ${first.agy.pid} exited on its stdin's end; the daemon ${firstOrphan.pid} runs on under init in group ${firstOrphan.pgid}`)
  await one.release()
  const two = await startHost()
  hosts.push(two.host)
  console.log(`     ${await endedBy("the next host", first.started, first.name)}`)

  // 2. The host and agy are killed at once: the host first, so none of it hears agy go, then agy and its workers.
  const second = await daemonTurn(two)
  const tree = table().filter((row) => row.pid === second.agy.pid || row.ppid === second.agy.pid).map((row) => row.pid)
  two.host.kill("SIGKILL")
  for (const pid of tree) process.kill(pid, "SIGKILL")
  await killed(two.host)
  const secondOrphan = await orphaned(second)
  console.log(`  2. host and agy SIGKILLed together: the daemon ${secondOrphan.pid} runs on under init in group ${secondOrphan.pgid}`)
  await two.release()
  const three = await startHost()
  hosts.push(three.host)
  console.log(`     ${await endedBy("the next host", second.started, second.name)}`)
  assert.deepEqual(await kept(), [], "nothing is left kept")
  await three.release()
  console.log("PASS: a daemon agy left when its host was SIGKILLed, alone or with agy, is ended by the next host on the same data root")
} finally {
  for (const host of hosts) if (host.exitCode === null && host.signalCode === null) host.kill("SIGTERM")
  await delay(3_000)
  // An agy this run's host left behind, by the folder its executable is in.
  for (const row of table()) if (row.command.startsWith(join(tools, "agy"))) process.kill(row.pid, "SIGKILL")
  for (const line of daemons) {
    const left = daemonRow(line)
    if (left) process.kill(left.pid, "SIGKILL")
  }
  await model.close()
  if (!values.keep) await rm(root, { recursive: true, force: true })
}
