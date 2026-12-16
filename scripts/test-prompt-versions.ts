import assert from "node:assert/strict"
import { mock } from "node:test"
import type { CloudAccount } from "@mako/host/contracts/cloud-account"
import type { PromptVersionsByRequest } from "@mako/host/contracts/live-conversations"
import { replaceAcpConversation, type LiveAcpConversation } from "@/state/acp-state"
import { cloudAccountStore } from "@/state/cloud-account"
import { hostConnectionStore } from "@/state/host-connection"
import { promptVersion, watchPromptVersions } from "@/state/prompt-versions"
import { transcriptOwner } from "@/state/transcript-owner"

const account = (id: string, connection: "connected" | "offline" = "connected"): CloudAccount => ({
  cloud: "example.com",
  state: {
    status: "signed-in", account: { id, name: "Fixture", email: "person@example.com", image: null, entitlements: [] },
    device: { id: "device", kind: "desktop", name: "Desk", platform: "test", appVersion: null, enrolledBy: "browser", createdAt: "", lastSeenAt: "" },
    connection, kept: "fixture",
  },
})
const live = (key: string): LiveAcpConversation => ({
  key, draftKey: key, kind: "live", harness: "fixture", cwd: "/fixture", blocks: [], queued: [], hiddenUserPrompt: null,
  createdAt: 1, updatedAt: 1, permission: null, sending: false, canceling: false, elsewhere: "Studio", accountListed: true,
  session: { id: key, harness: "fixture", cwd: "/fixture", connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] },
})
const id = "original"
const reads: PromiseWithResolvers<PromptVersionsByRequest>[] = []
const bridge = {
  livePromptVersions(conversation: string) {
    assert.equal(conversation, id)
    const read = Promise.withResolvers<PromptVersionsByRequest>()
    reads.push(read)
    return read.promise
  },
}
Object.defineProperty(globalThis, "window", { value: { mako: bridge }, configurable: true })
let now = 0
mock.method(performance, "now", () => now)
cloudAccountStore.set({ account: account("first") })
replaceAcpConversation(id, live(id))
const mount = () => watchPromptVersions(id, transcriptOwner(id), () => {})
const version = () => promptVersion(transcriptOwner(id), "request")
const answer = (edit: string) => ({ request: { conversations: [id, edit], at: 0 } })
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

const rows = Array.from({ length: 1_000 }, mount)
for (let i = 0; i < 130; i++) {
  const fin = live(`fin-${i}`)
  replaceAcpConversation(fin.key, { ...fin, parent: { thread: "thread", session: id } })
}
assert.equal(reads.length, 1)
reads[0].reject(new Error("unreachable"))
await tick()
for (const release of rows) release()
for (let i = 0; i < 1_000; i++) mount()()
assert.equal(reads.length, 1, "a rejection and a page of remounts do not start a retry loop")
const stillMounted = mount()
now += 60_000
assert.equal(reads.length, 1, "no background polling")
const stop = mount()
assert.equal(reads.length, 2, "a later visit can recover without a connection signal")
reads[1].resolve({})
await tick()
const addFork = (key: string) => replaceAcpConversation(key, {
  ...live(key),
  control: {
    activeBindingId: "binding", actions: [], bindings: [], transfers: [], merges: [],
    ancestry: { kind: "fork", parentId: id, point: JSON.stringify({ kind: "before-run", requestId: "request" }), sourceRevision: 1 },
  },
})
addFork("edit")
assert.equal(reads.length, 3, "a new edit refreshes mounted prompts even after an empty answer")
reads[2].resolve(answer("edit"))
await tick()
assert.deepEqual(version(), answer("edit").request)
stop()
stillMounted()

for (const unavailable of [{ copy: { at: 1 } }, { quietSince: 1 }]) {
  replaceAcpConversation(id, { ...live(id), ...unavailable })
  mount()()
  assert.equal(version(), undefined)
}
hostConnectionStore.set({ kind: "disconnected", message: "fixture", stage: "quiet", since: 1 })
replaceAcpConversation(id, live(id))
mount()()
hostConnectionStore.set({ kind: "connected" })
cloudAccountStore.set({ account: account("first", "offline") })
mount()()
cloudAccountStore.set({ account: { cloud: "example.com", state: { status: "signed-out" } } })
mount()()
assert.equal(reads.length, 3, "no reads from unavailable owners")
cloudAccountStore.set({ account: account("first") })
mount()()
replaceAcpConversation(id, { ...live(id), epoch: "second" })
mount()()
cloudAccountStore.set({ account: account("second") })
const done = mount()
assert.equal(reads.length, 6, "each new owner reads without waiting for an old one")
assert.equal(version(), undefined)
reads[5].resolve(answer("current"))
reads[4].reject(new Error("late failure"))
reads[3].resolve(answer("stale"))
await tick()
mount()()
assert.equal(reads.length, 6)
assert.deepEqual(version(), answer("current").request)
// A fork overtaking a read invalidates it once, however many rows or forks arrived meanwhile.
addFork("next")
addFork("latest")
assert.equal(reads.length, 7)
reads[6].resolve(answer("next"))
await tick()
assert.deepEqual(version(), answer("current").request, "the superseded reply was never published")
assert.equal(reads.length, 8)
reads[7].resolve(answer("latest"))
await tick()
assert.deepEqual(version(), answer("latest").request)
done()
mock.restoreAll()
console.log("Prompt versions share reads, refresh edits and reject stale owners.")
