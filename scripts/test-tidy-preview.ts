import assert from "node:assert/strict"
import type { DonePreview } from "@mako/host/contracts/done-preview"
import { preferenceScope } from "@/state/preference"
import { tidyPreview } from "@/state/tidy-preview"

const calls: string[][] = []
const waiting: Array<() => void> = []
Object.defineProperty(globalThis, "window", { configurable: true, value: {
  mako: {
    async previewDone(threads: string[]): Promise<DonePreview[]> {
      calls.push(threads)
      await new Promise<void>(resolve => waiting.push(resolve))
      return threads.map(thread => ({ thread, eligible: true, allocatedBytes: null, reason: "Checked." }))
    },
  },
} })
try {
  const one = tidyPreview(["a", "b", "b"])
  const two = tidyPreview(["b", "a"])
  assert.deepEqual(calls, [["a", "b"]])
  waiting.shift()!()
  assert.equal((await one).size, 2)
  assert.equal((await two).size, 2)
  const shared = tidyPreview(["shared", "left"])
  const overlapping = tidyPreview(["shared", "right"])
  const receipt = tidyPreview(["shared"], 42)
  assert.deepEqual(calls.slice(1), [["shared", "left"], ["right"], ["shared"]])
  for (const finish of waiting.splice(0)) finish()
  assert.deepEqual([...(await shared).keys()], ["shared", "left"])
  assert.deepEqual([...(await overlapping).keys()], ["shared", "right"])
  assert.equal((await receipt).size, 1)
  calls.length = 0
  const many = tidyPreview(Array.from({ length: 61 }, (_, i) => String(i)))
  assert.equal(calls[0]?.length, 50)
  preferenceScope.set({ generation: 1 })
  waiting.shift()!()
  assert.equal((await many).size, 0)
  assert.equal(calls.length, 1)
  const next = tidyPreview(["a"])
  assert.equal(calls.length, 2)
  waiting.shift()!()
  assert.equal((await next).size, 1)
} finally {
  Reflect.deleteProperty(globalThis, "window")
}
