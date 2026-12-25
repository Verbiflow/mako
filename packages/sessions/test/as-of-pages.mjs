import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { SessionCatalog } from "../dist/catalog.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { homePlace, SAVED_HISTORY_READERS } from "../dist/readers.js"

/**
 * A page as Mako had captured a session by a time (`ThreadPageOptions.asOf`) is that capture's, newest page and
 * earlier, whatever the session holds now: a conversation that went on in another session reads back the span it
 * continues so (`historyAsOf`). Read through a real catalog over its record store, not a stub.
 */
const sessionId = "4f6c1d2e-0000-4000-8000-0000000000ab"
const root = await mkdtemp(join(tmpdir(), "mako-as-of-pages-"))
const stores = new NativeStores(false)
try {
  const home = join(root, "home")
  const project = join(home, ".claude", "projects", "-work")
  await mkdir(project, { recursive: true })
  const path = join(project, `${sessionId}.jsonl`)
  const at = (turn, step) => new Date(Date.UTC(2026, 9, 14, 2, 0, 0) + turn * 60_000 + step * 1000).toISOString()
  /** One turn as Claude Code writes it: a prompt, then its answer. */
  const turn = (index) => [
    { sessionId, version: "2.1.295", cwd: home, type: "user", uuid: `t${index}-u`, parentUuid: index ? `t${index - 1}-a` : undefined, timestamp: at(index, 0),
      message: { role: "user", content: `Question ${index}` } },
    { sessionId, version: "2.1.295", cwd: home, type: "assistant", uuid: `t${index}-a`, parentUuid: `t${index}-u`, timestamp: at(index, 1),
      message: { role: "assistant", content: [{ type: "text", text: `Answer ${index}` }] } },
  ].map((row) => `${JSON.stringify(row)}\n`).join("")
  const words = (entries) => entries.map((entry) => entry.text)
  await writeFile(path, [0, 1, 2].map(turn).join(""))
  const catalog = new SessionCatalog(SAVED_HISTORY_READERS.map((reader) => reader(stores, homePlace(home))), {
    recordsPath: join(root, "records"), recordsHome: home, cachePath: join(root, "cache.json"), viewsPath: join(root, "views"),
    readBack: { readers: SAVED_HISTORY_READERS, stores },
  })
  try {
    await catalog.scan()
    assert.equal(await catalog.hold(path), true, "the store holds the session's first three turns")
    const captured = (await catalog.page(path)).entries
    assert.deepEqual(words(captured), ["Question 0", "Answer 0", "Question 1", "Answer 1", "Question 2", "Answer 2"])
    // Mako's capture is done by now, to the millisecond; the session goes on after it.
    const asOf = Date.now()
    await delay(20)
    await appendFile(path, [3, 4].map(turn).join(""))
    await catalog.scan()
    assert.equal(await catalog.hold(path), true, "the store holds the session as it went on")
    assert.equal((await catalog.page(path)).total, 10, "the current page holds every turn")

    const newest = await catalog.page(path, undefined, 2, { asOf })
    assert.ok(newest, "the session as Mako had captured it reads back")
    assert.equal(newest.total, captured.length, `as of the first capture, the session holds its first three turns (${newest.total})`)
    assert.deepEqual(words(newest.entries), ["Question 2", "Answer 2"], "its newest page is the capture's")
    // Earlier pages, as `captureNativeHistory` reads them back: each as of the same time.
    const entries = [...newest.entries]
    for (let page = newest; page.hasEarlier; ) {
      page = await catalog.page(path, page.start, 2, { asOf })
      assert.ok(page, "an earlier page as of the time reads back")
      assert.equal(page.total, captured.length, "an earlier page is the same capture's")
      entries.unshift(...page.entries)
    }
    assert.deepEqual(words(entries), words(captured), "page by page, the capture as it was")
  } finally {
    await catalog.stop()
  }
  console.log("As-of pages: a session read as Mako had captured it by a time is that capture, newest page and earlier, through the catalog")
} finally {
  stores.close?.()
  await rm(root, { recursive: true, force: true })
}
