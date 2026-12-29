import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { NotebookAnswer, NotebookChange } from "@mako/protocol/automation-notebooks"
import { AutomationNotebooks } from "@mako/host/workspaces/automation-notebooks"
import { memoryPath } from "@mako/host/workspaces/automation-memory"

const root = await mkdtemp(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "notebooks-"))
try {
  let remote: NotebookAnswer = { revision: 0, book: null }
  let key: string | undefined
  let writes = 0
  let lost = false
  let competing = false
  let online = true
  let owner = "account"
  let signedOut = false
  let leave = false
  const receipts = new Map<number, string>()
  async function exchange(slot: string, change?: NotebookChange): Promise<NotebookAnswer> {
    if (!online) throw new Error("offline")
    key ??= slot
    assert.equal(slot, key)
    if (leave) signedOut = true
    if (!change) return remote
    if (competing && remote.book) {
      competing = false
      remote = { revision: remote.revision + 1, book: { ...remote.book, text: "theirs" } }
    }
    if (change.base !== remote.revision) return { ...remote, applied: receipts.get(change.base) === change.op }
    if (change.action === "settle") return { ...remote, applied: false }
    writes++
    receipts.set(change.base, change.op)
    remote = { revision: change.base + 1, book: change.action === "write" ? { generation: change.generation, text: change.text } : null }
    if (lost) throw new Error("lost")
    return { ...remote, applied: true }
  }
  const check = () => { if (signedOut) throw new Error("signed out") }
  function client(device: string) {
    const notes = new AutomationNotebooks(join(root, device))
    notes.source = { account: () => ({ owner, enrollment: device, check, exchange }), portable: async () => "github.com/example/project/folder" }
    const target = { project: "/" + device, id: "weekly", approved: "approved" }
    const review = (action: Parameters<typeof notes.review>[2] = "review", token?: string) => notes.review(target, () => "inline " + device, action, token, check)
    const read = (revision?: string, offset?: number) => notes.access(target, "run", { action: "memory", offset, revision }, check)
    const append = (revision: string, text: string) => notes.access(target, "run", { action: "memory_edit", revision, text, find: "" }, check)
    const path = memoryPath(join(root, device), target.project, target.id)
    return { notes, target, review, read, append, path }
  }
  let a = client("first")
  const b = client("second")
  await mkdir(join(root, "first", "memory-v1"), { recursive: true })
  const oversized = "😀".repeat(17000)
  await writeFile(a.path, oversized)
  const over = await a.review()
  assert.equal(over.oversized, true)
  assert.equal(over.local, undefined)
  assert.equal(over.localBytes, Buffer.byteLength(oversized + "\ninline first"))
  await assert.rejects(a.review("import", over.token), /64 KiB/)
  assert.equal(writes, 0)
  assert.equal(await readFile(a.path, "utf8"), oversized)
  const text = "x".repeat(8191) + "😀\r\n"
  await writeFile(a.path, text)
  const preview = await a.review()
  assert.equal(writes, 0)
  await writeFile(a.path, text + "changed")
  await assert.rejects(a.review("import", preview.token))
  await writeFile(a.path, text)
  await a.review("import", preview.token)
  assert.equal(await b.read(), undefined)
  await b.review("join", (await b.review()).token)
  const first = (await b.read())!.page
  assert.equal(first.next, 8191)
  assert.equal(first.remainingBytes, 65536 - Buffer.byteLength(text + "\ninline first"))
  await assert.rejects(b.append(first.revision, "😀".repeat(16384)), /64 KiB/)
  assert.equal(writes, 1)
  assert.equal((await b.read())!.page.revision, first.revision)
  assert.equal(first.text + (await b.read(first.revision, first.next))!.page.text, text + "\ninline first")
  assert.equal((await b.review()).local, "inline second")
  lost = true
  await assert.rejects(a.append((await a.read())!.page.revision, "once"))
  a = client("first")
  lost = false
  assert.ok((await a.read())!.full.endsWith("once"))
  assert.equal(writes, 2)
  await assert.rejects(b.append(first.revision, "stale"))
  competing = true
  await assert.rejects(b.append((await b.read())!.page.revision, "mine"))
  const conflict = await b.review()
  assert.equal(conflict.remote, "theirs")
  assert.ok(conflict.draft?.endsWith("mine"))
  await assert.rejects(b.read())
  await b.review("accept", conflict.token)
  online = false
  await assert.rejects(b.read())
  online = true
  owner = "other"
  await assert.rejects(b.read())
  owner = "account"
  leave = true
  await assert.rejects(a.read(), /signed out/)
  leave = signedOut = false
  const stale = await a.review()
  await b.append((await b.read())!.page.revision, "new")
  await assert.rejects(a.review("forget", stale.token))
  await a.review("forget", (await a.review()).token)
  await assert.rejects(b.read())
  await a.review("empty", (await a.review()).token)
  await assert.rejects(b.read())
  assert.equal((await a.read())!.full, "")
  a.target.approved = "edited"
  await assert.rejects(a.read())
  await a.notes.retire(a.target.project, a.target.id)
  assert.equal(await a.read(), undefined)
  assert.equal(await readFile(a.path, "utf8"), text)
  console.log("Two isolated desktops, reviewed import, pages, conflicts, restart, sign-out, Forget and retirement passed.")
} finally {
  await rm(root, { recursive: true, force: true })
}
