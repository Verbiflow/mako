// A Thread's draft is in its composer the moment the Thread opens after Mako restarts, and sending it leaves nothing
// to come back. Each phase runs as its own process over one saved storage, the way a quit and a reopen do. A Thread is
// on screen either by its path (viewed, resumed or started in this run) or as a Session the host listed, and a restart
// can show it one way before and the other after: both must find the same draft.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import type { ThreadRef } from "@mako/sessions"
import { auditId, auditSnapshot } from "./performance-audit-fixtures"

const [phase, storage] = process.argv.slice(2)

if (!phase) {
  const folder = mkdtempSync(join(tmpdir(), "mako-draft-restart-"))
  try {
    const file = join(folder, "storage.json")
    for (const next of ["before", "after"])
      execFileSync(process.execPath, [...process.execArgv, process.argv[1]!, next, file], { stdio: "inherit" })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  process.exit(0)
}

const saved = new Map<string, string>(existsSync(storage!) ? JSON.parse(readFileSync(storage!, "utf8")) : [])
Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  },
  requestAnimationFrame: (run: () => void) => setTimeout(run, 16),
  cancelAnimationFrame: clearTimeout,
})
const { toast } = await import("sonner")
mock.method(toast, "error", () => "fixture")
mock.method(console, "warn", () => {})
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { acpStore } = await import("../src/state/acp-state")
const { threadsStore } = await import("../src/state/thread-store")
const { viewedThread } = await import("../src/state/thread-viewing")
const { hydrateLiveSummaries } = await import("../src/state/live-recovery")
const { personNow } = await import("../src/state/screen-origin")
const { onScreenDraftKey } = await import("../src/state/open-project")
const { clearCapturedDraft, draftText, draftsWriter, rememberDraft } = await import("../src/state/drafts")
const { assertDraftsSaved, writeAttachmentDrafts } = await import("../src/lib/draft-persistence")
installMockBridge()
await draftsWriter

function thread(n: number) {
  const ref: ThreadRef = { harness: "claude", nativeId: `native-${n}`, path: `/Users/someone/.claude/projects/fixture/${n}.jsonl`, cwd: "/Users/someone/fixture" }
  const session = auditSnapshot(0, "claude")
  session.session = { ...session.session, id: auditId(7000 + n), nativeId: ref.nativeId, status: "ready" }
  session.threadPath = ref.path
  return { ref, session }
}
/** The Thread on screen, by its path, with whatever this window holds of it active: what the composer keys its words by. */
function open(ref: ThreadRef): string {
  threadsStore.set({ viewing: viewedThread({ ref, entries: [] }), opening: null })
  const held = Object.values(acpStore.get().conversations).find((conversation) => conversation.threadPath === ref.path)
  acpStore.set({ activeKey: held?.key ?? null })
  const key = onScreenDraftKey()
  assert.ok(key)
  return key
}

const listedFirst = thread(1)
const pathFirst = thread(4)
const legacy = thread(2)
const legacyFiles = thread(3)
const before = "words typed before quitting"

if (phase === "before") {
  // One Thread's Session is listed live by the host and open; another Thread is open by its path, as one viewed,
  // resumed or started in this run is. The person types in each.
  hydrateLiveSummaries([listedFirst.session], { restore: personNow() })
  rememberDraft(open(listedFirst.ref), before)
  rememberDraft(open(pathFirst.ref), before)
  // Drafts an earlier build kept under a listed Session's own ID: one of words alone, one with a file attached.
  rememberDraft(legacy.session.session.id, "words kept under the Session's ID")
  rememberDraft(legacyFiles.session.session.id, "see [file 1]")
  writeAttachmentDrafts({ [legacyFiles.session.session.id]: [{ id: "a1", index: 1, name: "notes.txt", mimeType: "text/plain", kind: "text", stagedPath: "/Users/someone/staged/notes.txt" }] })
  assertDraftsSaved()
  writeFileSync(storage!, JSON.stringify([...saved]))
  console.log("PASS: words typed in a listed Session and in a Thread open by its path are saved before quitting")
} else {
  // Mako reopens and the Thread opens before the host has listed its Session, so the composer reads it by its path.
  // The person sends what it shows, typing it again if it came up empty, and the send clears it. The send finds the
  // Session the host has listed by now and opens it, and the composer reads that Session's draft.
  const key = open(listedFirst.ref)
  const shown = draftText(key)
  const sent = shown || "words typed again"
  rememberDraft(key, sent)
  clearCapturedDraft(key, sent)
  hydrateLiveSummaries([listedFirst.session], { restore: personNow() })
  const afterSend = draftText(open(listedFirst.ref))
  assert.equal(acpStore.get().activeKey, listedFirst.session.session.id, "the send opened the listed Session")
  assert.deepEqual({ shown, afterSend }, { shown: before, afterSend: "" },
    "the saved draft is in the composer the moment the Thread opens, and an old draft never comes back after a send")
  console.log("PASS: a listed Session's draft is in its Thread's composer before the host lists it, and a send leaves none to come back")

  // The other way round: words typed in a Thread open by its path are in the composer of its Session listed afresh.
  hydrateLiveSummaries([pathFirst.session, legacy.session, legacyFiles.session], { restore: personNow() })
  assert.equal(draftText(open(pathFirst.ref)), before)
  assert.equal(acpStore.get().activeKey, pathFirst.session.session.id)
  console.log("PASS: words typed in a Thread open by its path are in its listed Session's composer after a restart")

  // Words an earlier build kept under the Session's ID move to the Thread's path, once.
  assert.equal(draftText(open(legacy.ref)), "words kept under the Session's ID")
  assert.equal(draftText(legacy.session.session.id), "")
  acpStore.set({ activeKey: null })
  threadsStore.set({ viewing: viewedThread({ ref: legacy.ref, entries: [] }) })
  assert.equal(draftText(onScreenDraftKey()!), "words kept under the Session's ID", "the moved words are the Thread's")
  // A draft with files stays where its chips are until it's sent.
  assert.equal(open(legacyFiles.ref), legacyFiles.session.session.id)
  assert.equal(draftText(legacyFiles.session.session.id), "see [file 1]")
  console.log("PASS: a draft kept under a Session's ID by an earlier build is still found after the restart")
}
