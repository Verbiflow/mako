import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { CommandGroupLedger, CommandGroups, endLeftCommandGroups } from "@mako/host/base/command-groups"
import type { Row } from "@mako/host/base/process-table"

function row(pid: number, ppid: number, pgid: number, startedMs: number, command = "sleep 300"): Row {
  return { pid, ppid, pgid, rssKb: 1, startedMs, command }
}

{
  // The agent (100, its own group) and its worker (101) share a group; the worker's two commands lead their own.
  let rows = [row(100, 1, 100, 1_000, "agy acp"), row(101, 100, 100, 1_100, "agy acp --worker"), row(200, 101, 200, 2_000), row(201, 200, 200, 2_100), row(300, 101, 300, 3_000)]
  const signals: string[] = []
  const groups = new CommandGroups(100, { table: async () => rows, kill: (target, signal) => {
    signals.push(`${target}:${signal}`)
    if (signal === "SIGTERM" && target === -200) rows = rows.filter((entry) => entry.pgid !== 200)
  }, graceMs: 50 })
  await groups.read()
  assert.equal(groups.size, 2, "each command's own group is noted; the agent's own group is not")
  // The agent dies: its worker goes, the commands are reparented to init. One command's pid is reused by another program.
  rows = [row(200, 1, 200, 2_000), row(201, 200, 200, 2_100), row(300, 1, 300, 9_000, "someone else")]
  assert.deepEqual(await groups.end(), [200])
  assert.deepEqual(signals, ["-200:SIGTERM"], "only the group that still holds a member it noted is signalled, and it ended on SIGTERM")
  assert.deepEqual(await groups.end(), [], "ending twice does nothing")
  console.log("PASS: the groups an agent's commands lead are ended when it exits; a reused pid is left alone")
}

{
  let rows = [row(100, 1, 100, 1_000, "agy acp"), row(200, 100, 200, 2_000)]
  const signals: string[] = []
  const groups = new CommandGroups(100, { table: async () => rows, kill: (target, signal) => signals.push(`${target}:${signal}`), graceMs: 50 })
  await groups.read()
  // The command ended by itself; a later reading forgets its group.
  rows = [row(100, 1, 100, 1_000, "agy acp")]
  await groups.read()
  assert.equal(groups.size, 0)
  // A different process now holds the agent's pid: what it runs is not the agent's.
  rows = [row(100, 1, 100, 5_000, "another program"), row(400, 100, 400, 6_000)]
  await groups.read()
  assert.equal(groups.size, 0, "a pid that names another process since is not read as the agent")
  assert.deepEqual(await groups.end(), [])
  assert.deepEqual(signals, [])
  console.log("PASS: a group that ended is forgotten, and nothing is noted under a pid the agent no longer holds")
}

{
  // One that ignores SIGTERM gets SIGKILL after the grace.
  let rows = [row(100, 1, 100, 1_000, "agy acp"), row(200, 100, 200, 2_000)]
  const signals: string[] = []
  const groups = new CommandGroups(100, { table: async () => rows, kill: (target, signal) => {
    signals.push(`${target}:${signal}`)
    if (signal === "SIGKILL") rows = []
  }, graceMs: 50 })
  await groups.read()
  rows = [row(200, 1, 200, 2_000)]
  assert.deepEqual(await groups.end(), [200])
  assert.deepEqual(signals, ["-200:SIGTERM", "-200:SIGKILL"])
  console.log("PASS: a command that outlives SIGTERM is killed")
}

{
  // Stop: agy killed a cancelled workflow's script (500), whose command (501, and its child 502) now runs under init in
  // agy's group. Its worker (101) and what the worker runs (103) are still agy's; 600 is someone else's.
  let rows = [row(100, 1, 100, 1_000, "agy acp"), row(101, 100, 100, 1_100, "agy acp --worker"), row(103, 101, 100, 1_200, "mcp server"),
    row(501, 1, 100, 2_000, "sleep 3101"), row(502, 501, 100, 2_100, "sleep 3102"), row(600, 1, 600, 500, "launchd job")]
  const signals: string[] = []
  const groups = new CommandGroups(100, { table: async () => rows, kill: (target, signal) => {
    signals.push(`${target}:${signal}`)
    rows = rows.filter((entry) => entry.pid !== target)
  }, graceMs: 50, settleMs: 0 })
  assert.deepEqual((await groups.endOrphans()).sort(), [501, 502])
  assert.deepEqual(signals.sort(), ["501:SIGTERM", "502:SIGTERM"], "only what agy no longer holds in its group is ended")
  console.log("PASS: Stop ends what the agent ran in its own group and no longer holds")
}

const scratch = await mkdtemp(join(tmpdir(), "mako-command-groups-"))
const kept = (root: string) => readdir(join(root, "runtime", "command-groups")).catch(() => [])
const settled = () => delay(50)

{
  // What is noted is kept in the data root as it changes, and removed once the provider's exit ended it.
  const root = join(scratch, "kept")
  const ledger = new CommandGroupLedger(root)
  let rows = [row(100, 1, 100, 1_000, "agy acp"), row(101, 100, 100, 1_100, "agy acp --worker"), row(200, 101, 200, 2_000)]
  const groups = new CommandGroups(100, { table: async () => rows, kill: () => { rows = [] }, graceMs: 50, ledger })
  await groups.read()
  await settled()
  assert.deepEqual(await kept(root), ["100-1000.json"], "the provider's record is named by its pid and start")
  const record = JSON.parse(await readFile(join(root, "runtime", "command-groups", "100-1000.json"), "utf8"))
  assert.deepEqual(record, { host: process.pid, leader: { pid: 100, startedMs: 1_000 }, groups: [{ pgid: 200, members: ["200:2000"] }, { pgid: 100, members: ["101:1100"] }] }, "and what it holds in its own group, which nothing ends once the host is gone")
  rows = [row(200, 1, 200, 2_000)]
  assert.deepEqual(await groups.end(), [200])
  assert.deepEqual(await kept(root), [], "ended, its record goes")
  console.log("PASS: the noted groups are kept in the data root while the provider runs, and forgotten once its exit ended them")
}

{
  // A host killed before it heard its providers exit: the next one ends what they left, once each is gone.
  const root = join(scratch, "left")
  const folder = join(root, "runtime", "command-groups")
  await mkdir(folder, { recursive: true })
  interface Kept { host: number; leader: { pid: number; startedMs: number }; groups: Array<{ pgid: number; members: string[] }> }
  const write = (name: string, record: Kept) => writeFile(join(folder, name), JSON.stringify(record))
  // Provider 100 is gone; of its groups, 200 still holds its noted member, 300's pid now runs something else.
  await write("100-1000.json", { host: 1, leader: { pid: 100, startedMs: 1_000 }, groups: [{ pgid: 200, members: ["200:2000"] }, { pgid: 300, members: ["300:3000"] }] })
  // Provider 110 still runs (an earlier host's agent the reap signalled, not gone yet): its group waits.
  await write("110-1100.json", { host: 1, leader: { pid: 110, startedMs: 1_100 }, groups: [{ pgid: 210, members: ["210:2100"] }] })
  // Provider 120's pid is someone else's now: it's gone, and its group's member too.
  await write("120-1200.json", { host: 1, leader: { pid: 120, startedMs: 1_200 }, groups: [{ pgid: 220, members: ["220:2200"] }] })
  // A record cut short as it was written, and one of this host's own.
  await writeFile(join(folder, "130-1300.json"), "{\"host\":")
  await write("140-1400.json", { host: 42, leader: { pid: 140, startedMs: 1_400 }, groups: [{ pgid: 240, members: ["240:2400"] }] })
  let rows = [row(200, 1, 200, 2_000), row(300, 1, 300, 9_000, "someone else"), row(110, 1, 110, 1_100, "agy acp"), row(210, 1, 210, 2_100),
    row(120, 1, 120, 9_100, "someone else"), row(240, 1, 240, 2_400)]
  const signals: string[] = []
  const ledger = new CommandGroupLedger(root, { host: 42, graceMs: 50, table: async () => rows, kill: (target, signal) => {
    signals.push(`${target}:${signal}`)
    rows = rows.filter((entry) => entry.pgid !== -target)
  } })
  assert.deepEqual(await ledger.sweep(), { ended: [200], left: 1 })
  assert.deepEqual(signals, ["-200:SIGTERM"], "only a gone provider's group that still holds its noted member is signalled")
  assert.deepEqual((await kept(root)).sort(), ["110-1100.json", "140-1400.json"], "a running provider's record stays, as does this host's own")
  // The earlier agent goes: the next look ends its group.
  rows = rows.filter((entry) => entry.pid !== 110)
  assert.deepEqual(await ledger.sweep(), { ended: [210], left: 0 })
  assert.deepEqual((await kept(root)).sort(), ["140-1400.json"], "and forgets it; this host's own is never an earlier host's")
  assert.deepEqual(signals, ["-200:SIGTERM", "-210:SIGTERM"])
  console.log("PASS: the next host ends what a gone provider's commands left, waits on one still running, and never signals a reused pid")
}

{
  // At a host's start the job looks once at once, and again while a kept provider runs, then stops.
  const root = join(scratch, "job")
  const folder = join(root, "runtime", "command-groups")
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, "110-1100.json"), JSON.stringify({ host: 1, leader: { pid: 110, startedMs: 1_100 }, groups: [{ pgid: 210, members: ["210:2100"] }] }))
  let rows = [row(110, 1, 110, 1_100, "agy acp"), row(210, 1, 210, 2_100)]
  const ledger = new CommandGroupLedger(root, { host: 42, graceMs: 50, table: async () => rows, kill: (target) => { rows = rows.filter((entry) => entry.pgid !== -target) } })
  const runs: Array<() => Promise<void>> = []
  let cancelled = 0
  endLeftCommandGroups(ledger, { every: (_name, _everyMs, run, options) => {
    assert.equal(options?.firstAfterMs, 0, "the first look is at the host's start")
    runs.push(async () => { await run() })
    return () => { cancelled += 1 }
  } })
  await runs[0]!()
  assert.equal(cancelled, 0, "a kept provider still runs: it looks again")
  rows = [row(210, 1, 210, 2_100)]
  await runs[0]!()
  assert.equal(cancelled, 1, "nothing left: the job ends")
  assert.deepEqual(rows, [])
  console.log("PASS: a host looks at what earlier hosts left as it starts, and again only while one of their providers still runs")
}

if (process.platform !== "win32") {
  // A host killed with its agent: the agent's daemon command runs on under init, and the next host ends it.
  const root = join(scratch, "killed")
  const leader = spawn(process.execPath, ["-e", `
    const { spawn } = require("node:child_process")
    const command = spawn("sleep", ["300"], { detached: true, stdio: "ignore" })
    console.log(command.pid)
    setInterval(() => {}, 1000)
  `], { detached: true, stdio: ["ignore", "pipe", "inherit"] })
  const [line] = await once(leader.stdout!, "data")
  const command = Number(String(line).trim())
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  const groups = new CommandGroups(leader.pid!, { ledger: new CommandGroupLedger(root) })
  await groups.read()
  await settled()
  const [name] = await kept(root)
  assert.ok(name?.startsWith(`${leader.pid}-`), "the agent's groups are kept under its pid and start")
  // The host dies: nothing hears the agent's exit, and `end` never runs.
  process.kill(leader.pid!, "SIGKILL")
  await once(leader, "exit")
  await delay(100)
  assert.ok(alive(command), "the command outlives its agent")
  // The next host on the same data root.
  const next = new CommandGroupLedger(root, { host: process.pid + 1, graceMs: 1_000 })
  assert.deepEqual(await next.sweep(), { ended: [command], left: 0 })
  for (let waited = 0; alive(command) && waited < 3_000; waited += 20) await delay(20)
  assert.equal(alive(command), false, "the next host ended it")
  assert.deepEqual(await kept(root), [], "and forgot it")
  console.log("PASS: a command an agent left when its host died is ended by the next host on the same data root")
}

await rm(scratch, { recursive: true, force: true })
assert.equal(existsSync(scratch), false)

if (process.platform !== "win32") {
  // The real thing: a process in a group of its own starts a command in another, as agy's worker does, and is killed.
  const leader = spawn(process.execPath, ["-e", `
    const { spawn } = require("node:child_process")
    const command = spawn("sleep", ["300"], { detached: true, stdio: "ignore" })
    console.log(command.pid)
    setInterval(() => {}, 1000)
  `], { detached: true, stdio: ["ignore", "pipe", "inherit"] })
  const [line] = await once(leader.stdout!, "data")
  const command = Number(String(line).trim())
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  assert.ok(alive(command))
  const groups = new CommandGroups(leader.pid!, { graceMs: 1_000 })
  await groups.read()
  assert.equal(groups.size, 1, "the command's own group is noted")
  process.kill(leader.pid!, "SIGKILL")
  await once(leader, "exit")
  await delay(100)
  assert.ok(alive(command), "the command outlives its parent, as an agy daemon command does")
  assert.deepEqual(await groups.end(), [command])
  for (let waited = 0; alive(command) && waited < 3_000; waited += 20) await delay(20)
  assert.equal(alive(command), false, "the command ended with its parent")
  console.log("PASS: a command in a group of its own ends once the process that started it is killed")
}
