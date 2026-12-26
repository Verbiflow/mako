import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { requireRealModels } from "./lib/real-models.mjs"

// Refused before Mako's driver and stores load: refused after them (some 800 modules compiled), a child now and then
// stuck as it ended, on a busy runner, and the gate waited on it (`test-live-provider-test`, 2026-12-04).
requireRealModels("OpenCode relocate", "prompts to OpenCode Zen's hosted free models")
const { createOpenCodeDriver } = await import("@mako/host/harnesses/opencode/live-driver")
const { OpenCodeServers } = await import("@mako/host/harnesses/opencode/servers")
const { emitOpenCodeSession } = await import("./fixtures/opencode-session-emitter.ts")
const { OpenCodeProvider } = await import("../packages/sessions/src/providers/opencode.ts")
const { assertSeedHolds, seeded, seedThread } = await import("./lib/seed-readback.ts")
const { accessModeId } = await import("@mako/host/contracts/access")
const { admitted } = await import("./fixtures/admitted-start.ts")
const { NativeStores } = await import("@mako/sessions/read-only-sqlite")
const { openCodeFreeModels } = await import("./opencode-free-models.ts")

const nativeStores = new NativeStores(false)

// An OpenCode session going on in another folder, as a Thread's move into its
// worktree needs: real OpenCode v2 through Mako's driver, in disposable
// stores, with the free hosted model. A session made in one folder resumes in
// another under the same ID, remembers its turns, and runs its tools there.
// Forked into a third folder, as a move into a Thread's worktree makes, the
// fork is moved there too (`session.move`), and remembers and runs there.
const servers = new OpenCodeServers()
const executable = process.env.OPENCODE_BIN_PATH ?? join(homedir(), ".opencode/bin/opencode2")
if (!existsSync(executable)) {
  console.log(`opencode relocate: skipped, OpenCode v2 is not at ${executable}`)
  process.exit(0)
}
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-opencode-relocate-")))
const env: NodeJS.ProcessEnv = { ...process.env, OPENCODE_BIN_PATH: executable, OPENCODE_CONFIG_CONTENT: "{}" }
for (const name of ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "OPENCODE_CONFIG_DIR"]) {
  env[name] = join(root, name)
  await mkdir(env[name]!, { recursive: true })
}
const { first: model } = await openCodeFreeModels(executable, env, root)
const main = join(root, "main")
const worktree = join(root, "worktree")
const elsewhere = join(root, "elsewhere")
await mkdir(main)
await mkdir(worktree)
await mkdir(elsewhere)
const driver = createOpenCodeDriver({ stores: nativeStores, servers, approvalRoot: async () => join(root, "approvals") })

function conversation() {
  const id = randomUUID()
  const events: LiveDriverEvent[] = []
  const state = (): LiveSessionState => {
    const last = events.findLast(event => event.type === "live-session")
    assert.ok(last && last.type === "live-session")
    return last.session
  }
  return { id, events, state, emit: (event: LiveDriverEvent) => { events.push(event) } }
}

async function turn(chat: ReturnType<typeof conversation>, text: string) {
  const from = chat.events.length
  await driver.prompt(chat.id, text, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
  const deadline = Date.now() + 180_000
  while (!(chat.state().status !== "running" && chat.events.slice(from).some(event => event.type === "live-session" && event.session.status === "running"))) {
    if (Date.now() > deadline) throw new Error(`Timed out on ${JSON.stringify(text)}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const updates = chat.events.slice(from).flatMap(event => event.type === "live-update" ? [event.update] : event.type === "live-updates" ? event.updates : [])
  return {
    state: chat.state(),
    prose: updates.flatMap(update => update.kind === "text" ? [update.text] : []).join(""),
    output: JSON.stringify(updates.filter(update => update.kind === "tool-update")),
  }
}

const word = `heron${Date.now() % 10_000}`
const chats: string[] = []
try {
  const first = conversation()
  chats.push(first.id)
  const opened = await driver.start(main, admitted("opencode", { conversationId: first.id, emit: first.emit, tuning: { model }, title: "Relocate", modeId: accessModeId("full") }, { env }))
  const told = await turn(first, `Remember this word: ${word}. Reply with exactly: noted`)
  assert.equal(told.state.lastStop, "end_turn", told.state.error)
  await driver.close(first.id)

  const moved = conversation()
  chats.push(moved.id)
  const again = await driver.start(worktree, admitted("opencode", {
    conversationId: moved.id, emit: moved.emit, tuning: { model }, title: "Relocate", modeId: accessModeId("full"),
    resume: opened.nativeId!, threadPath: opened.nativePath!,
  }, { env }))
  assert.equal(again.nativeId, opened.nativeId, "the same native session goes on")
  const recall = await turn(moved, "Use the bash tool to run exactly: pwd\nThen reply with the word I asked you to remember, and nothing else.")
  assert.equal(recall.state.lastStop, "end_turn", recall.state.error)
  assert.match(recall.prose, new RegExp(word), "it remembers its turns from the first folder")
  assert.ok(recall.output.includes(worktree), `its tools run in the new folder: ${recall.output.slice(0, 600)}`)
  assert.ok(!recall.output.includes(`${main}\\n`) && !recall.output.includes(`"${main}"`), "not in the old one")
  const runId = moved.events.findLast((event) => event.type === "live-session" && event.session.nativeRunId)
  assert.ok(runId?.type === "live-session" && runId.session.nativeRunId, "the turn reported its native run")
  await driver.close(moved.id)

  const fork = conversation()
  chats.push(fork.id)
  const forked = await driver.start(elsewhere, admitted("opencode", {
    conversationId: fork.id, emit: fork.emit, tuning: { model }, title: "Relocate", modeId: accessModeId("full"),
    fork: { nativeId: opened.nativeId!, runId: runId.session.nativeRunId },
  }, { env }))
  assert.notEqual(forked.nativeId, opened.nativeId, "the fork is a session of its own")
  const forkRecall = await turn(fork, "Use the bash tool to run exactly: pwd\nThen reply with the word I asked you to remember, and nothing else.")
  assert.equal(forkRecall.state.lastStop, "end_turn", forkRecall.state.error)
  assert.match(forkRecall.prose, new RegExp(word), "the fork remembers the source's turns")
  assert.ok(forkRecall.output.includes(elsewhere), `the fork's tools run in its folder: ${forkRecall.output.slice(0, 600)}`)
  await driver.close(fork.id)
  const forkRecord = await new OpenCodeProvider(nativeStores, env.HOME, env).read(forked.nativePath!)
  assert.equal(forkRecord?.ref.cwd, elsewhere, "OpenCode keeps the fork under its own folder, not its source's")

  // A session Mako imported to start a fork on OpenCode: resumed and answered in, it still begins with what Mako wrote.
  const thread = seedThread(main)
  const emitted = await emitOpenCodeSession(nativeStores, thread, env)
  const opencode = new OpenCodeProvider(nativeStores, env.HOME, env)
  const seed = seeded(thread, await opencode.read(emitted.path))
  const seededChat = conversation()
  chats.push(seededChat.id)
  await driver.start(main, admitted("opencode", {
    conversationId: seededChat.id, emit: seededChat.emit, tuning: { model }, title: "Seeded", modeId: accessModeId("full"),
    resume: emitted.sessionId, threadPath: emitted.path,
  }, { env }))
  const answered = await turn(seededChat, "Reply with exactly: noted")
  assert.equal(answered.state.lastStop, "end_turn", answered.state.error)
  await driver.close(seededChat.id)
  assertSeedHolds("opencode", thread, await new OpenCodeProvider(nativeStores, env.HOME, env).read(emitted.path), seed)
  console.log("opencode relocate: resumed in the new folder under the same id, with its turns, running its tools there, and forked into a third folder the same way; a seeded session resumed still begins with its seed")
} finally {
  for (const id of chats) await Promise.resolve(driver.close(id)).catch(() => {})
  await rm(root, { recursive: true, force: true }).catch(() => {})
}
