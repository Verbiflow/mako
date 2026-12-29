import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { DoneItem } from "@mako/host/contracts/done-preview"
import { previewCheckout, previewScratch, localScratchAvailable } from "@/state/done-scratch"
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
const retired = { state: "retired", reason: "Verified copies removed.", at: 2, freeAfter: null, freeBefore: null } as const
const uncertain = { ...retired, state: "uncertain", reason: "Check files." } as const
const bridge = {
  localWindow: false,
  async previewFinCheckout() {
    return { thread: owner, eligible: true, generation, reason: "Restorable.", allocatedBytes: null }
  },
  async approveFinCheckout(...args: string[]) {
    writes.push(args)
    throw new Error("Reply lost")
  },
  async previewDone(ids: string[]) {
    reads++
    assert.deepEqual(ids, [thread])
    return [{ thread: owner, eligible: true, scratch }]
  },
  async approveDoneScratch(...args: string[]) {
    writes.push(args)
    if (args[1] === generation) throw new Error("Reply lost")
    return args[1] === "b".repeat(64) ? retired : uncertain
  },
}
Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: bridge } })
try {
  applyThreadMarks([mark])
  assert.equal(localScratchAvailable(), false)
  assert.equal((await previewCheckout(thread)).approve, undefined)
  assert.equal((await previewScratch(thread)).approve, undefined)
  bridge.localWindow = true
  assert.equal((await previewScratch(randomUUID())).approve, undefined)
  assert.equal(reads, 0)
  owner = randomUUID()
  assert.equal((await previewCheckout(thread)).approve, undefined)
  assert.equal((await previewScratch(thread)).approve, undefined)
  owner = thread
  scratch = { ...verified, eligible: true, generation: undefined }
  assert.equal((await previewScratch(thread)).approve, undefined)
  scratch = { ...verified, allocatedBytes: null }
  assert.equal((await previewScratch(thread)).approve, undefined)
  scratch = { ...verified, receipt: uncertain }
  assert.equal((await previewScratch(thread)).approve, undefined)
  scratch = verified
  const prior = await previewScratch(thread)
  assert.ok(prior.approve)
  applyThreadMarks([{ ...mark, statusAt: 2 }])
  await prior.approve()
  const oldCheckout = await previewCheckout(thread)
  const otherAccount = await previewScratch(thread)
  preferenceScope.set({ generation: 2 })
  await otherAccount.approve?.()
  await oldCheckout.approve?.()
  assert.equal(writes.length, 0)
  const fresh = await previewScratch(thread)
  assert.ok(fresh.approve)
  assert.equal(fresh.allocatedBytes, verified.allocatedBytes)
  const [lost] = await Promise.all([fresh.approve(), fresh.approve()])
  assert.match(lost.line, /unconfirmed/i)
  assert.equal((await previewScratch(thread)).approve, undefined)
  scratch = { ...verified, generation: undefined, receipt: retired }
  assert.deepEqual(await previewScratch(thread), { line: retired.reason }, "a refresh resolves the lost reply")
  assert.deepEqual(writes, [[thread, generation]])

  for (const [version, receipt] of [["b".repeat(64), retired], ["c".repeat(64), uncertain]] as const) {
    scratch = { ...verified, generation: version, receipt: { ...retired, state: "kept", reason: verified.reason } }
    const offered = await previewScratch(thread)
    assert.ok(offered.approve)
    const { line: result } = await offered.approve()
    scratch = { ...verified, generation: undefined, receipt }
    const refreshed = await previewScratch(thread)
    assert.equal(refreshed.approve, undefined)
    assert.equal(refreshed.line, result)
    if (receipt.state === "uncertain") assert.match(result, /unconfirmed/i)
    else assert.equal(result, retired.reason)
  }
  assert.deepEqual(writes, [generation, "b".repeat(64), "c".repeat(64)].map(version => [thread, version]))
  const checkout = await previewCheckout(thread)
  assert.ok(checkout.approve)
  const before = writes.length
  for (const result of await Promise.all([checkout.approve(), checkout.approve()])) assert.match(result.line, /unconfirmed/i)
  assert.equal(writes.length, before + 1)
} finally {
  Reflect.deleteProperty(globalThis, "window")
}
