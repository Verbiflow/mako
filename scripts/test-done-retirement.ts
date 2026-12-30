import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, readdir, rm, symlink, mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DoneRetirement } from "@mako/host/workspaces/done-retirement"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { ThreadMarkEntry } from "@mako/host/contracts/thread-marks"

const root = await mkdtemp(join(tmpdir(), "done-retirement-"))
try {
  const thread = ThreadIdSchema.parse(randomUUID())
  let current: ThreadMarkEntry = { thread, status: "done", statusAt: 1, by: "person", unreadAt: null }
  let inspected = 0, retired = 0
  let undo = false, fail = false
  const make = () => new DoneRetirement({
    root,
    current: () => current, checkoutOwner: () => current,
    inspect: async () => {
      inspected++
      return { proof: "fixture", allocatedBytes: 123, path: root, retire: async (check) => {
        if (undo) current = { ...current, status: null, doneRequest: undefined }
        check()
        retired++
        if (fail) throw new Error("lost answer")
      } }
    },
  })
  let available = false
  const held = new DoneRetirement({
    root,
    current: (_, report) => {
      if (available) return current
      report?.(current, "Owner unavailable")
      return undefined
    },
    inspect: async () => { throw new Error("Unavailable") },
  })
  const first = make()
  await first.heard([current, { ...current, by: "issue" }])
  assert.equal(inspected, 0)
  assert.deepEqual(await readdir(root), [])
  current = { ...current, doneRequest: randomUUID() }
  await held.heard([current])
  assert.deepEqual((await held.preview([thread]))[0]?.cleanup, { request: current.doneRequest, state: "held", reason: "Owner unavailable" })
  available = true
  assert.deepEqual((await held.preview([thread]))[0]?.cleanup, {
    request: current.doneRequest, state: "deferred", reason: "Last owner check · Owner unavailable",
  })
  available = false
  const preview = await first.preview([thread])
  assert.equal(preview[0]?.cleanup?.state, "deferred")
  assert.equal(preview[0]?.allocatedBytes, 123)
  assert.deepEqual(await readdir(root), [], "preview creates no claims")
  await Promise.all([first.heard([current, current]), make().heard([current])])
  await make().heard([current])
  assert.equal(retired, 1)
  const receipt = (await first.preview([thread]))[0]?.receipt
  assert.equal(receipt?.state, "retired")
  assert.equal(receipt.allocatedBytes, 123)
  current = { ...current, doneRequest: randomUUID() }
  undo = true
  await first.heard([current])
  assert.equal(retired, 1)
  undo = false
  fail = true
  current = { ...current, status: "done", doneRequest: randomUUID() }
  await first.heard([current])
  await make().heard([current])
  assert.equal(retired, 2)
  assert.equal((await first.preview([thread]))[0]?.receipt?.state, "uncertain")
  assert.equal((await first.previewCheckout(thread, "desk")).eligible, false, "an uncertain Done claim blocks manual review")
  current = { thread, status: null, by: null, statusAt: null, unreadAt: null }
  const item = await first.previewCheckout(thread, "desk")
  assert.ok(item.generation)
  const second = make()
  const other = await second.previewCheckout(thread, "desk")
  assert.ok(other.generation)
  const lost = await first.approveCheckout(thread, "desk", item.generation)
  assert.equal(lost.state, "uncertain")
  await assert.rejects(second.approveCheckout(thread, "desk", other.generation))
  assert.equal((await make().previewCheckout(thread, "desk")).eligible, false)
  assert.equal(retired, 3, "a previous preview or a restart cannot retry an uncertain checkout")
  await rm(join(root, "done-retirement"), { recursive: true })
  current = { thread, status: "done", statusAt: 1, by: "person", unreadAt: null, doneRequest: randomUUID() }
  const records = join(root, "done-retirement")
  await writeFile(records, "blocked")
  await first.heard([current])
  assert.equal((await first.preview([thread]))[0]?.cleanup?.state, "uncertain")
  await rm(records)
  assert.match(JSON.stringify((await first.preview([thread]))[0]?.cleanup), /disk space/)
  await mkdir(join(records, current.doneRequest!), { recursive: true })
  await make().heard([current])
  const interrupted = (await held.preview([thread]))[0]?.cleanup
  assert.ok(interrupted?.state === "claimed")
  assert.equal(interrupted.checkout.state, "uncertain")
  assert.equal(retired, 3)
  await rm(records, { recursive: true })
  await mkdir(join(root, "outside"))
  await symlink(join(root, "outside"), join(root, "done-retirement"), "junction")
  current = { thread, status: "done", statusAt: 1, by: "person", unreadAt: null, doneRequest: randomUUID() }
  await first.heard([{ ...current, doneRequest: "../outside" }, current])
  assert.deepEqual(await readdir(join(root, "outside")), [])
  assert.equal(retired, 3)
} finally {
  await rm(root, { recursive: true, force: true })
}
