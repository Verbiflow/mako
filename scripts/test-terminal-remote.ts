import assert from "node:assert/strict"
import { z } from "zod"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { access, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { GATEWAY_REFUSED } from "@mako/host/contracts/host-operations"
import { decodeRuntimeValue, encodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { TERMINAL_NOT_ON_MACHINE, type TerminalEvent, type TerminalSession, type TerminalSnapshot } from "@mako/host/contracts/terminal"
import { terminalEndpoint } from "@mako/host/terminals/client"
import { TerminalClients } from "@mako/host/terminals/clients"
import { declareTerminalMethods } from "@mako/host/terminals/index"
import { RemoteTerminals, parseRemoteTerminalId } from "@mako/host/workspaces/remote-terminals"
import { HostMethods } from "@mako/host/transport/methods"
import { loginShell, terminalShell } from "@mako/host/terminals/shell"
import { pullSetupReason } from "@mako/host/contracts/git-actions"
import { userInfo } from "node:os"
import { ElsewhereBoards, type ElsewhereFolder } from "@mako/host/workspaces/elsewhere"

/**
 * A cloud Thread's shell, end to end on the real terminal daemon: a "machine" host answering through the gateway's
 * door (a `gateway:` caller), and this Mac's `RemoteTerminals` reading it as a window's shell. Covers the shell's ID
 * naming its conversation, output read and sent on to the window in order, a sleeping machine (reads stop without
 * waking it; typing wakes it and the output made meanwhile arrives), a machine from before shells there, the work a
 * shell in use is to a machine, and a Mac host refusing another device's shell.
 */

const root = await mkdtemp(join(tmpdir(), "mako-terminal-remote-"))
const stateDir = join(root, "state")
const entry = resolve("packages/host/dist/terminals/daemon.js")
const endpoint = terminalEndpoint(stateDir)
const daemon = spawn(process.execPath, [entry, "--endpoint", endpoint, "--state-dir", stateDir, "--build", "fixture-remote"], { stdio: "ignore" })
for (let attempt = 0; ; attempt++) {
  try {
    await access(endpoint)
    break
  } catch {
    if (attempt > 100 || daemon.exitCode !== null) throw new Error("The terminal daemon didn't start")
    await new Promise((done) => setTimeout(done, 20))
  }
}

const conversation = "3f6c2a1e-8b4d-4c7a-9e21-5d0b7f9a6c13"
const caller = "gateway:desktop:device-1"
const machineTerminals = new TerminalClients(entry, stateDir, () => {})
const hostTable = (cloudMachine: boolean) => {
  const table = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork, cloudMachine })
  declareTerminalMethods(table, machineTerminals)
  return table
}
const machine = hostTable(true)

/** The machine as the conversation's route reaches it: asleep, a passive read is refused unrun; any other call wakes it. */
let asleep = false
let wakes = 0
let older = false
const folder: ElsewhereFolder = {
  conversation,
  where: "a cloud machine",
  async call(channel, args, how) {
    if (older) throw new Error("This host has no such call")
    if (asleep) {
      if (how?.passive) throw new Error("Its machine is asleep; a window's look doesn't wake it")
      asleep = false
      wakes++
    }
    return { value: await machine.invoke(channel, [...args], caller) }
  },
}

const events: TerminalEvent[] = []
const remote = new RemoteTerminals({ folder: async (asked) => (asked === conversation ? folder : undefined), emit: (event, owner) => owner === "window-1" && events.push(event) })
const ask = async <Answer>(channel: string, ...args: unknown[]): Promise<Answer> => {
  const answered = await remote.call(channel, args, "window-1")
  assert.ok(answered, `${channel} is a cloud shell's`)
  // SAFETY: each call's answer is the shape its caller names: the host encoded that call's own return value.
  return decodeRuntimeValue(answered.value) as Answer
}
const shown = () => events.flatMap((event) => (event.type === "output" ? [event.data] : [])).join("")
async function until(what: string, check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (check()) return
    await new Promise((done) => setTimeout(done, 25))
  }
  throw new Error(`Timed out waiting for ${what}; the window saw: ${JSON.stringify(shown().slice(-400))}`)
}

try {
  // 0. A host started without `$SHELL` (a cloud machine's) opens the user's login shell from the system's user database.
  assert.equal(loginShell({ SHELL: "/bin/fish" }), "/bin/fish")
  assert.equal(loginShell({}), userInfo().shell || "/bin/sh", "the user database's shell, not /bin/sh by default")
  if (process.platform !== "win32") assert.equal(terminalShell({}).file, loginShell({}))
  // And a cloud machine's missing GitHub access is said with what fixes it from the desk, never `gh auth login`.
  const cloudReason = pullSetupReason({ installed: true, authenticated: false, cloud: true, repo: "acme/shop" })
  assert.match(cloudReason ?? "", /Give Mako's GitHub App access to acme\/shop, or use your GitHub sign-in/)
  assert.doesNotMatch(cloudReason ?? "", /gh auth login/)

  // 1. A shell made for a cloud conversation runs on its machine, known here by an ID naming the conversation; this
  //    Mac's own calls aren't its to answer.
  assert.equal(await remote.call("mako:terminal-create", [{ cwd: root, cols: 80, rows: 24 }], "window-1"), undefined, "a shell of this Mac's is the daemon's")
  const session = await ask<TerminalSession>("mako:terminal-create", { cwd: root, cols: 80, rows: 24, conversation })
  assert.equal(session.conversation, conversation)
  assert.equal(parseRemoteTerminalId(session.id)?.conversation, conversation)
  assert.equal(await remote.call("mako:terminal-attach", ["local-shell"], "window-1"), undefined)
  assert.deepEqual((await remote.list()).map((each) => each.id), [session.id])

  // 2. Attached, its output reaches the window in order, as a local shell's would.
  const snapshot = await ask<TerminalSnapshot>("mako:terminal-attach", session.id)
  assert.equal(snapshot.session.id, session.id)
  await ask("mako:terminal-write", session.id, "echo remote-one-$((40+2))\r")
  await until("the first command's output", () => shown().includes("remote-one-42"))
  const sequences = events.flatMap((event) => (event.type === "output" ? [event.sequence] : []))
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b), "output arrives in order")
  assert.ok(events.every((event) => event.type !== "output" || event.sessionId === session.id))
  assert.equal(machineTerminals.reads.work()?.title, "A shell in use", "a shell in use is a machine's work")

  // 2b. A command running silently in it is the machine's work too, named, and its tab hears what runs.
  machineTerminals.reads.watchForeground()
  await ask("mako:terminal-write", session.id, "sleep 30\r")
  await until("the running command as the machine's work", () => machineTerminals.reads.work()?.title === "Running sleep in a shell")
  await until("the tab hearing what runs", () => events.some((event) => event.type === "status" && event.session.foreground === "sleep"))
  await ask("mako:terminal-write", session.id, "\u0003")

  // 2c. This Mac's host restarted: a new one finds the shell still running on the machine, listed for the Thread in front
  //     and handed back for a new shell at its folder, rather than leaving it unseen beside a new one.
  const again = new RemoteTerminals({ folder: async (asked) => (asked === conversation ? folder : undefined), emit: () => {} })
  assert.deepEqual((await again.list(conversation)).map((each) => each.id), [session.id], "its running shell is listed again")
  const restarted = new RemoteTerminals({ folder: async (asked) => (asked === conversation ? folder : undefined), emit: () => {} })
  const handed = await restarted.call("mako:terminal-create", [{ cwd: root, cols: 80, rows: 24, conversation }], "window-2")
  assert.ok(handed, "a cloud shell's create is answered there")
  assert.equal(z.object({ id: z.string() }).parse(decodeRuntimeValue(handed.value)).id, session.id, "a new shell at its folder is the one still running")

  // 3. The machine sleeps: reads stop, none of them wakes it. Typing wakes it, and what the shell wrote meanwhile comes.
  asleep = true
  await new Promise((done) => setTimeout(done, 9_000))
  assert.equal(wakes, 0, "a read never wakes a sleeping machine")
  await ask("mako:terminal-write", session.id, "echo remote-two-$((50+1))\r")
  assert.equal(wakes, 1, "typing wakes it")
  await until("output after the wake", () => shown().includes("remote-two-51"))

  // 4. A machine on a Mako from before shells there says so, in the words the Terminal panel shows beside Bring back.
  older = true
  await assert.rejects(ask("mako:terminal-create", { cwd: root, cols: 80, rows: 24, conversation }), (error: Error) => error.message === TERMINAL_NOT_ON_MACHINE)
  older = false

  // 5. Closed, it's gone from the list and from the machine.
  await ask("mako:terminal-kill", session.id)
  assert.deepEqual(await remote.list(), [])

  // 6. A Mac's host answers no other device's shell or pull request through the gateway; a machine's does.
  const mac = hostTable(false)
  await assert.rejects(mac.invoke("mako:terminal-list", [], caller), (error: Error) => error.message === GATEWAY_REFUSED)
  await assert.rejects(mac.invoke("mako:create-pull", [{ title: "t", body: "" }], caller), (error: Error) => error.message === GATEWAY_REFUSED)
  assert.ok(Array.isArray(decodeRuntimeValue(await machine.invoke("mako:terminal-list", [], caller))))
  // 7. A pull request opened from a cloud folder's board is read on its machine when that board named its repository.
  const boards = new ElsewhereBoards()
  assert.equal(boards.opens([{ repository: "Acme/Shop", number: 12 }], root), false, "nothing is routed before the board was read there")
  boards.heard(root, encodeRuntimeValue({ repositories: { "acme/shop": {} }, pulls: [] }))
  assert.equal(boards.opens([{ repository: "Acme/Shop", number: 12 }], root), true)
  assert.equal(boards.opens([{ repository: "acme/other", number: 3 }], root), false, "another repository's stays this Mac's")
  console.log("terminal remote: ok")
} finally {
  machineTerminals.dispose()
  // The daemon saves its shells' state into the folder as it stops, and ends its shells with it: the folder goes only
  // once it has exited, or a write in flight meets the removal (ENOTEMPTY).
  const exited = daemon.exitCode === null ? once(daemon, "exit") : Promise.resolve()
  daemon.kill()
  await exited
  await rm(root, { recursive: true, force: true })
}
