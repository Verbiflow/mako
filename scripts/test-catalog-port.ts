import assert from "node:assert/strict"
import { mkdtempSync, realpathSync } from "node:fs"
import type { Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { SessionCatalog, type ChildSource, type Thread, type ThreadPage } from "@mako/sessions"
import { serveCatalog } from "@mako/sessions/daemon"
import { CatalogPort } from "@mako/host/attribution/catalog-port"
import { removeScratch } from "./lib/remove-scratch.mjs"

/*
 * The attribution writer reads a session and its child agents from the catalog's reader itself, over a real served
 * catalog, and through the host only while there is no such reader or once it goes away mid-read.
 */

const ref = { harness: "codex", path: "/fixture/session.jsonl", nativeId: "fixture", title: "Fixture", createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z" }

/** A catalog of one session of two pages, that can be told to end instead of answering. */
class OneSession extends SessionCatalog {
  asked = 0
  dying: (() => void) | undefined
  override async page(path: string, before?: number): Promise<ThreadPage | null> {
    this.asked++
    if (this.dying) {
      this.dying()
      return new Promise(() => {})
    }
    if (path !== ref.path) return null
    const start = before === undefined ? 1 : 0
    return { ref, entries: [{ type: "text", id: `${start}`, text: `entry ${start}` }], start, total: 2, hasEarlier: start > 0 }
  }
  override async children(path: string) {
    this.asked++
    return path === ref.path ? { parent: { harness: ref.harness, nativeId: ref.nativeId, path }, children: [] } : null
  }
}

/** The host's catalog, as the port falls back to it. */
function hostCatalog() {
  const asked: string[] = []
  const thread: Thread = { ref, entries: [] }
  const source: ChildSource = {
    children: (path) => { asked.push(`children ${path}`); return Promise.resolve(null) },
    open: (path) => { asked.push(`open ${path}`); return Promise.resolve(thread) },
  }
  return { asked, source }
}

test("sessions are read from the catalog's own reader, and from the host only without one or once it ends", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-catalog-port-")))
  const socket = join(root, "reader.sock")
  const catalog = new OneSession([], { readOnly: true })
  const server = await serveCatalog(catalog, socket)
  const links: Socket[] = []
  server.on("connection", (link) => links.push(link))
  const host = hostCatalog()
  let address: string | undefined
  const port = new CatalogPort(() => address, host.source)
  try {
    assert.equal(await port.children(ref.path), null)
    assert.deepEqual(host.asked, [`children ${ref.path}`], "no reader of its own yet: the host is asked")

    address = socket
    host.asked.length = 0
    assert.equal((await port.children(ref.path))?.parent.nativeId, ref.nativeId)
    const thread = await port.open(ref.path)
    assert.deepEqual(thread?.entries.map((entry) => entry.id), ["0", "1"], "both pages, in order")
    assert.equal(await port.open("/fixture/missing.jsonl"), null)
    assert.deepEqual(host.asked, [], "none of it through the host")
    assert.ok(catalog.asked >= 4, "the reader answered")

    // The reader ends while it reads: that read is the host's, and so is everything until there's a reader again.
    catalog.dying = () => links.forEach((link) => link.destroy())
    assert.deepEqual((await port.open(ref.path))?.entries, [], "the read that was cut off is the host's")
    assert.deepEqual(host.asked, [`open ${ref.path}`])
    server.close()
    assert.deepEqual((await port.open(ref.path))?.entries, [], "nothing listens there now")
    assert.equal(host.asked.length, 2)
  } finally {
    port.close()
    server.close()
    removeScratch(root)
  }
})
