import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { SessionCatalog } from "../dist/catalog.js"
import { CodexProvider } from "../dist/providers/codex.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { streamPath, streamsRoot } from "../dist/record-streams.js"

/**
 * A harness that holds its session file open while it writes (Codex's rollout, Mako's own driver stream) is heard on
 * Windows and Linux at every write, as a `change`, and on macOS not until it closes the file. Each write heard became a
 * row move and a capture: a Windows owner moved a Codex row and captured its session about seven times as often as a
 * Mac doing the same turns, and pushed each capture to the account. Fed the sequence a Windows watch reports, the
 * catalog looks at such a file at once and then at most once a pace, as a Mac's look at its active sessions does; a
 * file that appears, one something follows, and the last write all go on being heard.
 */

const PACE_MS = 600
const nativeStores = new NativeStores(false)

/** The catalog's watches, fed by the test as a Windows watch reports writes: one `change`, often two, for each. */
class FedWatches {
  roots = new Map()
  watchRoot(root, onChange) {
    this.roots.set(root, onChange)
    return { close: () => this.roots.delete(root) }
  }
  hear(path, heard) {
    for (const [root, onChange] of this.roots) if (path.startsWith(root + sep)) onChange(path, heard)
  }
}

async function until(check, what, ms = 5_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(10)
  }
  assert.fail(`timed out waiting for ${what}`)
}

const home = await mkdtemp(join(tmpdir(), "mako-held-writes-"))
const measured = []
try {
  const dated = join(home, ".codex", "sessions", "2026", "12", "24")
  await mkdir(dated, { recursive: true })
  const line = (type, payload) => `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`
  const message = (role, text) => line("response_item", { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] })
  const rollout = (id) => join(dated, `rollout-2026-12-24T10-00-00-${id}.jsonl`)
  const begin = (id, prompt) => line("session_meta", { id, cwd: home }) + line("turn_context", { model: "gpt-5.6-sol" }) + message("user", prompt)
  const state = new DatabaseSync(join(home, ".codex", "state_5.sqlite"))
  state.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, updated_at_ms INTEGER, thread_source TEXT, rollout_path TEXT)")
  const busy = "01a0f000-0000-7000-8000-000000000001"
  const watched = "01a0f000-0000-7000-8000-000000000002"
  for (const [id, title] of [[busy, "Work through the card"], [watched, "Watch this one"]]) {
    state.prepare("INSERT INTO threads VALUES (?, NULL, ?, ?, ?, 'user', ?)").run(id, title, home, Date.now(), rollout(id))
    await writeFile(rollout(id), begin(id, title))
  }
  state.close()

  const watches = new FedWatches()
  const recordsPath = join(home, "mako-records")
  const catalog = new SessionCatalog([new CodexProvider(nativeStores, home)], { recordsPath, recordsHome: home, watches, writePaceMs: PACE_MS })
  const moves = new Map()
  catalog.onEvent((event) => {
    if (event.type === "updated" || event.type === "added") moves.set(event.ref.path, [...(moves.get(event.ref.path) ?? []), { at: Date.now(), bytes: event.ref.bytes }])
  })
  // What a capture is asked for, whatever asks: a row that moved, or a driver's stream written.
  const asked = []
  const records = catalog["records"]
  const wrote = records.wrote.bind(records)
  records.wrote = (ref) => {
    asked.push({ at: Date.now(), path: ref.path })
    wrote(ref)
  }
  await catalog.scan()
  catalog.startWatching()
  await until(() => watches.roots.size > 0, "the roots are watched")

  /** One write as Codex makes it, heard as Windows hears it: a `change`, and for every other one a second. */
  let writes = 0
  const write = async (path, text) => {
    await appendFile(path, text)
    watches.hear(path, "change")
    if (writes++ % 2 === 0) watches.hear(path, "change")
  }

  // Turns as a Codex reply writes them: a few items at a time, a pause while the model streams, then the next few.
  const started = Date.now()
  for (let burst = 0; burst < 20; burst++) {
    for (let item = 0; item < 4; item++) {
      await write(rollout(busy), message("assistant", `Item ${item} of burst ${burst}.`))
      await delay(5)
    }
    await delay(100)
  }
  const span = Date.now() - started
  const last = (await stat(rollout(busy))).size
  await until(() => moves.get(rollout(busy))?.at(-1)?.bytes === last, "the last write's row move, within a pace", PACE_MS * 4)
  const busyMoves = moves.get(rollout(busy)).length
  // A Mac hears none of these writes and looks at its active sessions every pace: one move a pace, at most.
  const macLike = Math.ceil(span / PACE_MS) + 1
  measured.push(`80 writes in 20 bursts over ${span} ms, heard ${writes + Math.ceil(writes / 2)} times: ${busyMoves} row moves (a Mac's look: at most ${macLike})`)
  assert.ok(busyMoves <= macLike, `the busy session's row moved ${busyMoves} times in ${span} ms, more than once a pace (${macLike})`)
  const busyAsks = asked.filter((each) => each.path === rollout(busy)).length
  assert.ok(busyAsks <= macLike, `its capture was asked for ${busyAsks} times, more than once a pace`)
  const gaps = moves.get(rollout(busy)).slice(1).map((move, index) => move.at - moves.get(rollout(busy))[index].at)
  assert.ok(gaps.every((gap) => gap >= PACE_MS - 50), `row moves came closer than a pace: ${gaps.join(", ")} ms`)

  // The first write after a quiet pace is looked at at once: a session that starts moving shows that it did.
  await delay(PACE_MS + 50)
  const before = moves.get(rollout(busy)).length
  const quietWrite = Date.now()
  await write(rollout(busy), message("assistant", "Back after a pause."))
  await until(() => moves.get(rollout(busy)).length > before, "a write after a quiet pace", PACE_MS / 2)
  measured.push(`a write after a quiet pace moved its row in ${moves.get(rollout(busy)).at(-1).at - quietWrite} ms`)

  // A session something follows is read at every write, as now: its reader shows each item as it lands.
  const arrived = []
  const unfollow = catalog.follow(rollout(watched), (await stat(rollout(watched))).size, (entries) => arrived.push({ at: Date.now(), count: entries.length }))
  await delay(50)
  const latencies = []
  for (let burst = 0; burst < 5; burst++) {
    const wroteAt = Date.now()
    const had = arrived.length
    await write(rollout(watched), message("assistant", `Followed item ${burst}.`))
    await until(() => arrived.length > had, `followed item ${burst}`, PACE_MS / 2)
    latencies.push(arrived.at(-1).at - wroteAt)
    await delay(60)
  }
  unfollow()
  measured.push(`a followed session's items arrived ${latencies.join(", ")} ms after each write`)

  // A session that appears is listed at once.
  const fresh = "01a0f000-0000-7000-8000-000000000003"
  const appearedAt = Date.now()
  await writeFile(rollout(fresh), begin(fresh, "A new session"))
  watches.hear(rollout(fresh), "rename")
  await until(() => moves.get(rollout(fresh))?.length, "a new session's row", PACE_MS / 2)
  measured.push(`a new session was listed ${moves.get(rollout(fresh))[0].at - appearedAt} ms after it appeared`)

  // A driver's stream, which Mako's own driver holds open while a turn streams, is captured as often and no more.
  const streams = streamsRoot(recordsPath)
  const stream = streamPath(streams, "codex", "2026-12-24T10-01-00-000Z-conversation.jsonl", busy)
  await mkdir(join(streams, "codex"), { recursive: true })
  await writeFile(stream, `${JSON.stringify({ capture: 1, harness: "codex", conversation: "conversation", session: { threadId: busy } })}\n`)
  await delay(PACE_MS + 50)
  const streamStart = asked.length
  const streamStarted = Date.now()
  for (let frame = 0; frame < 60; frame++) {
    await write(stream, `${JSON.stringify({ at: new Date().toISOString(), message: { method: "item/agentMessage/delta", params: { delta: `word${frame} ` } } })}\n`)
    await delay(20)
  }
  const streamSpan = Date.now() - streamStarted
  await delay(PACE_MS + 100)
  const streamAsks = asked.length - streamStart
  const streamBound = Math.ceil(streamSpan / PACE_MS) + 1
  measured.push(`60 stream frames over ${streamSpan} ms: ${streamAsks} captures asked (at most ${streamBound})`)
  assert.ok(streamAsks >= 1, "the stream's writes are captured")
  assert.ok(streamAsks <= streamBound, `a held stream asked for ${streamAsks} captures in ${streamSpan} ms, more than once a pace (${streamBound})`)
  assert.equal(asked.at(-1).path, rollout(busy), "a stream's capture is its session's")
  assert.ok(asked.at(-1).at >= streamStarted + streamSpan - 50, "and the last one comes after the last frame")

  await catalog.stop()
  console.log(`held writes: paced to one look a pace, first and last writes heard, followed and new sessions at once\n  ${measured.join("\n  ")}`)
} finally {
  await rm(home, { recursive: true, force: true })
}
