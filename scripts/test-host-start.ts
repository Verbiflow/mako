import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { childProcessEnv } from "@mako/host/base/child-environment"
import { MACHINE_RUNTIME_ENV } from "@mako/host/contracts/machine-start"
import { takeHostStart } from "@mako/host/base/host-start"
import { takeResent } from "@mako/host/contracts/live-resend"
import { processHostConfig } from "@mako/host/host-config"
import { encodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { LiveConversations } from "@mako/host/conversations/live-conversations"

/**
 * A host's start on its data root (`takeHostStart`): one past the last, kept on disk before it's used, under the data
 * root's own name, and never read from a clock; a record that can't be read begins again under a new name, which no
 * window orders against the old. Its epoch says both (`LiveConversations.epoch`), and one without a start says neither.
 */
const root = mkdtempSync(join(tmpdir(), "mako-host-start-"))
const HOST_MAIN = join(dirname(fileURLToPath(import.meta.url)), "../packages/host/src/host-main.ts")

/**
 * `host-main` started on a data root of its own as a cloud machine's agent starts it (its channel on fd 3, the runtime
 * in `MACHINE_RUNTIME_ENV`), stopped with everything it started as soon as its start is kept: that record, but its name.
 */
async function startedHostRecord(folder: string): Promise<{ generation: number; runtime?: string }> {
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("MAKO_")))
  Object.assign(env, { HOME: join(folder, "home"), MAKO_DATA_ROOT: join(folder, "data"), MAKO_WEB_SOCKET: join(folder, "run", "host.sock"), MAKO_TELEMETRY: "off", MAKO_MACHINE_AGENT_FD: "3", [MACHINE_RUNTIME_ENV]: "m-1.g2" })
  const host = spawn(process.execPath, [...process.execArgv, HOST_MAIN], { env, stdio: ["ignore", "ignore", "pipe", "pipe"], detached: true })
  let said = ""
  host.stderr!.on("data", (chunk: Buffer) => (said += chunk))
  const record = join(folder, "data", "host-start.json")
  try {
    for (const deadline = Date.now() + 60_000; !existsSync(record); await new Promise((resolve) => setTimeout(resolve, 20)))
      if (host.exitCode !== null || Date.now() > deadline) assert.fail(`host-main kept no start (exit ${host.exitCode}): ${said}`)
    const { generation, runtime } = JSON.parse(readFileSync(record, "utf8"))
    return { generation, ...(runtime && { runtime }) }
  } finally {
    stopGroup(host.pid!)
  }
}

/** Stops a process group: a host and anything it began. */
function stopGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL")
  } catch (error) {
    // Nothing of it left to stop: it had ended, with all it began.
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
  }
}

/** A host's start on `dataRoot`, as one started as `machineRuntime` (none: a host no machine agent started). */
const take = (dataRoot: string, machineRuntime?: string) => takeHostStart({ environment: { dataRoot }, machineRuntime })
try {
  const first = take(root)
  assert.equal(first.generation, 1, "a data root's first start")
  assert.match(first.root, /^[A-Za-z0-9_-]{8,16}$/)
  const second = take(root)
  assert.deepEqual(second, { generation: 2, root: first.root }, "the next is one past it, on the same data root")
  assert.deepEqual(JSON.parse(readFileSync(join(root, "host-start.json"), "utf8")), second, "kept before it's used")
  assert.equal(existsSync(join(root, "host-start.json.next")), false, "written whole, then put in place")
  writeFileSync(join(root, "host-start.json"), "{ not json")
  const lost = take(root)
  assert.equal(lost.generation, 1, "a record that can't be read begins again")
  assert.notEqual(lost.root, first.root, "under a new name, so no window orders it against the old")
  assert.equal(take(root).generation, 2)

  const epochOf = (start?: { generation: number; root: string }) =>
    // SAFETY: only the epoch is read, which the constructor makes before anything else it holds is used.
    new LiveConversations({ root: join(root, "journals"), ...(start && { start }) } as never).epoch
  const epoch = epochOf({ generation: 7, root: first.root })
  assert.match(epoch, new RegExp(`^g7\\.${first.root}\\.[A-Za-z0-9_-]{8}$`), "an epoch says its start's generation and data root")
  assert.notEqual(epochOf({ generation: 7, root: first.root }), epoch, "and is its own")
  assert.match(epochOf(), /^[A-Za-z0-9_-]{12}$/, "one with no start says neither, as a build before them")

  // A cloud machine's host, started as its machine runtime (`<machine>.g<generation>`): its starts go on under one
  // name while it's that runtime, and its name is its own.
  const machine = join(root, "machine")
  mkdirSync(machine)
  const booted = take(machine, "m-1.g1")
  const again = take(machine, "m-1.g1")

  // F7: the machine's disk is saved; it starts its host again and takes a message; then it's lost, and the save is
  // restored onto a new generation (and forked onto another machine) whose kernel the agent couldn't reseed, so every
  // bit the restored host draws is one the lost host drew. Neither may present the lost host's epoch, and so neither
  // may take the lost host's resend as its own: it has no receipt of the first.
  const saved = join(root, "saved")
  cpSync(machine, saved, { recursive: true })
  const draw = crypto.randomBytes
  crypto.randomBytes = (size: number) => Buffer.alloc(size, 7)
  syncBuiltinESMExports()
  try {
    const lost = epochOf(take(machine, "m-1.g1"))
    const id = "conversation-1"
    const carried = [id, "request-1", "hello"].map((value) => ({ kind: "value" as const, value }))
    const taken: string[] = []
    const call = (process: string) => async (args: unknown[]) => {
      taken.push(process)
      return encodeRuntimeValue({ requestId: args[1] })
    }
    assert.deepEqual(await takeResent(lost, id, lost, carried, call("lost"), () => true), { kind: "taken", value: { requestId: "request-1" } }, "the host the first went to takes its resend")
    const copies: string[] = []
    for (const [name, runtime] of [["restored", "m-1.g2"], ["forked", "m-2.g1"]] as const) {
      const copy = join(root, name)
      cpSync(saved, copy, { recursive: true })
      const start = take(copy, runtime)
      const epoch = epochOf(start)
      assert.notEqual(start.root, booted.root, `the ${name} machine's start isn't under the lost one's name`)
      assert.notEqual(epoch, lost, `the ${name} machine presents an epoch of its own, however alike its randomness`)
      assert.deepEqual(await takeResent(epoch, id, lost, carried, call(name), () => false), { kind: "unproven" }, `the ${name} machine doesn't take the lost host's resend as its own`)
      copies.push(epoch)
    }
    // Two copies of one save, each another runtime: their names are made from their runtimes, so they differ too, and a
    // conversation moved between them is never taken by one for the other's.
    assert.notEqual(copies[0], copies[1], "the restored and the forked machine present epochs of their own, however alike their randomness")
    assert.deepEqual(taken, ["lost"], "only the host the first went to ran the resend")
  } finally {
    crypto.randomBytes = draw
    syncBuiltinESMExports()
  }
  assert.equal(booted.generation, 1)
  assert.match(booted.root, /^[A-Za-z0-9_-]{16}$/)
  assert.deepEqual(again, { generation: 2, root: booted.root, runtime: "m-1.g1" }, "the same runtime's next start, under the same name")
  writeFileSync(join(machine, "host-start.json"), "{ not json")
  const relost = take(machine, "m-1.g1")
  assert.equal(relost.generation, 1, "a lost record on the same runtime begins again")
  assert.notEqual(relost.root, booted.root, "under a new name, drawn afresh: no window orders its first start against the old one's")
  const unbooted = join(root, "unbooted")
  mkdirSync(unbooted)
  const image = take(unbooted)
  assert.notEqual(take(unbooted, "m-1.g1").root, image.root, "a host started before its machine was booted names no runtime: the booted one's start is under a new name")
  // The runtime is what the machine's agent starts its host with; only a host started by one takes it.
  const launched = { HOME: "/Users/someone", MAKO_WEB_SOCKET: join(root, "host.sock"), MAKO_DATA_ROOT: join(root, "data"), MAKO_PROD: "1", MAKO_MACHINE_RUNTIME_ID: "m-1.g2" }
  const runtimeOf = (env: NodeJS.ProcessEnv) => {
    const config = processHostConfig(env)
    assert.ok(!("refused" in config), JSON.stringify(config))
    return config.machineRuntime
  }
  assert.equal(runtimeOf({ ...launched, MAKO_MACHINE_AGENT_FD: "3" }), "m-1.g2", "a cloud machine's host starts as its runtime")
  assert.equal(runtimeOf(launched), undefined, "a host no machine agent started has no machine runtime")
  assert.equal(runtimeOf({ ...launched, MAKO_MACHINE_AGENT_FD: "3", MAKO_MACHINE_RUNTIME_ID: "" }), undefined, "an unbooted machine's host names none")
  // host-main takes its start from its whole configuration, so a cloud machine's host can't start without its runtime.
  const configured = processHostConfig({ ...launched, MAKO_MACHINE_AGENT_FD: "3" })
  assert.ok(!("refused" in configured), JSON.stringify(configured))
  mkdirSync(configured.environment.dataRoot, { recursive: true })
  assert.equal(takeHostStart(configured).runtime, "m-1.g2", "a cloud machine's host's start is its runtime's")
  assert.equal(childProcessEnv({ MAKO_MACHINE_RUNTIME_ID: "m-1.g2", MAKO_MACHINE_AGENT_FD: "3", KEPT: "1" }).MAKO_MACHINE_RUNTIME_ID, undefined, "a harness the host starts never inherits its runtime")
  // And host-main itself, started as a cloud machine's agent starts it: what it keeps on its data root is its runtime's.
  assert.deepEqual(await startedHostRecord(join(root, "started")), { generation: 1, runtime: "m-1.g2" }, "the host a machine's agent starts takes its start as its runtime")
  console.log("Host start: one past the last on its data root, kept before it's used, begun again under a new name when lost or on another machine runtime, and said in every epoch")
} finally {
  rmSync(root, { recursive: true, force: true })
}
