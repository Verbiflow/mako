import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SessionCatalog } from "../dist/catalog.js"
import { ClaudeProvider } from "../dist/providers/claude.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { ThreadView, View } from "../dist/view-cache.js"

/**
 * Taking a session into the record store needs only its ref. Reading it whole for that built every entry of its view
 * at once: for a 104 MB Codex rollout, 4.6 s and 400 MB of heap in mako-syncd, which then retired over its memory
 * limit. A session the catalog hasn't listed yet is found by its view, which is never read whole.
 */
const root = await mkdtemp(join(tmpdir(), "mako-catalog-refs-"))
const wholeReads = []
for (const Kind of [View, ThreadView]) {
  const read = Kind.prototype.thread
  Kind.prototype.thread = function () {
    wholeReads.push(Kind.name)
    return read.call(this)
  }
}
try {
  const home = join(root, "home")
  const project = join(home, ".claude", "projects", "-work")
  await mkdir(project, { recursive: true })
  const catalog = new SessionCatalog([new ClaudeProvider(home, new NativeStores(false))], { recordsPath: join(root, "records"), viewsPath: join(root, "views"), recordsHome: home })
  // Listed before the session exists, so the catalog finds it only by its path.
  await catalog.scan()
  const id = "0b0e5a4c-1f53-4a52-9d34-5b8f2a3c6d71"
  const path = join(project, `${id}.jsonl`)
  let parent = null
  const line = (type, extra) => {
    const uuid = crypto.randomUUID()
    const text = `${JSON.stringify({ parentUuid: parent, isSidechain: false, userType: "external", cwd: "/work", sessionId: id, version: "2.1.200", type, uuid, timestamp: new Date().toISOString(), ...extra })}\n`
    parent = uuid
    return text
  }
  let text = ""
  for (let turn = 0; turn < 40; turn++) {
    text += line("user", { message: { role: "user", content: `question ${turn}` } })
    text += line("assistant", { message: { id: `m${turn}`, role: "assistant", model: "claude-x", content: [{ type: "text", text: `answer ${turn} `.repeat(200) }] } })
  }
  await writeFile(path, text)

  const page = await catalog.page(path, undefined, 10)
  assert.ok(page && page.total >= 80, "the session pages from its view")
  wholeReads.length = 0
  assert.equal(await catalog.hold(path), true, "the store takes the session")
  assert.deepEqual(wholeReads, [], "its ref came from its view, not from the session read whole")
  await catalog.stop()
  console.log("Catalog refs: a session not yet listed is held without reading its view whole")
} finally {
  await rm(root, { recursive: true, force: true })
}
