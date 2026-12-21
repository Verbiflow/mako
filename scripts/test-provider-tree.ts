import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { CommandGroupLedger, ProviderGroups } from "@mako/host/base/command-groups"
import { PROVIDER_MARK } from "@mako/host/base/host-environment"
import { endProviderPart } from "@mako/host/base/followed-child"
import { HostStopping } from "@mako/host/base/host-stopping"
import { parseTable, type Row } from "@mako/host/base/process-table"
import { ProviderChildren } from "@mako/host/base/provider-children"
import { closeProviderProcess, spawnProviderProcess } from "@mako/host/harnesses/provider-process"
import { HostStdioTransport } from "@mako/host/tools/stdio-server"

/**
 * What a harness started ends with it, however it ends (`ProviderGroups`, `spawnFollowed`). A stand-in harness starts an
 * MCP server that ignores SIGTERM and outlives its input, whose helper leads a group of its own, and a command its
 * shell leaves behind with `nohup … &`, as every harness was seen to do (`prove-leftover-processes.ts`). Each must be
 * gone after a close, a crash, a host's stop, and at the next host's start after a host that was killed; and what
 * merely runs beside them must not.
 */
if (process.platform === "win32") {
  console.log("PASS (skipped): on Windows a provider's tree is in a job that ends with it")
  process.exit(0)
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-provider-tree-")))
const SERVER = resolve(import.meta.dirname, "fixtures/leftover-server.mjs")
const Started = z.object({ pid: z.number(), tag: z.string(), role: z.string() })
const log = join(root, "started.jsonl")
writeFileSync(log, "")
const started = (tag: string) => readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => Started.parse(JSON.parse(line))).filter((each) => each.tag === tag)
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async (what: string, done: () => boolean, ms = 10_000) => {
  for (const deadline = Date.now() + ms; !done(); await delay(25)) assert.ok(Date.now() < deadline, what)
}

/** A harness as Mako sees one: a process that runs until it's ended, with a server and a shell in groups of their own. */
const harness = join(root, "harness.mjs")
writeFileSync(harness, `
import { spawn } from "node:child_process"
const [log, tag] = process.argv.slice(2)
const quoted = [process.execPath, ${JSON.stringify(SERVER)}, log, tag].map((word) => JSON.stringify(word)).join(" ")
spawn(process.execPath, [${JSON.stringify(SERVER)}, log, tag], { detached: true, stdio: ["pipe", "ignore", "ignore"] })
spawn("/bin/sh", ["-c", "nohup " + quoted + " command >/dev/null 2>&1 &"], { detached: true, stdio: "ignore" })
process.stdin.resume().on("end", () => process.exit(0))
`)

const spawnedHere: ChildProcess[] = []
/** The harness running with its server, the server's helper and the command its shell left. */
async function open(tag: string, groups: ProviderGroups, host = new HostStopping()): Promise<{ child: ReturnType<typeof spawnProviderProcess>; host: HostStopping; pids: number[] }> {
  host.groups = groups
  const child = host.run(() => spawnProviderProcess(process.execPath, [harness, log, tag], { env: process.env }, { kind: "test", owner: tag }))
  spawnedHere.push(child)
  await until(`${tag}: the server, its helper and the command start`, () => new Set(started(tag).map((each) => each.role)).size === 3)
  // One reading while they run, as the harness's reports bring.
  await groups.read()
  return { child, host, pids: started(tag).map((each) => each.pid) }
}
const gone = (tag: string, pids: readonly number[]) => until(`${tag}: nothing it started runs; left: ${JSON.stringify(started(tag).filter((each) => alive(each.pid)))}`, () => !pids.some(alive))

// Runs beside every case below, started here and not by a harness: nothing may signal it.
const bystander = spawn("sleep", ["120"], { detached: true, stdio: "ignore" })
spawnedHere.push(bystander)

try {
  await Promise.all([
    (async () => {
      const { child, host, pids } = await open("closed", new ProviderGroups())
      await host.run(() => closeProviderProcess(child, "input"))
      await gone("closed", pids)
      console.log("PASS: closing a harness ends its MCP server, the server's helper and what its shell left with nohup")
    })(),
    (async () => {
      const { child, pids } = await open("crashed", new ProviderGroups())
      child.kill("SIGKILL")
      await gone("crashed", pids)
      console.log("PASS: a harness that is killed takes the same with it")
    })(),
    (async () => {
      const groups = new ProviderGroups()
      const { host, pids } = await open("stopped", groups)
      await host.stop()
      await groups.settled()
      assert.deepEqual(pids.filter(alive), [], "a host that has stopped leaves nothing to end later: its process exits next")
      console.log("PASS: a host's stop waits until what its harnesses started has ended")
    })(),
    (async () => {
      // The host dies: nothing of it hears the harness exit. Its reading of the table is all the next host has.
      const dataRoot = join(root, "killed")
      const groups = new ProviderGroups({ ledger: new CommandGroupLedger(dataRoot, { host: 9_999_999 }), kill: () => {} })
      const { child, pids } = await open("killed", groups)
      const folder = join(dataRoot, "runtime", "command-groups")
      // Not the file it is written through, which is renamed over it.
      const records = () => existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".json")) : []
      await until("what it started is kept for the next host", () => records().length === 1)
      const kept = readFileSync(join(folder, records()[0]!), "utf8")
      process.kill(child.pid!, "SIGKILL")
      await once(child, "close")
      // The dead host's own ending never ran: put back what it had kept.
      await groups.settled()
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, `${child.pid}-1.json`), kept)
      assert.ok(pids.every(alive), "all three outlive a harness whose host is gone")
      await new CommandGroupLedger(dataRoot).sweep()
      await gone("killed", pids)
      console.log("PASS: the next host ends what a killed host's harness left, the command its shell left included")
    })(),
    (async () => {
      const transport = new HostStdioTransport({ name: "leftover", command: process.execPath, args: [SERVER, log, "listed"], env: process.env })
      const answered = new Promise((done) => { transport.onmessage = done })
      await transport.start()
      await transport.send({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      await answered
      await until("listed: the server's helper starts", () => started("listed").length === 2)
      await transport.close()
      await gone("listed", started("listed").map((each) => each.pid))
      console.log("PASS: a server on Mako's own list ends with its helper, though it ignores its input's end and SIGTERM")
    })(),
    (async () => {
      // An earlier host's harness that is stuck in its own shutdown.
      const dataRoot = join(root, "reaped")
      const left = spawn(process.execPath, [SERVER, log, "reaped", "command"], { detached: true, stdio: "ignore" })
      spawnedHere.push(left)
      await until("reaped: it starts", () => started("reaped").length === 1)
      new ProviderChildren(dataRoot, 9_999_999).track(left, { kind: "test", owner: "reaped" })
      const next = new ProviderChildren(dataRoot)
      const reaped = async () => (await next.reap()).length === 1
      for (const deadline = Date.now() + 10_000; !(await reaped()); await delay(200)) assert.ok(Date.now() < deadline, "the next host finds it")
      await until("reaped: one that ignores SIGTERM is killed", () => !alive(left.pid!), 12_000)
      console.log("PASS: a harness an earlier host left is killed when it ignores SIGTERM")
    })(),
  ])

  {
    // One server for two conversations: each shell carries the server's mark with its conversation's part.
    const shared = join(root, "shared.mjs")
    writeFileSync(shared, `
import { spawn } from "node:child_process"
const [log] = process.argv.slice(2)
for (const part of ["one", "two"])
  spawn("/bin/sh", ["-c", "nohup " + [process.execPath, ${JSON.stringify(SERVER)}, log, "shared-" + part, "command"].map((word) => JSON.stringify(word)).join(" ") + " >/dev/null 2>&1 &"], { detached: true, stdio: "ignore", env: { ...process.env, ${PROVIDER_MARK}: process.env.${PROVIDER_MARK} + "." + part } })
const server = spawn(process.execPath, [${JSON.stringify(SERVER)}, log, "shared-server"], { detached: true, stdio: ["pipe", "ignore", "ignore"] })
process.stdin.on("data", () => server.kill("SIGKILL")).on("end", () => process.exit(0))
`)
    const host = new HostStopping()
    host.groups = new ProviderGroups({ leftMs: 200 })
    const child = host.run(() => spawnProviderProcess(process.execPath, [shared, log], { env: process.env }, { kind: "test", owner: "shared" }))
    spawnedHere.push(child)
    const of = (tag: string) => started(tag).map((each) => each.pid)
    await until("shared: all start", () => of("shared-one").length === 1 && of("shared-two").length === 1 && of("shared-server").length === 2)
    await host.run(() => endProviderPart(child, "one", async () => {
      child.stdin.write("let go of the server\n")
      await until("shared: the server ends", () => !alive(of("shared-server")[0]!))
    }))
    await gone("shared-one", of("shared-one"))
    await gone("shared-server", of("shared-server"))
    assert.ok(of("shared-two").every(alive), "another conversation's command runs on")
    assert.equal(child.exitCode, null, "and so does the server they share")
    await host.run(() => closeProviderProcess(child, "input"))
    await gone("shared-two", of("shared-two"))
    console.log("PASS: a conversation that leaves a shared server takes only its own commands and servers' helpers with it")
  }

  if (process.platform === "darwin") {
    // An editor's command hands its environment, mark and all, to the window macOS opens for the person.
    const app = join(root, "Editor.app/Contents/MacOS/Editor")
    mkdirSync(join(app, ".."), { recursive: true })
    symlinkSync(process.execPath, app)
    const opener = join(root, "opener.mjs")
    writeFileSync(opener, `
import { spawn } from "node:child_process"
const [app, server, log] = process.argv.slice(2)
spawn(process.execPath, ["-e", "require('node:child_process').spawn(process.argv[1], process.argv.slice(2), { detached: true, stdio: 'ignore' }).unref()", app, server, log, "opened", "command"], { stdio: "ignore" })
process.stdin.resume().on("end", () => process.exit(0))
`)
    const host = new HostStopping()
    // Never read while the opener runs, as macOS, and not the harness, starts the window.
    host.groups = new ProviderGroups({ noteAfterMs: 60_000 })
    const child = host.run(() => spawnProviderProcess(process.execPath, [opener, app, SERVER, log], { env: process.env }, { kind: "test", owner: "opened" }))
    spawnedHere.push(child)
    await until("opened: the window opens", () => started("opened").length === 1)
    await delay(300)
    child.kill("SIGKILL")
    await once(child, "close")
    await host.groups.settled()
    const [window] = started("opened")
    assert.ok(alive(window!.pid), "the person's app stays open")
    process.kill(window!.pid, "SIGKILL")
    console.log("PASS: an app opened for the person outlives the harness that opened it")
  }

  assert.ok(alive(bystander.pid!), "a process no harness started was never signalled")

  {
    // The table is read when there is something to see: after a start, and after what a harness reports.
    let reads = 0
    const row: Row = { pid: 100, ppid: 1, pgid: 100, rssKb: 1, startedMs: Date.now(), command: "" }
    const groups = new ProviderGroups({ table: async () => { reads += 1; return [row] }, noteAfterMs: 5, noteEveryMs: 60 })
    groups.note()
    await delay(40)
    assert.equal(reads, 0, "with no harness running a report reads nothing")
    groups.follow(100)
    await delay(150)
    assert.equal(reads, 1, "a harness that starts is read once, and an idle one never again")
    for (let at = 0; at < 50; at += 1) groups.note()
    await delay(200)
    assert.equal(reads, 2, "a burst of reports is one reading")
    const all = await Promise.all([groups.read(), groups.read(), groups.read()])
    assert.equal(all.length, 3)
    assert.ok(reads <= 4, "who asks at once shares a reading")
    console.log("PASS: the process table is read after a start and after reports, never while harnesses are idle")
  }
  assert.ok(parseTable("  1     0     1  100 Sun Dec 21 01:02:03 2026    \n").length === 1, "a table without command lines reads")
} finally {
  for (const child of spawnedHere) if (child.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
  for (const line of readFileSync(log, "utf8").split("\n").filter(Boolean)) {
    const { pid } = Started.parse(JSON.parse(line))
    if (alive(pid)) try { process.kill(pid, "SIGKILL") } catch { /* ended meanwhile */ }
  }
  rmSync(root, { recursive: true, force: true })
}
