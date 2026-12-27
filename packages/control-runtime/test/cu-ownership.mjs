import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { EventEmitter } from "node:events"
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { PassThrough } from "node:stream"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { controlFaultData } from "@mako/control/control"
import { createControlSession, DriverBroker } from "../dist/host.js"
import { grantSyntheticCu, provisionCuStore, reconcileSyntheticCu } from "../dist/cu-ownership.js"

const target = { pid: 42, windowId: 7, title: "Fixture", birthTicks: 1n, lifetime: 2n }
const args = { pid: 42, window_id: 7 }
const action = { button: "Go", label: "count", before: "0", after: "1" }
const environment = { MAKO_CONTROL_URL: "http://127.0.0.1", MAKO_CONTROL_TOKEN: randomUUID() }
const broker = () => new DriverBroker({ socket: async () => assert.fail("unexpected fallback") })
const outcome = expected => error => controlFaultData(error)?.outcome === expected

function setup(t) {
  const parent = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "cu-"))
  t.after(() => rmSync(parent, { force: true, recursive: true }))
  const root = join(parent, "store")
  provisionCuStore(root)
  return root
}

function state(root, id) {
  const db = new DatabaseSync(join(root, "approvals.db"), { readOnly: true })
  try {
    return db.prepare("SELECT state FROM approvals WHERE id=?").get(id)?.state
  } finally {
    db.close()
  }
}

function fixture(root, options = {}) {
  const b = broker()
  const task = randomUUID()
  const grant = {
    scope: "synthetic", target: options.target ?? target,
    quiescent: () => !options.orphan,
    active: (...params) => options.active?.(...params) ?? true,
    launchPinnedWorker() {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        kill() { this.killed = true; return true },
      })
      child.stdin.on("data", frame => {
        const command = frame.readUInt32LE(8)
        let body = Buffer.alloc(0)
        if (command === 3) {
          const label = { role: "label", name: "count", value: options.value ?? "0" }
          body = Buffer.from(JSON.stringify([{ role: "button", name: "Go" }, label, ...(options.duplicate ? [label] : [])]))
          options.onRead?.()
        } else if (command === 6) {
          appendFileSync(join(root, "runs"), "RUN\n")
          options.onRun?.(() => b.revoke(task))
          if (options.drop) return child.stdout.end()
        } else assert.equal(command, 8)
        const header = Buffer.alloc(36)
        header.writeUInt32LE(frame.readUInt32LE(4))
        header.writeInt32LE(1, 4)
        header.writeUInt32LE(Number(command === 6), 12)
        header.writeBigUInt64LE(1n, 16)
        header.writeUInt32LE(body.length, 24)
        child.stdout.write(Buffer.concat([header, body]))
      })
      return child
    },
  }
  const issue = id => grantSyntheticCu(b, root, task, grant, id ? { id, action } : undefined)
  const take = id => issue(id).claim(task, environment)
  const recover = (signal = new AbortController().signal) => reconcileSyntheticCu(b, root, task, grant, signal)
  return { issue, task, take, recover, revoke: () => b.revoke(task) }
}

async function read(lease) {
  return (await lease.callTool("get_window_state", args)).structuredContent.elements[0].element_token
}

async function press(lease) {
  return lease.callTool("click", { ...args, element_token: await read(lease) })
}

function run(root, mode) {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), mode, root], {
    env: {}, encoding: "utf8", timeout: 10000,
  })
  assert.ifError(child.error)
  if (mode.startsWith("crash")) assert.equal(child.signal, "SIGKILL", child.stderr)
  else assert.equal(child.status, 0, child.stderr)
}

if (["contend", "restart", "crash-reserved", "crash-run", "crash-commit"].includes(process.argv[2])) {
  const [, , mode, root] = process.argv
  const crash = () => process.kill(process.pid, "SIGKILL")
  if (mode === "contend") {
    assert.throws(() => fixture(root).take("other"), /locked/)
    const separate = fixture(root, { target: { ...target, windowId: 8 } })
    assert.throws(() => separate.take("first"), /UNIQUE/)
    separate.take("other")
    separate.revoke()
  } else if (mode === "restart") {
    assert.throws(() => fixture(root).take("new"), /ownership unavailable/)
    await fixture(root, { value: "1" }).recover()
    assert.throws(() => fixture(root).take("first"), /UNIQUE/)
    const next = fixture(root)
    next.take("new")
    next.revoke()
  } else {
    const lease = fixture(root, {
      active: () => {
        if (mode === "crash-commit" && state(root, "first") === "unknown") crash()
        return true
      },
      onRun: crash,
    }).take("first")
    if (mode === "crash-reserved") crash()
    await press(lease)
  }
} else {
  test("Control gates input before consumption and keeps the target locked through receipt", async t => {
    const root = setup(t)
    let gates = 0
    t.mock.method(globalThis, "fetch", async url => {
      if (new URL(url).pathname === "/computer-drive") {
        gates++
        assert.equal(state(root, "first"), "reserved")
      }
      return Response.json({ ok: true, value: { state: "active" } })
    })
    const first = fixture(root, { onRun() {
      assert.ok(gates > 0)
      assert.equal(state(root, "first"), "unknown")
      run(root, "contend")
    } })
    const session = createControlSession(first.issue("first"), first.task, undefined, { previewEnvironment: environment })
    t.after(async () => {
      await session.close()
      first.revoke()
    })
    const call = (name, fields) => session.call({ action: "native", name, args: fields }, new AbortController().signal)
    const token = (await call("get_window_state", args)).elements[0].element_token
    const receipt = await call("click", { ...args, element_token: token })
    assert.equal(receipt.verified, 1)
    assert.equal(state(root, "first"), "verified")
    await assert.rejects(call("click", { ...args, element_token: token }))
    assert.equal(readFileSync(join(root, "runs"), "utf8"), "RUN\n")
  })

  test("two processes cannot share a target or reuse an approval on a different target", async t => {
    const root = setup(t)
    const first = fixture(root)
    const lease = first.take("first")
    run(root, "contend")
    assert.throws(() => fixture(root, { target: { ...target, lifetime: 3n } }).take(), /locked/)
    await press(lease)
    assert.equal(state(root, "first"), "verified")
    first.revoke()
    assert.throws(() => fixture(root).take("first"), /UNIQUE/)
    const reader = fixture(root)
    assert.equal(await read(reader.take()), undefined)
    reader.revoke()
  })

  test("an available lock cannot replace supervisor confirmation", t => {
    const root = setup(t)
    const blocked = fixture(root, { orphan: true })
    assert.throws(() => blocked.take(), /ownership unavailable/)
    assert.throws(() => blocked.take("first"), /ownership unavailable/)
    assert.equal(state(root, "first"), undefined)
    const cleared = fixture(root)
    cleared.take("first")
    cleared.revoke()
  })

  test("crash before consumption and explicit revoke both retire the reserved ID", async t => {
    const root = setup(t)
    run(root, "crash-reserved")
    assert.equal(state(root, "first"), "reserved")
    assert.throws(() => fixture(root).take("first"), /UNIQUE/)
    const next = fixture(root)
    const lease = next.take("second")
    const element_token = await read(lease)
    next.revoke()
    await assert.rejects(lease.callTool("click", { ...args, element_token }), outcome("not-dispatched"))
    assert.throws(() => fixture(root).take("second"), /UNIQUE/)
    assert.throws(() => readFileSync(join(root, "runs")), { code: "ENOENT" })
  })

  test("SIGKILL during RUN persists uncertainty through restart and independent reconciliation", async t => {
    const root = setup(t)
    run(root, "crash-run")
    assert.equal(state(root, "first"), "unknown")
    for (const options of [{}, { orphan: true }, { duplicate: true, value: "1" },
      { value: "1", target: { ...target, birthTicks: 5n } }, { value: "1", active: () => false }]) {
      await assert.rejects(fixture(root, options).recover())
      assert.throws(() => fixture(root).take("new"), /ownership unavailable/)
    }
    const abort = new AbortController()
    await assert.rejects(fixture(root, { value: "1", onRead: () => abort.abort() }).recover(abort.signal))
    assert.equal(state(root, "first"), "unknown")
    run(root, "restart")
    assert.equal(state(root, "first"), "observed")
    assert.equal(readFileSync(join(root, "runs"), "utf8"), "RUN\n")
  })

  test("authority loss after durable consume stops dispatch and preserves the barrier", async t => {
    const root = setup(t)
    const first = fixture(root, { active: () => state(root, "first") !== "unknown" })
    await assert.rejects(press(first.take("first")), outcome("not-dispatched"))
    assert.equal(state(root, "first"), "unknown")
    assert.throws(() => fixture(root).take("second"), /ownership unavailable/)
    assert.throws(() => readFileSync(join(root, "runs")), { code: "ENOENT" })
  })

  for (const [name, options] of [["lost receipt", { drop: true }], ["revoke in flight", { onRun: revoke => revoke() }]]) {
    test(name + " blocks every subsequent approval until a new authorized read", async t => {
      const root = setup(t)
      await assert.rejects(press(fixture(root, options).take("first")), outcome("unknown"))
      assert.equal(state(root, "first"), "unknown")
      assert.throws(() => fixture(root).take("another"), /ownership unavailable/)
      await fixture(root, { value: "1" }).recover()
      assert.equal(state(root, "first"), "observed")
      assert.equal(readFileSync(join(root, "runs"), "utf8"), "RUN\n")
    })
  }

  test("SIGKILL after consumption but before RUN leaves a durable barrier", t => {
    const root = setup(t)
    run(root, "crash-commit")
    assert.equal(state(root, "first"), "unknown")
    assert.throws(() => fixture(root).take("another"), /ownership unavailable/)
    assert.throws(() => readFileSync(join(root, "runs")), { code: "ENOENT" })
  })

  for (const stage of ["consume", "receipt"]) {
    test("a blocked journal during " + stage + " fails closed", async t => {
      const root = setup(t)
      const db = new DatabaseSync(join(root, "approvals.db"))
      const block = () => db.exec("BEGIN IMMEDIATE")
      const lease = fixture(root, { onRun: stage === "receipt" ? block : undefined }).take("first")
      try {
        if (stage === "consume") block()
        await assert.rejects(press(lease), outcome(stage === "consume" ? "not-dispatched" : "unknown"))
      } finally {
        db.close()
      }
      assert.equal(state(root, "first"), stage === "consume" ? "reserved" : "unknown")
      if (stage === "consume") assert.throws(() => readFileSync(join(root, "runs")), { code: "ENOENT" })
      else assert.equal(readFileSync(join(root, "runs"), "utf8"), "RUN\n")
    })
  }

  test("missing history never silently creates a new store", t => {
    const root = setup(t)
    rmSync(join(root, "approvals.db"))
    assert.throws(() => provisionCuStore(root), { code: "EEXIST" })
    assert.throws(() => fixture(root).take("first"), /unable to open/)
  })
}
