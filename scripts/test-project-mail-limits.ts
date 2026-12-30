import assert from "node:assert/strict"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { ProjectPeers } from "@mako/host/conversations/project-peers"

const root = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "mail-limits-"))
const path = join(root, "mail.sqlite")
const sender = { self: "tester", project: "one", members: new Map([["tester", "Tester"], ["renderer", "Renderer"]]) }
const recipient = { ...sender, self: "renderer" }
const mail = { to: "renderer", topic: "image", text: "Reproduced on device", kind: "progress", clientKey: "first" } as const
let peers = new ProjectPeers(path)
try {
  assert.equal(peers.send(sender, mail), "stored")
  for (let i = 1; i < 10000; i++)
    assert.equal(peers.send(sender, { ...mail, clientKey: "key-" + i }), i < 32 ? "coalesced" : "full")
  peers.close()
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM mail").get()?.n, 1)
    assert.equal(db.prepare("SELECT count(*) AS n FROM receipt").get()?.n, 32)
    console.log({ attempts: 10000, messages: 1, receipts: 32, bytes: statSync(path).size })
  } finally {
    db.close()
  }
  peers = new ProjectPeers(path)
  assert.equal(peers.send(sender, mail), "replay")
  assert.equal(peers.send(sender, { ...mail, text: "changed" }), "conflict")
  const next = { ...mail, clientKey: "key-32", kind: "blocker" as const, text: "new" }
  assert.equal(peers.send(sender, { ...next, text: "é".repeat(4097) }), "too_large")
  assert.equal(peers.send(sender, next), "stored")
  const update = (i: number) => ({ ...mail, kind: "evidence" as const, clientKey: "item-" + i })
  for (let i = 2; i < 1024; i++) assert.equal(peers.send(sender, update(i)), "stored")
  assert.equal(peers.send(sender, update(1024)), "full")
  assert.equal(peers.send(sender, update(1023)), "replay")
  const page = peers.read(recipient)
  assert.equal(page.messages[0].text, mail.text)
  assert.ok(page.cursor)
  peers.checkpoint(recipient, page.cursor)
  assert.equal(peers.send(sender, update(1024)), "stored")
  assert.equal(peers.send(sender, mail), "replay")
  assert.deepEqual(peers.read(recipient, "start"), page)
  const noisy = { ...sender, project: "changing-progress" }
  for (let i = 0; i < 1000; i++)
    assert.equal(peers.send(noisy, { ...mail, text: String(i), clientKey: String(i) }), "stored")
  assert.equal(peers.send(noisy, mail), "full")
  assert.equal(peers.send(noisy, update(1001)), "stored")
  assert.equal(peers.send(noisy, next), "stored")
  assert.equal(peers.send(noisy, { ...next, kind: "resolved", clientKey: "done" }), "stored")
  console.log("Changed evidence, blocker and resolution admitted after 1000 distinct progress entries")
  // Fill the actual profile with unread mail in separate enrollments.
  peers.close()
  const filledPath = join(root, "filled.sqlite")
  peers = new ProjectPeers(filledPath)
  const large = { ...mail, text: "x".repeat(8192), kind: "evidence" as const }
  let filled = 0
  for (; filled < 10000; filled++) {
    const source = { ...sender, project: "batch-" + Math.floor(filled / 1000) }
    const result = peers.send(source, { ...large, clientKey: String(filled) })
    if (result === "full") break
    assert.equal(result, "stored")
  }
  assert.ok(filled > 1000 && filled < 10000)
  const batch = { ...recipient, project: "batch-0" }
  const seen = peers.read(batch)
  assert.ok(seen.cursor)
  peers.checkpoint(batch, seen.cursor)
  const remaining = peers.read(batch)
  const retired = peers.send({ ...sender, project: "batch-" + Math.floor(filled / 1000) }, { ...large, clientKey: String(filled) })
  assert.match(retired, /^retired:[0-9a-f]{32}$/)
  const fresh = { ...next, clientKey: retired.slice(8) + ":new-blocker", text: "Needs review" }
  assert.equal(peers.send(sender, fresh), "stored")
  peers.close()
  peers = new ProjectPeers(filledPath)
  assert.equal(peers.send(sender, fresh), "replay")
  const old = { ...sender, project: batch.project }
  assert.equal(peers.send(old, { ...large, clientKey: "0" }), retired)
  assert.equal(peers.send(old, { ...large, clientKey: "50" }), "replay")
  assert.deepEqual(peers.read(batch, "start"), remaining)
  assert.throws(() => peers.checkpoint(batch, seen.cursor!), /Unknown inbox cursor/)
  const check = new DatabaseSync(filledPath)
  try {
    assert.throws(() => check.prepare("INSERT INTO receipt VALUES(?,?,?,?)").run(old.project, old.self, "0", 1),
      /Retired mail key/, "an earlier writer cannot reuse a key after retirement")
    assert.equal(check.prepare("SELECT count(*) AS n FROM mail WHERE body=?").get(fresh.text)?.n, 1)
    assert.equal(check.prepare("SELECT count(*) AS n FROM mail WHERE body=?").get(large.text)?.n, filled - seen.messages.length)
    assert.equal(check.prepare("SELECT count(*) AS n FROM receipt LEFT JOIN mail ON event=seq WHERE seq IS NULL").get()?.n, 0)
  } finally {
    check.close()
  }
  console.log({ filled, reclaimed: seen.messages.length, resumed: true, staleRejected: true })
} finally {
  peers.close()
  rmSync(root, { recursive: true, force: true })
}
