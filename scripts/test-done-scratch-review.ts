import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { DoneItem } from "@mako/host/contracts/done-preview"
import { previewScratch, localScratchAvailable } from "@/state/done-scratch"
import { applyThreadMarks } from "@/state/thread-marks"
import { preferenceScope } from "@/state/preference"

const thread = randomUUID()
const mark = { thread, status: "done", by: "pull", statusAt: 1, unreadAt: null } as const
const generation = "a".repeat(64)
const verified = { eligible: false, allocatedBytes: 65536, reason: "Automatic scratch removal is off.", generation }
let scratch: DoneItem & { generation?: string } = verified
let owner = thread
let reads = 0
const writes: string[][] = []
const bridge = {
  localWindow: false,
  async previewDone(ids: string[]) {
    reads++
    assert.deepEqual(ids, [thread])
    return [{ thread: owner, eligible: true, scratch }]
  },
  async approveDoneScratch(...args: string[]) {
    writes.push(args)
    throw new Error("Reply lost")
  },
}
Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: bridge } })
try {
  applyThreadMarks([mark])
  assert.equal(localScratchAvailable(), false)
  assert.equal((await previewScratch(thread)).approve, undefined)
  bridge.localWindow = true
  assert.equal((await previewScratch(randomUUID())).approve, undefined)
  assert.equal(reads, 0)
  owner = randomUUID()
  assert.equal((await previewScratch(thread)).approve, undefined)
  owner = thread
  scratch = { ...verified, eligible: true, generation: undefined }
  assert.equal((await previewScratch(thread)).approve, undefined)
  scratch = { ...verified, receipt: { state: "uncertain", reason: "Check files.", at: 1, freeAfter: null, freeBefore: null } }
  assert.equal((await previewScratch(thread)).approve, undefined)
  scratch = verified
  const prior = await previewScratch(thread)
  assert.ok(prior.approve)
  applyThreadMarks([{ ...mark, statusAt: 2 }])
  await prior.approve()
  const otherAccount = await previewScratch(thread)
  preferenceScope.set({ generation: 2 })
  await otherAccount.approve?.()
  assert.equal(writes.length, 0)
  const fresh = await previewScratch(thread)
  assert.ok(fresh.approve)
  assert.equal(fresh.allocatedBytes, verified.allocatedBytes)
  const [lost] = await Promise.all([fresh.approve(), fresh.approve()])
  assert.match(lost, /unconfirmed/i)
  assert.equal((await previewScratch(thread)).approve, undefined)
  assert.deepEqual(writes, [[thread, generation]])
} finally {
  Reflect.deleteProperty(globalThis, "window")
}
