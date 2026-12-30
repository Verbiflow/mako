import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { createInterface } from "node:readline"
import { benchmark } from "./cu-session.mjs"
import { mousepadWorker } from "./cu-worker.mjs"

const observer = spawn("/usr/bin/python3", ["cu-mousepad.py"], { stdio: ["pipe", "pipe", "inherit"] })
const closed = once(observer, "close")
const lines = createInterface({ input: observer.stdout })[Symbol.asyncIterator]()
async function receive() {
  const line = await lines.next()
  assert.ok(!line.done, "Lost Mousepad observer")
  return JSON.parse(line.value)
}

function usage(pid) {
  const fields = readFileSync(`/proc/${pid}/stat`, "utf8").split(" ")
  const status = readFileSync(`/proc/${pid}/status`, "utf8")
  return {
    ticks: Number(fields[13]) + Number(fields[14]),
    rssKiB: Number(status.match(/VmRSS:\s+(\d+)/)[1]),
  }
}

const order = process.argv[2]
assert.ok(order === "Ab" || order === "bA")
const input = index => order[(index - 1) % 2]
const expected = count => "Control " + order.repeat(Math.ceil(count / 2)).slice(0, count)
function validate(elements, count) {
  const fields = elements.filter(row => row.role === "textbox")
  assert.equal(fields.length, 1)
  assert.equal(fields[0].value, expected(count))
}

try {
  const { target, decoy, text, untouched } = await receive()
  assert.equal(text, expected(0))
  assert.equal(untouched, "untouched")
  assert.notEqual(decoy.pid, target.pid)
  assert.notEqual(decoy.window_id, target.window_id)
  const repeats = 20
  const resources = {}
  const snapshot = () => ({ node: usage(process.pid), editor: usage(target.pid), observer: usage(observer.pid) })
  async function audit(count, command = "check") {
    const start = performance.now()
    observer.stdin.write(command + "\n")
    assert.deepEqual(await receive(), { text: expected(count), untouched })
    return performance.now() - start
  }
  resources.before = snapshot()
  const result = await benchmark({
    target: { pid: target.pid, window_id: target.window_id },
    decoy, repeats, input, audit,
    spawn: () => mousepadWorker(target, expected),
    accepts: (value, count) => value === input(count + 1),
    validate: (tree, count) => validate(tree.data, count),
    checkRead(tree, index) {
      assert.ok(BigInt(tree.generation) > 0n)
      validate(tree.elements, index - 1)
    },
    verify(worker) {
      resources.after = { ...snapshot(), worker: usage(worker.pid) }
    },
    async afterGates({ call, fault, daemon }) {
      const wrong = { pid: decoy.pid, window_id: decoy.window_id }
      await assert.rejects(call("get_window_state", wrong), fault("native-wrong-target"))
      await assert.rejects(call("type_text", { ...wrong, text: input(repeats + 2) }))
      assert.equal(daemon.attempts(), repeats + 1)
      await audit(repeats + 1, "proof")
    },
  })
  console.log(JSON.stringify({ order, target, decoy, resources, ...result }))
} catch (error) {
  if (observer.exitCode === null && observer.stdin.writable) {
    observer.stdin.write("check\n")
    console.error("Buffers on failure", await receive())
  }
  throw error
} finally {
  observer.stdin.end()
  assert.deepEqual(await closed, [0, null])
}
