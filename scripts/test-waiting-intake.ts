import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { IntakeFull, WaitingIntake } from "@mako/host/conversations/waiting-intake"

if (process.argv[2] === "claim-child") {
  const root = process.argv[3]
  const { source, thread, message } = JSON.parse(readFileSync(join(root, "input.json"), "utf8"))
  const intake = new WaitingIntake(join(root, "owner.sqlite"))
  intake.begin(source, thread, 1, message)
  // The account has removed the message. The process dies before it can admit anything.
  writeFileSync(join(root, "claimed"), message.id, { flag: "wx" })
  process.exit(71)
}

test("a waiting claim survives process exit without crossing accounts or clearing another attempt", t => {
  const folder = mkdtempSync(join(tmpdir(), "intake-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const source = { account: randomUUID(), device: randomUUID() }
  const file = join(folder, "owner.sqlite")
  const intake = new WaitingIntake(file)
  const thread = randomUUID()
  const message = { session: randomUUID(), conversation: randomUUID(), id: randomUUID(), from: randomUUID(), at: new Date().toISOString(), text: "Check the tests" }
  writeFileSync(join(folder, "input.json"), JSON.stringify({ source, thread, message }))
  const broken = join(folder, "unreadable.sqlite")
  writeFileSync(broken, "Unreadable intake")
  const unavailable = new WaitingIntake(broken)
  assert.deepEqual(unavailable.pending(source), [])
  assert.throws(() => unavailable.begin(source, thread, 1, message), /intake journal is unavailable/)
  const child = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "claim-child", folder], { encoding: "utf8" })
  assert.equal(child.status, 71, child.stderr)
  assert.equal(readFileSync(join(folder, "claimed"), "utf8"), message.id)
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o077, 0)
  assert.deepEqual(intake.pending({ ...source, device: randomUUID() }), [])
  const other = { ...source, account: randomUUID() }
  assert.deepEqual(intake.pending(other), [])
  const [held] = intake.pending(source)
  assert.deepEqual(held.message, message)
  assert.equal(held.thread, thread)
  assert.equal(held.generation, 1)
  assert.throws(() => intake.begin(source, thread, 1, message))
  intake.settle(other, held)
  intake.settle(source, { ...held, attempt: randomUUID() })
  assert.deepEqual(intake.pending(source), [held])
  intake.settle(source, held)
  assert.deepEqual(intake.pending(source), [])
  assert.ok(!readFileSync(file).includes(message.text), "settled text is erased")
  const large = { ...message, text: "x".repeat(100_000) }
  const first = intake.begin(source, thread, 1, large)
  for (let count = 1; count < 81; count++) intake.begin(source, thread, 1, { ...large, id: randomUUID() })
  assert.throws(() => intake.begin(source, thread, 1, { ...large, id: randomUUID(), text: "猫".repeat(100_000) }))
  assert.equal(intake.pending(source).length, 81)
  t.mock.method(Date, "now", () => Date.parse(message.at) + 8 * 24 * 60 * 60 * 1000)
  assert.deepEqual(intake.pending(source), [])
  assert.ok(!readFileSync(file).includes(large.text))
  assert.throws(() => intake.begin(source, thread, 1, first.message), "expiration cannot authorize another claim")
})

test("expired claims free every slot across accounts without reviving their IDs", t => {
  const folder = mkdtempSync(join(tmpdir(), "intake-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, "owner.sqlite")
  const intake = new WaitingIntake(file)
  const source = { account: randomUUID(), device: randomUUID() }
  const other = { ...source, account: randomUUID() }
  const thread = randomUUID()
  const message = { session: randomUUID(), conversation: randomUUID(), from: randomUUID(), at: new Date().toISOString(), text: "Retire this input" }
  const held = Array.from({ length: 128 }, (_, i) => intake.begin(i % 2 ? source : other, thread, 1, { ...message, id: randomUUID() }))
  const fresh = { ...message, id: randomUUID(), text: "New work" }
  assert.throws(() => intake.begin(source, thread, 1, fresh), IntakeFull)
  // Some IDs were already scrubbed by the first intake format. These must leave the live budget too.
  const db = new DatabaseSync(file)
  db.exec("UPDATE intake SET saved = 0, owner = '', value = '' WHERE rowid % 2 = 0")
  db.close()
  t.mock.method(Date, "now", () => Date.parse(message.at) + 8 * 24 * 60 * 60 * 1000)
  const current = intake.begin(source, thread, 1, fresh)
  assert.ok(!readFileSync(file).includes(message.text))
  intake.dispose()
  const reopened = new WaitingIntake(file)
  t.after(() => reopened.dispose())
  for (const old of held) assert.throws(() => reopened.begin(source, thread, 1, { ...fresh, id: old.message.id }), /already has a reservation/)
  for (let i = 1; i < 128; i++) reopened.begin(source, thread, 1, { ...fresh, id: randomUUID() })
  assert.equal(reopened.pending(source).length, 128)
  assert.deepEqual(reopened.pending(other), [])
  reopened.settle(source, current)
  assert.equal(reopened.pending(source).length, 127)
})

test("one deadline erases unresolved words on an idle desktop and keeps retired IDs fenced", t => {
  const folder = mkdtempSync(join(tmpdir(), "intake-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, "owner.sqlite")
  const expired: number[] = []
  const intake = new WaitingIntake(file, count => expired.push(count))
  t.after(() => intake.dispose())
  const source = { account: randomUUID(), device: randomUUID() }
  const thread = randomUUID()
  const message = { session: randomUUID(), conversation: randomUUID(), id: randomUUID(), from: randomUUID(), at: new Date().toISOString(), text: "Unresolved words" }
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() })
  intake.begin(source, thread, 1, message)
  intake.begin(source, thread, 1, { ...message, id: randomUUID() })
  const week = 7 * 24 * 60 * 60 * 1000
  t.mock.timers.tick(week - 1)
  assert.ok(readFileSync(file).includes(message.text))
  t.mock.timers.tick(1)
  assert.ok(!readFileSync(file).includes(message.text))
  t.mock.timers.tick(week)
  assert.deepEqual(expired, [2])
  assert.throws(() => intake.begin(source, thread, 1, message), /already has a reservation/)
})
