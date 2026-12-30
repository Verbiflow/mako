import assert from "node:assert/strict"
import { isAbsolute } from "node:path"
import { benchmark } from "./cu-session.mjs"
import { fixtureWorker } from "./cu-worker.mjs"

const directory = process.argv[2]
assert.ok(directory && isAbsolute(directory), "Pass the absolute --with-fake build directory")
const result = await benchmark({
  target: { pid: 42, window_id: 7 },
  decoy: { window_id: 8 },
  spawn: () => fixtureWorker(directory),
  repeats: 200,
  accepts: text => ["test", "lost", "unsupported"].includes(text),
  input: () => "test",
  validate: tree => assert.deepEqual(tree.data, [{ role: "label", name: "op" }]),
  checkRead(tree, index) {
    assert.equal(tree.generation, String(2n ** 53n + BigInt(index)))
    assert.deepEqual(tree.elements, [{ role: "label", name: "op" }])
  },
  async verify(worker, count) {
    assert.equal((await worker.count(count)).status, 1)
  },
  async afterGates({ worker, type, read, fault, daemon }) {
    await assert.rejects(type("unsupported"), fault("native-unsupported"))
    await read()
    await assert.rejects(type("lost"), fault("native-driver-error", "unknown"))
    await assert.rejects(type("test"), fault("observation-required"))
    assert.equal(daemon.attempts(), 203)
    assert.equal((await worker.count(202)).status, 1)
  },
})
console.log(JSON.stringify(result))
