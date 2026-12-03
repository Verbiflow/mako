import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import { CommandGroups } from "@mako/host/base/command-groups"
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
