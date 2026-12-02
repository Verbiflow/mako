import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { MessageChannel } from "node:worker_threads"
import { REDACT_MIN_CHARS } from "@mako/protocol/variables"
import { SessionCatalog } from "../dist/catalog.js"
import { connectDaemonPort, serveCatalogOnPort } from "../dist/daemon.js"
import { heldFolder, HeldPrints, HeldPrintsWriter, HeldRedaction, maskFor, printKey, printsOf, RETIRED_PER_NAME } from "../dist/held-redaction.js"
import { CodexProvider } from "../dist/providers/codex.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { hiddenView, ThreadView } from "../dist/view-cache.js"

/*
 * The values a host holds are hidden in what Mako keeps and serves of a session, and the harness's own file keeps them:
 * found by their prints alone, masked to their own length in the record store (so appends and restores line up with
 * the harness's file), named in what a host or a copy reads.
 */

const SECRET = "postgres://app-hunter2-correct-horse.db.internal:5432/main"
const QUOTED = 'pa"ss\\word-42'
const LATER = "sk-live-0123456789abcdef"

async function until(check, what, ms = 10_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(20)
  }
  assert.fail(`timed out waiting for ${what}`)
}

async function stored(store, key) {
  const parts = []
  for await (const part of store.content("codex", key)) parts.push(part)
  return Buffer.concat(parts)
}

const root = await mkdtemp(join(tmpdir(), "mako-held-redaction-"))
try {
  const key = await printKey(join(root, "keys"))

  // Prints: the forms a value takes, none of them the value.
  {
    const prints = printsOf("DATABASE_URL", SECRET, key)
    assert.ok(prints.length >= 1)
    assert.ok(prints.every((print) => !JSON.stringify(print).includes("hunter2")), "a print holds nothing of the value")
    assert.deepEqual(printsOf("SHORT", "abcde", key), [], `a value under ${REDACT_MIN_CHARS} characters stays as it is`)
    assert.ok(printsOf("QUOTED", QUOTED, key).length >= 3, "a value JSON escapes is found as it is, escaped once and twice")
  }

  // Masking: in place, the same length, found across a stream's pieces, and named in a view.
  {
    const redaction = new HeldRedaction([...printsOf("DATABASE_URL", SECRET, key), ...printsOf("QUOTED", QUOTED, key)], key)
    const line = Buffer.from(`${JSON.stringify({ output: `connect ${SECRET} then ${QUOTED}`, twice: JSON.stringify({ arg: QUOTED }) })}\n`)
    const masked = redaction.mask(line)
    assert.equal(masked.length, line.length, "a mask is as long as what it hides")
    assert.ok(!masked.includes(SECRET) && !masked.includes("hunter2"), "the value is gone")
    assert.ok(!masked.toString().includes("ss\\\\word") && !masked.toString().includes("word-42"), "in its escaped forms too")
    assert.ok(masked.toString().includes("[DATABASE_URL hidden"), "the mask names it")
    assert.doesNotThrow(() => JSON.parse(masked.toString()), "a JSON line stays JSON")
    const plain = Buffer.from("nothing held here, just text")
    assert.equal(redaction.mask(plain), plain, "nothing held: the same bytes, no copy")
    assert.equal(maskFor("DATABASE_URL", 7).toString(), "*******", "too short for a name: stars")
    assert.equal(maskFor("DATABASE_URL", 16).toString(), "[DATABASE_URL**]", "room for the name alone")
    assert.equal(maskFor("A", 12).toString(), "[A hidden**]")

    // Cut anywhere, a stream masks as the whole does.
    for (const piece of [1, 3, 7, 16, 64]) {
      const pieces = []
      for (let at = 0; at < line.length; at += piece) pieces.push({ bytes: line.subarray(at, at + piece) })
      const out = []
      for await (const { bytes } of redaction.stream(pieces)) out.push(bytes)
      assert.equal(Buffer.concat(out).toString(), masked.toString(), `a stream in ${piece}-byte pieces`)
    }

    const view = redaction.hide({ entries: [{ text: `the url is ${SECRET}` }, { input: { command: `echo '${QUOTED}'` } }] })
    assert.equal(view.entries[0].text, "the url is [DATABASE_URL hidden]")
    assert.equal(view.entries[1].input.command, "echo '[QUOTED hidden]'")
    // What a reading copy writes, which the account takes: each entry's JSON with the value named.
    const thread = { ref: { harness: "codex", nativeId: "n", path: "/p", title: "t" }, entries: [{ id: "e1", type: "text", text: `it is ${SECRET}` }] }
    const shown = hiddenView(new ThreadView(thread, "build"), redaction)
    assert.ok(!(await shown.json(0, 1)).map((line) => Buffer.from(line).toString()).join("").includes("hunter2"), "a copy's lines")
    assert.ok(!JSON.stringify(shown.page(undefined, 10, {})).includes("hunter2") && !JSON.stringify(shown.thread()).includes("hunter2"), "a view's pages and thread")
    assert.equal(hiddenView(shown, null), shown, "nothing held: the view itself")
    const row = redaction.maskRow({ id: 1n, text: `say ${SECRET}`, blob: new Uint8Array(Buffer.from(`bytes ${SECRET}`)), none: null })
    assert.ok(!row.text.includes(SECRET) && !Buffer.from(row.blob).includes(SECRET) && row.id === 1n && row.none === null, "a row's text and bytes")
  }

  // A host's prints: what it holds and, a bounded number a name, what it held.
  {
    const folder = join(root, "held-writer")
    const writer = new HeldPrintsWriter(folder, "host-a")
    await writer.hold([{ name: "DATABASE_URL", value: SECRET }])
    const file = await readFile(join(folder, "host-a.json"), "utf8")
    assert.ok(!file.includes("hunter2") && !file.includes(SECRET), "the file holds no value")
    await writer.hold([])
    const retired = new HeldRedaction(await writer.prints(), await writer.key())
    assert.ok(!retired.mask(Buffer.from(SECRET)).includes("hunter2"), "a value no longer held is still hidden")
    for (let index = 0; index < RETIRED_PER_NAME + 4; index += 1) {
      await writer.hold([{ name: "ROTATED", value: `rotated-value-${index}` }])
      await delay(2)
    }
    await writer.hold([])
    const kept = new Set((await writer.prints()).filter((print) => print.name === "ROTATED").map((print) => print.digest))
    assert.ok(kept.size <= RETIRED_PER_NAME, `a name keeps at most ${RETIRED_PER_NAME} values' prints`)
    const now = new HeldRedaction(await writer.prints(), await writer.key())
    assert.ok(!now.mask(Buffer.from(`rotated-value-${RETIRED_PER_NAME + 3}`)).includes("rotated"), "the newest retired are kept")
    // A host started again reads what it held as retired.
    const again = new HeldPrintsWriter(folder, "host-a")
    assert.ok((await again.prints()).some((print) => print.name === "DATABASE_URL"))
  }

  // A capture: the record store hides the value; the harness's file keeps it; a restore lines the two up.
  {
    const home = join(root, "home")
    const id = "01a0e74f-b716-77a2-8b46-71174540cd63"
    const dated = join(home, ".codex", "sessions", "2026", "12", "02")
    const live = join(dated, `rollout-2026-12-02T02-19-16-${id}.jsonl`)
    await mkdir(dated, { recursive: true })
    const line = (type, payload) => `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`
    const message = (role, text) => line("response_item", { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] })
    await writeFile(live, line("session_meta", { id, cwd: home }) + message("user", "Print the database url"))
    const state = new DatabaseSync(join(home, ".codex", "state_5.sqlite"))
    state.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, updated_at_ms INTEGER, thread_source TEXT, rollout_path TEXT)")
    state.prepare("INSERT INTO threads VALUES (?, NULL, ?, ?, ?, 'user', ?)").run(id, `Print ${SECRET}`, home, Date.now(), live)
    state.close()
    const recordsPath = join(home, "mako-records")
    const writer = new HeldPrintsWriter(heldFolder(recordsPath), "host-test")
    await writer.hold([{ name: "DATABASE_URL", value: SECRET }])

    const nativeStores = new NativeStores(false)
    const catalog = new SessionCatalog([new CodexProvider(nativeStores, home)], { recordsPath, recordsHome: home })
    await catalog.scan()
    const look = new RecordStore(recordsPath, nativeStores, { held: null })
    await appendFile(live, message("assistant", `It is ${SECRET}`))
    await catalog.scan({ emitChanges: true })
    await until(() => look.sessions().length === 1, "the first capture")
    const [unit] = look.units("codex", id).filter((candidate) => candidate.role === "file" && candidate.key.endsWith(".jsonl"))
    assert.ok(unit)
    let held = await stored(look, unit.key)
    let native = await readFile(live)
    assert.ok(native.includes(SECRET), "the harness's own file keeps what its agent printed")
    assert.ok(!held.includes(SECRET) && !held.includes("hunter2"), "the record store's copy hides it")
    assert.equal(held.length, native.length, "the copy is the file's length")
    for (const each of look.units("codex", id)) assert.ok(!(await stored(look, each.key)).includes("hunter2"), `no unit holds it: ${each.key.slice(0, 60)}`)
    assert.ok(!(look.listing("codex", id) ?? "").includes("hunter2"), "nor the rail's row kept with it")

    // A line half written is taken once whole, never its first part.
    const half = message("assistant", `again ${SECRET} done`)
    const cut = half.indexOf("hunter2") + 3
    await appendFile(live, half.slice(0, cut))
    await catalog.scan({ emitChanges: true })
    await delay(600)
    held = await stored(look, unit.key)
    assert.ok(!held.includes("hun"), "the start of a value being written isn't taken")
    await appendFile(live, half.slice(cut))
    await catalog.scan({ emitChanges: true })
    native = await readFile(live)
    await until(async () => (await stored(look, unit.key)).length === native.length, "the whole line")
    held = await stored(look, unit.key)
    assert.ok(!held.includes("hunter2"))
    assert.ok(look.versions("codex", unit.key).slice(1).every((version) => version.kind === "append"), "each later capture appends")

    // A value retired (changed, or its Thread ended) stays hidden in what's captured after.
    await writer.hold([{ name: "API_KEY", value: LATER }])
    await appendFile(live, message("assistant", `old ${SECRET} and new ${LATER}`))
    await catalog.scan({ emitChanges: true })
    native = await readFile(live)
    await until(async () => (await stored(look, unit.key)).length === native.length, "the capture after the change")
    held = await stored(look, unit.key)
    assert.ok(!held.includes(SECRET) && !held.includes(LATER), "the retired value and the new one are hidden")

    // What a host reads of it, over the daemon's wire, names it.
    const channel = new MessageChannel()
    const served = serveCatalogOnPort(catalog, channel.port2, { memoryGuard: false })
    const over = await connectDaemonPort(channel.port1, 2_000)
    const page = await over.page(live, undefined, 50)
    const text = JSON.stringify(page)
    assert.ok(!text.includes("hunter2") && !text.includes(LATER), "a page a host reads hides it")
    assert.ok(text.includes("[DATABASE_URL hidden]") && text.includes("[API_KEY hidden]"), "as its name")
    const opened = JSON.stringify(await over.open(live))
    assert.ok(!opened.includes("hunter2"), "an open thread too")
    served.close()
    channel.port1.close()

    // A restore into a home with nothing: the masked copy. Into one that kept the value: an append, not a divergence.
    const elsewhere = join(root, "elsewhere")
    await mkdir(elsewhere, { recursive: true })
    const fresh = await look.restore({ harness: "codex", nativeId: id, home: elsewhere })
    assert.equal(fresh.diverged.length, 0)
    const restoredPath = live.replace(home, elsewhere)
    assert.ok(!(await readFile(restoredPath)).includes("hunter2"), "a restored copy hides the value")
    const behind = join(root, "behind")
    const behindPath = live.replace(home, behind)
    await mkdir(join(behindPath, ".."), { recursive: true })
    const lines = native.toString().split("\n")
    await writeFile(behindPath, `${lines.slice(0, 3).join("\n")}\n`)
    assert.ok((await readFile(behindPath)).includes(SECRET))
    const restoring = new RecordStore(recordsPath, nativeStores)
    const report = await restoring.restore({ harness: "codex", nativeId: id, home: behind })
    assert.deepEqual(report.diverged, [], "a file that kept the value is the version Mako holds of it")
    assert.ok(report.actions.some((action) => action.action === "append"), "the rest is appended")
    const after = await readFile(behindPath)
    assert.equal(after.length, native.length)
    assert.ok(after.subarray(0, 40).toString() === native.subarray(0, 40).toString() && after.includes(SECRET), "its own lines are kept as they were")
    await restoring.close()
    await catalog.stop()
    await look.close()
  }

  // A cloud machine's placed values are read where they are; nothing held, nothing read.
  {
    const records = join(root, "machine-records")
    const placed = join(root, "placed")
    await mkdir(placed, { recursive: true })
    const reader = new HeldPrints(records, { placed })
    assert.equal(await reader.current(), null, "nothing held: no redaction at all")
    await writeFile(join(placed, "GITHUB_TOKEN"), "ghp_abcdefghijklmnop")
    await writeFile(join(placed, "SHORT"), "abc")
    await delay(600)
    const redaction = await reader.current()
    assert.ok(redaction)
    assert.ok(!redaction.mask(Buffer.from("token ghp_abcdefghijklmnop")).includes("ghp_"))
    assert.ok(!(await readdir(heldFolder(records))).some((name) => name !== "key.json"), "a machine's placed values leave no prints behind")
  }
  console.log("held-redaction: ok")
} finally {
  await rm(root, { recursive: true, force: true })
}
