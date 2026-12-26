// Private fixture only. The trusted test runner selects the adapter.
// No Control request can choose a library, process, PID, title, flag or verification predicate.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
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
  return pipe(directory, { MD_ADAPTER: join(directory, "md_fake.so") })
}

export function mousepadWorker({ pid, title }, expected) {
  assert.ok(existsSync("/.dockerenv"))
  assert.deepEqual(readdirSync("/sys/class/net"), ["lo"])
  assert.equal(process.cwd(), "/work")
  return pipe("/work/out", { ...process.env, MD_ADAPTER: "/work/out/libmd_linux.so" }, { pid, title, expected })
}

function pipe(directory, env, editor) {
  const capacity = editor ? 1048576 : 4096
  assert.ok(isAbsolute(directory))
  const child = spawn(join(directory, "worker"), [], {
    env,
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
      assert.ok(size <= (command === 3 ? capacity : 0))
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
    pid: child.pid,
    open: (title = "Fixture") => editor
      ? call(1, [words(editor.pid, 1), strings(editor.title)])
      : call(1, [words(42, 0), strings(title)]),
    async settle() {
      // Observe startup layout changes before publishing the first generation.
      // Match the GTK workflow's 80 ms event window. Never wait after dispatch.
      let current = await call(2, [Buffer.alloc(8)])
      // Event frequency depends on the display. Bound elapsed work, not event count.
      const deadline = performance.now() + 4000
      for (let events = 0; performance.now() + 80 <= deadline; events++) {
        assert.equal(current.status, 1)
        const after = Buffer.alloc(8)
        after.writeBigUInt64LE(current.generation)
        current = await call(2, [after], 80)
        if (current.status === -6) return events
      }
      throw new Error("GTK startup did not settle")
    },
    async tree() {
      // GTK can advance the generation while TREE is walking the widgets.
      // Only discard stale observations. RUN is never retried.
      for (let stale = 0; ; stale++) {
        const reply = await call(3, [words(capacity)])
        if (!editor || reply.status !== -3 || stale === 4) return { ...reply, stale }
      }
    },
    count: expected => call(5, [strings("label", "count", expected)]),
    // The fake's counter changes once per send, even when the adapter loses the receipt.
    type(generation, count, text) {
      const version = Buffer.alloc(8)
      version.writeBigUInt64LE(generation)
      const before = editor ? ["textbox", "", editor.expected(count)] : ["label", "count", count]
      const after = editor ? ["textbox", "", editor.expected(count + 1)] : ["label", "count", count + 1]
      return call(6, [
        words(1), version, words(7, 0, 0, 0, 0, 0, 0), strings(text),
        strings(...before, ...after),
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
