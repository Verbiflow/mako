import assert from "node:assert/strict"
import { fixtureWorker } from "./cu-worker.mjs"

const worker = fixtureWorker(process.argv[2])
try {
  assert.equal((await worker.open("Other")).status, -1)
  const opened = await worker.open()
  assert.equal(opened.status, 1)
  const { generation, data } = await worker.tree()
  assert.equal(generation, 2n ** 53n + 1n)
  assert.deepEqual(data, [{ role: "label", name: "op" }])
  assert.equal((await worker.type(generation - 1n, 0, "test")).status, -3)
  assert.equal((await worker.type(generation, 1, "test")).status, 0)
  assert.equal((await worker.type(generation, 0, "unsupported")).status, -4)
  assert.equal((await worker.count(0)).status, 1)
  const lost = await worker.type(generation, 0, "lost")
  assert.equal(lost.status, -2)
  assert.equal(lost.cause, -2)
  assert.equal(lost.verified, 0)
  assert.equal((await worker.count(1)).status, 1)
  assert.equal((await worker.cancelWait((await worker.tree()).generation)).status, -5)
  console.log("CU worker bind, stale, precondition, unsupported, unknown and cancellation passed")
} finally {
  await worker.close()
}
