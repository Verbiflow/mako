import assert from "node:assert/strict"
import type { StoreStandingRow } from "@mako/host/contracts/store-formats"
import { changedStores, storeLine, threadStoreChanged } from "@/lib/store-formats"
import { updateMakoStep } from "@/lib/update-mako"
import { ledgerReply } from "@mako/host/contracts/thread-continuation"
import { applyStoreFormats, storeFormatsStore } from "@/state/store-formats"

/**
 * Shared stores a newer Mako changed, as the window says them: one quiet line each in Settings › Maintenance, the
 * Thread store's in the rail's "N to resolve" too, arriving with the host's event; nothing for a store this build
 * writes; one Update, which checks for the release and then installs it; and a catalogued session's composer says,
 * before a reply, that this build can't resume it and a reply goes on from its transcript.
 */

const stores: StoreStandingRow[] = [
  { store: "threads", build: 2, access: "read", writtenBy: "0.163.0" },
  { store: "session-memory", build: 2, access: "read", writtenBy: "0.163.0" },
  { store: "records", build: 2, access: "refused", readableFrom: "0.170.0" },
  { store: "outputs", build: 2, access: "write" },
]
assert.deepEqual(changedStores(stores).map(storeLine), [
  "A newer Mako (0.163.0) updated your Threads; this one can show them but not change them. Update Mako to edit.",
  "A newer Mako (0.163.0) updated how Mako keeps track of sessions; this one can show your sessions but can't resume them. Update Mako to resume them.",
  "Your session records need Mako 0.170.0 or later, so this one leaves them as they are. Update Mako to open them.",
], "Diagnostics: one line for each store a newer Mako changed, in the host's order")
assert.equal(storeLine({ store: "outputs", build: 2, access: "write" }), null, "nothing is said of a store this build writes")
assert.equal(storeLine({ store: "outputs", build: 2, access: "refused", readableFrom: "0.170.0" }), "The kept command output needs Mako 0.170.0 or later, so this one leaves it as it is. Update Mako to open it.", "one thing, in the singular")
assert.equal(storeLine({ store: "threads", build: 2, access: "read", writtenBy: "0.171.0+development" }), "A development build of Mako (0.171.0) updated your Threads; this one can show them but not change them. Update Mako to edit.")
assert.equal(storeLine({ store: "threads", build: 2, access: "read" }), "A newer Mako updated your Threads; this one can show them but not change them. Update Mako to edit.", "no stamp: a newer Mako")

// The rail's line: the Thread store's alone, once the host says a newer Mako changed it, with no reload.
applyStoreFormats({ stores: stores.map((row) => ({ ...row, access: "write" as const })) })
assert.equal(threadStoreChanged(storeFormatsStore.get().stores), undefined, "every store this build's: the rail says nothing")
applyStoreFormats({ stores })
assert.deepEqual(threadStoreChanged(storeFormatsStore.get().stores), stores[0], "the host's event brings the line")
assert.equal(threadStoreChanged([stores[1]!, stores[2]!]), undefined, "the rail lists Threads, so only their store's change is its")

// Update: checks for the release on a signed build, then installs it; elsewhere it opens Settings › Maintenance.
assert.deepEqual(updateMakoStep("idle", "signed", false), { label: "Update", busy: false, act: "check" })
assert.deepEqual(updateMakoStep("checking", "signed", false), { label: "Checking…", busy: true, act: "check" })
assert.deepEqual(updateMakoStep("downloading", "signed", false), { label: "Downloading…", busy: true, act: "check" })
assert.deepEqual(updateMakoStep("ready", "signed", false), { label: "Install update", busy: false, act: "install" }, "found: Install update")
assert.deepEqual(updateMakoStep("idle", "local", false), { label: "Update", busy: false, act: "settings" }, "a local build says how it updates in Settings")
assert.deepEqual(updateMakoStep("idle", "local", true), { label: "Install update", busy: false, act: "install" }, "a local build the Mac measured installs")

// The composer's line for a catalogued session while a newer Mako changed the session ledger: what a reply does.
const refusal = "A newer Mako (0.163.0) updated how Mako keeps track of sessions; this one can show this session but can't resume it."
assert.equal(ledgerReply("codex", refusal, { available: true, canResume: false }).reason, `${refusal} A reply goes on from its transcript in a new session.`)
assert.deepEqual(ledgerReply("codex", refusal, { available: true, canResume: false }).notice, { line: refusal, reply: "transcript", harness: "codex" }, "the composer's line is the host's refusal")
assert.equal(ledgerReply("codex", refusal, null).transcript, false, "with no live driver to start one, a reply waits for the update")

console.log("Store format words: a line for each store a newer Mako changed, the rail's from the host's event, one Update that checks then installs")
