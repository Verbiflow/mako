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
  const next = { ...mail, clientKey: "key-32", text: "new" }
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
  // Simulate a profile already full from earlier enrollments.
  const older = new DatabaseSync(path)
  try {
    older.exec("CREATE TABLE prior(data BLOB); INSERT INTO prior VALUES(zeroblob(67108864))")
  } finally {
    older.close()
  }
  assert.equal(peers.send(sender, update(1025)), "full")
  assert.equal(peers.send({ ...sender, project: "new" }, mail), "full")
  assert.equal(peers.send(sender, update(1024)), "replay")
  const last = peers.read(recipient)
  assert.ok(last.cursor)
  peers.checkpoint(recipient, last.cursor)
  assert.deepEqual(peers.read(recipient, "start"), page)
} finally {
  peers.close()
  rmSync(root, { recursive: true, force: true })
}
