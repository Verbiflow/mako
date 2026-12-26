// Private fixture only. The trusted test runner supplies a directory built with --with-fake.
// No Control request can choose a library, process, PID, title, flag or verification predicate.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { isAbsolute, join } from "node:path"

function words(...values) {
  const bytes = Buffer.alloc(4 * values.length)
  values.forEach((value, index) => bytes.writeUInt32LE(value, 4 * index))
  return bytes
}

function strings(...values) {
  return Buffer.concat(values.flatMap(value => {
    const bytes = Buffer.from(value + "\0")
    return [words(bytes.length), bytes]
  }))
}

export function fixtureWorker(directory) {
  assert.ok(isAbsolute(directory))
  const child = spawn(join(directory, "worker"), [], {
    env: { MD_ADAPTER: join(directory, "md_fake.so") },
    stdio: "pipe",
  })
  const closed = new Promise(resolve => child.once("close", resolve))
  const output = child.stdout[Symbol.asyncIterator]()
  let pending = Buffer.alloc(0)
  async function read(size) {
    const data = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      if (!pending.length) {
        const chunk = await output.next()
        assert.ok(!chunk.done, "Worker reply lost")
        pending = chunk.value
      }
      const copied = pending.copy(data, offset)
      offset += copied
      pending = pending.subarray(copied)
    }
    return data
  }

  let id = 0
  let binding = 0
  let busy = false
  let broken = false
  function fail() {
    broken = true
    child.kill("SIGKILL")
  }
  child.on("error", fail)
  child.stdin.on("error", fail)
  async function call(command, fields, budget = 1000) {
    assert.ok(!broken && !busy, "Worker unavailable")
    busy = true
    const timer = setTimeout(fail, 10_000)
    try {
      const body = Buffer.concat([words(command, budget, binding), ...fields])
      child.stdin.write(Buffer.concat([words(body.length, ++id), body]))
      const header = await read(36)
      assert.equal(header.readUInt32LE(), id)
      const status = header.readInt32LE(4)
      const cause = header.readInt32LE(8)
      const verified = header.readUInt32LE(12)
      const generation = header.readBigUInt64LE(16)
      const size = header.readUInt32LE(24)
      assert.ok(status >= -6 && status <= 1)
      assert.equal(verified, Number(command === 6 && status === 1))
      assert.ok(size <= (command === 3 ? 4096 : 0))
      assert.equal(header.readBigUInt64LE(28), 0n)
      if (command === 1 && status === 1) binding = id
      const data = status === 1 && size ? JSON.parse((await read(size)).toString()) : undefined
      return { status, cause, verified, generation, data }
    } catch (error) {
      fail()
      throw error
    } finally {
      clearTimeout(timer)
      busy = false
    }
  }

  return {
    open: (title = "Fixture") => call(1, [words(42, 0), strings(title)]),
    tree: () => call(3, [words(4096)]),
    count: expected => call(5, [strings("label", "count", expected)]),
    // The fake's counter changes once per send, even when the adapter loses the receipt.
    type(generation, count, text) {
      const version = Buffer.alloc(8)
      version.writeBigUInt64LE(generation)
      return call(6, [
        words(1), version, words(7, 0, 0, 0, 0, 0, 0), strings(text),
        strings("label", "count", count, "label", "count", count + 1),
      ])
    },
    async cancelWait(generation) {
      const after = Buffer.alloc(8)
      after.writeBigUInt64LE(generation)
      child.stderr.once("data", () => child.stdin.write(words(0, id)))
      return call(2, [after], 6000)
    },
    async close() {
      const timer = setTimeout(fail, 2000)
      try {
        child.stdin.end()
        await closed
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
