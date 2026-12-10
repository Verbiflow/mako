import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SessionCatalog } from "../dist/catalog.js"
import { CodexProvider } from "../dist/providers/codex.js"
import { GrokProvider } from "../dist/providers/grok.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { streamPath, streamsRoot } from "../dist/record-streams.js"
import { outdatedOf, outdatedText, ownResumeGate } from "../dist/record-writers.js"

/**
 * Mako's own build of a harness resumes a session in its harness's store natively only when nothing newer than it may
 * have written the session (`ownResumeGate`), for every harness alike. The person's own CLI shares the harness's home
 * with Mako's copy and is often newer than it, and some harnesses state the build that wrote a session only when it
 * began (Codex's `session_meta`, OpenCode's `version`) or never (Grok, Devin): a session Mako ran, then the person went
 * on with in a terminal, still names only Mako's build. The catalog finds the writes no launch of Mako's made
 * (`SessionCatalog.foreignWrites`): those after the newest stream of the session ended, or all of them for a session
 * Mako never ran.
 */

const own = { version: "1.0.98", interchangeable: { from: "1.0.90", through: "1.0.98" } }
const at = (iso) => Date.parse(iso)

// The rule, on its own.
{
  const mako = { record: [], observed: ["1.0.98"] }
  const after = at("2026-12-01T10:00:00Z")
  const last = at("2026-12-01T11:00:00Z")
  const newer = [{ version: "1.0.110", since: at("2026-11-30T09:00:00Z") }]

  assert.equal(ownResumeGate(mako, null, own, newer).kind, "same-or-newer", "only Mako's launches wrote it since: resumed natively, whatever the person has installed")
  assert.equal(ownResumeGate({ record: ["1.0.110"], observed: [] }, null, own).kind, "older", "a newer writer the records name is refused, as `restoreGate` refuses it")

  // Written after Mako's last launch, with nothing that names by what.
  const foreign = { after, last }
  const refused = ownResumeGate(mako, foreign, own, newer)
  assert.deepEqual(refused, { kind: "unproven", installed: "1.0.98", upTo: "1.0.110", evidence: "unknown" }, "a newer install of the person's was there before the last write: refused, as written by something up to it")
  assert.equal(outdatedText("Grok", outdatedOf(refused)), "Mako can't tell which Grok version wrote this session; it may have been as new as 1.0.110, and this Mac has Grok 1.0.98.")
  assert.equal(ownResumeGate(mako, foreign, own, [{ version: "1.0.110", since: at("2026-12-01T12:00:00Z") }]).kind, "same-or-newer", "the newer install arrived after the last write: an older build made it")
  assert.equal(ownResumeGate(mako, foreign, own, [{ version: "1.0.98" }, { version: "1.0.95" }]).kind, "same-or-newer", "no install of the person's is newer than Mako's")
  assert.equal(ownResumeGate(mako, foreign, { ...own, interchangeable: { from: "1.0.90", through: "1.0.110" } }, newer).kind, "same-or-newer", "within the span the harness measured, the older build reads the newer's sessions")
  assert.equal(ownResumeGate(mako, foreign, own, [{ version: "1.0.110" }]).kind, "unproven", "a newer install whose arrival isn't known could have written it")
  assert.equal(ownResumeGate(mako, foreign, own).kind, "same-or-newer", "no install of the person's at all: nothing newer could have")
  assert.equal(ownResumeGate(mako, foreign, null, newer).kind, "unknown", "an install whose version can't be read blocks nothing")

  // What the harness leaves beside its store, read as the resume asks.
  const log = (versions) => ({ source: "log", versions, why: "its log", at: last })
  assert.deepEqual(ownResumeGate(mako, { ...foreign, evidence: log(["1.0.98", "1.0.112"]) }, own), { kind: "older", wrote: { version: "1.0.112", source: "log" }, installed: "1.0.98" }, "a log naming a newer process refuses, even with no newer install left")
  assert.equal(ownResumeGate(mako, { ...foreign, evidence: log(["1.0.96"]) }, own, newer).kind, "same-or-newer", "a log naming only older processes resumes, though a newer install is there")
  const range = (upTo) => ({ source: "range", bound: "releases", upTo, why: "release dates", at: last })
  assert.equal(ownResumeGate(mako, { ...foreign, evidence: range("1.0.97") }, own, newer).kind, "same-or-newer", "nothing newer had been released by the last write")
  assert.deepEqual(ownResumeGate(mako, { ...foreign, evidence: range("1.0.105") }, own, newer), { kind: "unproven", installed: "1.0.98", upTo: "1.0.105", evidence: "range" }, "both bound it: the tighter is said")
  assert.equal(ownResumeGate(mako, { ...foreign, evidence: { source: "unknown", why: "nothing", at: last } }, own, []).kind, "same-or-newer")
  console.log("foreign writes: the rule refuses what a newer build may have written after Mako's last launch, and nothing else")
}

// The catalog finds those writes, on harnesses that state their writer only at a session's start (Codex) or never (Grok).
const stores = new NativeStores(false)
const home = await mkdtemp(join(tmpdir(), "mako-foreign-writes-"))
try {
  const line = (type, payload) => `${JSON.stringify({ timestamp: "2026-12-01T09:00:00.000Z", type, payload })}\n`
  const dated = join(home, ".codex", "sessions", "2026", "12", "01")
  await mkdir(dated, { recursive: true })
  const ran = "01a0e74f-b716-77a2-8b46-000000000001"
  const terminal = "01a0e74f-b716-77a2-8b46-000000000002"
  const rollout = (id) => join(dated, `rollout-2026-12-01T09-00-00-${id}.jsonl`)
  for (const id of [ran, terminal]) {
    await writeFile(rollout(id), line("session_meta", { id, cwd: home, cli_version: "0.173.0" }) + line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Hello" }] }))
    await utimes(rollout(id), new Date("2026-12-01T09:00:00Z"), new Date("2026-12-01T09:00:00Z"))
  }
  const records = join(home, "mako-records")
  const streams = streamsRoot(records)
  // Mako's launch of the first thread: its stream ends after the rollout's last write.
  const stream = streamPath(streams, "codex", "2026-12-01T08-59-00-000Z-launch", ran)
  await mkdir(join(streams, "codex"), { recursive: true })
  await writeFile(stream, [
    { capture: 1, harness: "codex", conversation: "c", session: { threadId: ran } },
    { at: "2026-12-01T08:59:01.000Z", runtime: "0.173.0", via: "initialize" },
    { at: "2026-12-01T09:00:02.000Z", ended: true },
  ].map((each) => JSON.stringify(each)).join("\n") + "\n")
  await utimes(stream, new Date("2026-12-01T09:00:02Z"), new Date("2026-12-01T09:00:02Z"))

  const catalog = new SessionCatalog([new CodexProvider(stores, home), new GrokProvider(home)], { recordsPath: records, recordsHome: home })
  await catalog.scan()
  assert.equal(await catalog.foreignWrites(rollout(ran)), null, "a session whose last write came before Mako's launch ended: no one else wrote it")
  assert.deepEqual(await catalog.foreignWrites(rollout(terminal)), { after: null, last: at("2026-12-01T09:00:00Z") }, "one Mako never ran: every write was another program's")

  // The record store takes the stream; the loose file goes, as the store's pruning removes it; the launch's end is still known.
  assert.equal(await catalog.hold(rollout(ran)), true)
  await rm(stream)
  assert.equal(await catalog.foreignWrites(rollout(ran)), null, "the end of a pruned stream is read from the record store")

  // The person goes on with it in their own, newer Codex an hour later: a resumed rollout gets no new `session_meta`.
  await appendFile(rollout(ran), line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "From the terminal" }] }))
  await utimes(rollout(ran), new Date("2026-12-01T10:00:00Z"), new Date("2026-12-01T10:00:00Z"))
  const foreign = await catalog.foreignWrites(rollout(ran))
  assert.deepEqual(foreign, { after: at("2026-12-01T09:00:02Z"), last: at("2026-12-01T10:00:00Z") }, "written after Mako's launch ended")
  const codexOwn = { version: "0.173.0" }
  assert.equal(ownResumeGate({ record: ["0.173.0"], observed: ["0.173.0"] }, foreign, codexOwn, [{ version: "0.180.0", since: at("2026-11-30T00:00:00Z") }]).kind, "unproven", "the records still name only Mako's build; the person's newer Codex refuses the native resume")

  // Grok states no version in its records; its unified log names the session and each process's version.
  const grok = join(home, ".grok")
  const id = "a6d6d943-0055-4cd1-82c1-f039e4637096"
  const folder = join(grok, "sessions", encodeURIComponent(home), id)
  await mkdir(folder, { recursive: true })
  await mkdir(join(grok, "logs"), { recursive: true })
  await writeFile(join(folder, "summary.json"), JSON.stringify({ info: { id, cwd: home }, session_summary: "", created_at: "2026-12-01T09:00:00.000Z", updated_at: "2026-12-01T10:00:00.000Z", current_model_id: "grok-4.6" }))
  await writeFile(join(folder, "updates.jsonl"), `${JSON.stringify({ timestamp: 1_796_115_600, method: "session/update", params: { sessionId: id, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Hello" } } } })}\n`)
  await writeFile(join(grok, "logs", "unified.jsonl"), [
    { ts: "2026-12-01T09:00:00.000Z", src: "shell", pid: 60339, ver: "1.0.98", lvl: "info", msg: "session.setup.phase", ctx: { method: "session/new", sessionId: id } },
    { ts: "2026-12-01T10:00:00.000Z", src: "shell", pid: 70001, ver: "1.0.110", lvl: "info", msg: "session.setup.phase", ctx: { method: "session/load", sessionId: id } },
  ].map((each) => JSON.stringify(each)).join("\n") + "\n")
  await catalog.scan()
  const grokForeign = await catalog.foreignWrites(join(folder, "updates.jsonl"))
  assert.deepEqual([grokForeign?.after, grokForeign?.evidence?.source, grokForeign?.evidence?.versions], [null, "log", ["1.0.98", "1.0.110"]], "its log is read as the resume asks")
  assert.deepEqual(ownResumeGate(null, grokForeign, own), { kind: "older", wrote: { version: "1.0.110", source: "log" }, installed: "1.0.98" }, "Grok 1.0.110 wrote it: Mako's 1.0.98 goes on from the transcript")
  console.log("foreign writes: the catalog finds writes after Mako's last launch from its streams, live or in the record store, with the harness's evidence")
} finally {
  await rm(home, { recursive: true, force: true })
}
