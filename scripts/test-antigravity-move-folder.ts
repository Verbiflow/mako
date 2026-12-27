import "./lib/harness-launch-guard.mjs"
// What Mako does to an Antigravity conversation that goes on in another folder. Its own store, as agy 1.5.22 wrote it
// (scripts/fixtures/native-decoding/antigravity/subagents), names the new folder in place of the first, its subagent's
// too, on whichever system either folder was. And a Thread moving into its worktree goes on as the same conversation,
// where it forked before. The model's side of it is `test-antigravity-relocate-live.ts`, against the real agy.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { cpSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { DatabaseSync } from "node:sqlite"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { moveIntoWorktree } from "@mako/host/workspaces/conversation-move"
import { agyFolder, agyMadeIn, agyMovedMetadata } from "@mako/sessions"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const PARENT = "6b97e514-d43d-4ca7-9ad8-b03c4d898f18", CHILD = "cc31372c-7c10-44d1-b2cb-5f52efa2c59b"
/** The folder agy recorded the two in, which macOS names twice. */
const RECORDED = "/tmp/agy-pscratch-all/work"
const Row = z.object({ data: z.instanceof(Uint8Array) })
const resume = antigravityAcp.resume
assert.ok(resume.kind === "native" && resume.beforeLoad && resume.elsewhere)

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-agy-move-")))
try {
  const home = join(root, "home"), data = join(home, ".gemini", "antigravity-cli")
  cpSync(join(import.meta.dirname, "fixtures/native-decoding/antigravity/subagents/home"), home, { recursive: true })
  renameSync(join(home, ".gemini", "antigravity-acp"), data)
  const env = { HOME: home }

  const metadata = (id: string, now?: Uint8Array): Buffer => {
    const db = new DatabaseSync(join(data, "conversations", `${id}.db`))
    try {
      if (now) db.prepare("UPDATE trajectory_metadata_blob SET data = ? WHERE id = 'main'").run(now)
      return Buffer.from(Row.parse(db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get()).data)
    } finally {
      db.close()
    }
  }
  const move = (cwd: string) => resume.beforeLoad!({ nativeId: PARENT, cwd, env })
  const uri = (path: string) => pathToFileURL(path).href
  const one = join(root, "Größe 1", "app"), two = join(root, "two"), added = join(root, "added")
  for (const folder of [join(one, "inside"), two, added]) mkdirSync(folder, { recursive: true })

  // The conversation and its subagent, both spellings of the folder they shared, and what the subagent may read there.
  assert.ok(metadata(PARENT).includes(`file://${RECORDED}`) && metadata(CHILD).includes(`read_file(${RECORDED})`), "agy recorded both in one folder")
  await move(one)
  for (const id of [PARENT, CHILD]) {
    assert.equal(agyMadeIn(metadata(id)), uri(one))
    assert.ok(!metadata(id).includes(RECORDED), `${id} names the folder it left nowhere`)
  }
  assert.ok(metadata(CHILD).includes(`read_file(${one})`), "the subagent reads in the new folder unasked, as it did in the first")

  // Opened again where it is, however that's spelled, it is only read.
  const settled = metadata(PARENT)
  const linked = join(root, "linked")
  symlinkSync(one, linked, process.platform === "win32" ? "junction" : "dir")
  for (const same of [one, linked]) await move(same)
  assert.deepEqual(metadata(PARENT), settled)

  // A subagent given a folder of its own keeps it.
  metadata(CHILD, agyMovedMetadata(metadata(CHILD), uri(one), uri(added), { keeps: () => false, moved: (text) => text }))
  const own = metadata(CHILD)
  await move(two)
  assert.equal(agyMadeIn(metadata(PARENT)), uri(two))
  assert.deepEqual(metadata(CHILD), own)

  // The fields agy writes: a folder's entry holds its URI, its Git root's, its repository and its branch, and a
  // workspace may list more folders than the first.
  const field = (number: number, value: string | Buffer) => { const bytes = Buffer.from(value); assert.ok(bytes.length < 16_384); return Buffer.concat([Buffer.from([(number << 3) | 2, ...bytes.length < 128 ? [bytes.length] : [(bytes.length & 127) | 128, bytes.length >> 7]]), bytes]) }
  const entry = (folder: string, gitRoot?: string) => field(1, Buffer.concat([field(1, folder), ...gitRoot ? [field(2, gitRoot), field(3, field(1, "acme/app")), field(4, "main")] : [field(3, "")]]))
  const id = field(3, randomUUID())
  const workspace = (first: Buffer, folders: string[]) => Buffer.concat([first, ...folders.slice(1).map((each) => entry(each)), id, ...folders.map((each) => field(7, each))])

  const listed = [join(one, "inside"), added, "/Users/someone/.mako/hooks"].map(uri)
  metadata(PARENT, workspace(entry(uri(one), uri(join(one, ".."))), [uri(one), ...listed]))
  await move(join(two, "app"))
  assert.deepEqual(metadata(PARENT), workspace(
    field(1, Buffer.concat([field(1, uri(join(two, "app"))), field(2, uri(two)), field(3, field(1, "acme/app"))])), [uri(join(two, "app")), uri(added)]),
  "an added folder stays; one inside the first, or on another machine, goes; the Git root moves with the folder, and the branch isn't guessed")

  // From a Windows folder, as agy may write it, to one here, and the other way.
  for (const windows of ["file:///c:/Users/ana/app", "file:///C:/Users/ana/app", "file:///c%3A/Users/ana/app"]) {
    assert.match(agyFolder(windows)!, /^c:\\Users\\ana\\app$/i)
    metadata(PARENT, workspace(entry(windows, windows), [windows, "file:///C:/Users/ana/AppData/hooks"]))
    await move(two)
    assert.deepEqual(metadata(PARENT), workspace(field(1, Buffer.concat([field(1, uri(two)), field(2, uri(two)), field(3, field(1, "acme/app"))])), [uri(two)]))
  }
  assert.equal(agyFolder("file:///home/mako/repos/acme/app"), "/home/mako/repos/acme/app", "a Linux folder reads the same on Windows")
  assert.equal(agyFolder("file://server/share/app"), "\\\\server\\share\\app")

  // Metadata this can't read leaves the conversation to open as it is.
  metadata(PARENT, Buffer.from([0xff, 0xff]))
  await move(one)
  assert.deepEqual(metadata(PARENT), Buffer.from([0xff, 0xff]))

  // A Thread moving into its worktree: the same conversation and the same native session, never a fork.
  const starts: { cwd: string; resume?: string }[] = []
  const state = (cwd: string, session: string): LiveSessionState => ({ id: session, nativeId: PARENT, nativePath: join(data, "conversations", `${PARENT}.db`), harness: "antigravity", cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] })
  const unavailable = { kind: "unavailable", reason: "Injected driver fixture" } as const
  const driver: ProviderLiveDriver = {
    ...noCapabilities, provider: "antigravity", available: () => true,
    // What Antigravity itself declares; the rest stands in for its process.
    resume: fixtureResume({ elsewhere: resume.elsewhere }), fork: antigravityAcp.fork.kind === "native" ? noCapabilities.fork : antigravityAcp.fork,
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" }, launchEnvironment: unavailable, nativeIdentity: unavailable,
    nativeExclusion: NO_NATIVE_EXCLUSION, nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" }, turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    start: async (cwd, options) => { starts.push({ cwd, resume: options.resume }); return state(cwd, options.conversationId) },
    prompt: async (session, _text, _attachments, _settings, dispatch) => {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      for (const status of ["running", "ready"] as const) owner.observe({ type: "live-session", session: { ...state(one, session), status } })
    },
    permission: async () => {}, cancel: async () => {}, setMode: async () => {}, close: async () => {},
  }
  const owner: LiveConversations = new LiveConversations({
    root: join(root, "journals"), appPath: root, driver: () => driver, history: async () => null, emit() {},
    providerIdleMs: 60_000, providerWarmLimit: 10, checkpoint: async () => "checkpoint", resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
  })
  try {
    const conversation = randomUUID()
    await owner.start("antigravity", one, { conversationId: conversation })
    const answer = randomUUID()
    owner.submit(conversation, answer, "a turn to go on from")
    for (let left = 500; left && !(owner.snapshot(conversation)?.requests[0]?.status === "completed" && !owner.lifecycleWork().length); left--) await delay(10)
    const moved = await moveIntoWorktree({
      conversations: owner,
      worktrees: {
        joinFolder: async () => undefined,
        prepareFork: async () => ({ cwd: two, path: two, branch: "mako/moved", copied: 0, tookMs: 0, spare: false }),
        moveChanges: async () => { const none = { files: 0, lines: 0, paths: [] }; return { came: none, stayed: { others: none, person: none, uncertain: none, unattributed: none }, split: [], brought: false, unstaged: [] } },
        attach: async () => {}, abandon: async () => {},
      },
      warn: (message, facts) => assert.fail(`${message}: ${facts.reason}`),
    }, conversation, { id: randomUUID(), provider: "antigravity", point: { kind: "run", requestId: answer }, thread: "parent", worktree: true, move: true }, one)
    assert.equal(moved.relocated, true, "the Thread goes on rather than forking")
    assert.equal(moved.conversation.session.id, conversation)
    assert.deepEqual(starts, [{ cwd: one, resume: undefined }, { cwd: two, resume: PARENT }], "its session reopens in the worktree")
  } finally {
    await owner.stop()
  }
  console.log("PASS: an Antigravity conversation and its subagents move to another folder, and a Thread moving into its worktree keeps its session")
} finally {
  rmSync(root, { recursive: true, force: true })
}
