import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { BinaryWriter } from "@bufbuild/protobuf"
import {
  AntigravityProvider,
  ClaudeProvider,
  CodexProvider,
  CursorProvider,
  GrokProvider,
  OpenCodeProvider,
  type SessionProvider,
  type Thread,
  type ThreadRef,
} from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { DevinCliProvider } from "../packages/sessions/dist/providers/devin-cli.js"
import { emitClaudeSession, emitCodexSession, emitCursorSession, emitGrokSession } from "../packages/sessions/src/emit.ts"
import { agentWords, FROM_AGENTS, YOUR_FINS } from "@mako/host/contracts/children"
import { appendFinReports, type FinReportCard } from "@mako/host/contracts/fin-reports"
import { controlNote, notedPrompt } from "@mako/host/base/control-launch"
import { CHANGED_LINE } from "@mako/host/conversations/control-cadence"

/**
 * A prompt Mako sends on its own reads back as Mako's from every harness's saved history, whatever Mako's note put in
 * front of it. The host draws a prompt live from its request, which never holds the note; once a conversation's
 * history is read from its session (`baseSource`, or after a restart), each harness's own reader gives the prompt as
 * the harness kept it, note included, and the transcript knows a Fin's wake by its header coming first (`agentWords`).
 * On 2026-12-08 an Antigravity lead's wake behind a "Changed since" note drew as the person's message: its reader was
 * the one that left the note on. Each harness here keeps a session written in its own store format, the way that
 * harness stores a prompt, and is read back by its own reader.
 */

const nativeStores = new NativeStores(false)
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-prompts-saved-")))
const home = join(root, "home")
const CWD = "/tmp/mako-prompts-saved-project"

const report: FinReportCard = { report: "r-1", fin: "fin-1", name: "track3-rendering-infra", harness: "antigravity", status: "done", line: "Completed the real-GPU Track 3 run." }
const WAKE = appendFinReports([FROM_AGENTS, "1 finished:", `  • "track3-rendering-infra" (Antigravity) done: Completed the real-GPU Track 3 run.`].join("\n"), [report])
const PERSON = "Check the rig's position against the reference."
// As Mako sends a prompt once a standing line changed since the process last heard its note (`standingLines`).
const NOTE = controlNote([CHANGED_LINE, "Browser and computer use: use the js tool on the mako-computer MCP server."])
assert.ok(NOTE)
const sent = (text: string) => notedPrompt(NOTE, text)
assert.ok(sent(WAKE).startsWith("<mako-local-control>\n"), "the note goes ahead of the wake")
assert.equal(agentWords(sent(WAKE)), undefined, "left on, the note hides the wake's header")

function thread(harness: string): Thread {
  return {
    ref: { harness, nativeId: `source-${harness}`, path: `/tmp/source-${harness}.jsonl`, cwd: CWD, title: harness },
    entries: [
      { type: "user", id: "u1", at: Date.parse("2026-12-08T09:00:00.000Z"), text: sent(PERSON) },
      { type: "text", id: "a1", at: Date.parse("2026-12-08T09:00:05.000Z"), text: "Looking." },
      { type: "user", id: "u2", at: Date.parse("2026-12-08T09:10:00.000Z"), text: sent(WAKE) },
      { type: "text", id: "a2", at: Date.parse("2026-12-08T09:10:05.000Z"), text: "Track 3 is in." },
    ],
  }
}

async function rows(provider: SessionProvider): Promise<ThreadRef[]> {
  const refs = await Promise.all((await provider.discover()).map((file) => provider.peek(file)))
  return refs.filter((ref): ref is ThreadRef => ref !== null)
}

function devinStore(): void {
  const directory = join(home, ".local", "share", "devin", "cli")
  mkdirSync(directory, { recursive: true })
  const database = new DatabaseSync(join(directory, "sessions.db"))
  try {
    database.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, hidden INTEGER NOT NULL, last_activity_at INTEGER NOT NULL,
        working_directory TEXT NOT NULL, model TEXT NOT NULL, title TEXT NOT NULL, created_at INTEGER NOT NULL, main_chain_id INTEGER);
      CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, node_id INTEGER NOT NULL,
        parent_node_id INTEGER, chat_message TEXT NOT NULL, created_at INTEGER NOT NULL);`)
    database.prepare("INSERT INTO sessions VALUES ('devin-a', 0, 40, ?, 'swe-1-5', 'Devin', 10, 4)").run(CWD)
    const message = database.prepare("INSERT INTO message_nodes VALUES (?, 'devin-a', ?, ?, ?, ?)")
    const said: [string, string][] = [["user", sent(PERSON)], ["assistant", "Looking."], ["user", sent(WAKE)], ["assistant", "Track 3 is in."]]
    said.forEach(([role, content], index) => message.run(index + 1, index + 1, index === 0 ? null : index, JSON.stringify({ role, content }), 10 + index))
  } finally {
    database.close()
  }
}

function openCodeStore(): void {
  const directory = join(home, ".local", "share", "opencode")
  mkdirSync(directory, { recursive: true })
  const database = new DatabaseSync(join(directory, "opencode.db"))
  try {
    database.exec(`
      CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, name TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
      CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, directory TEXT NOT NULL, title TEXT NOT NULL,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);`)
    database.prepare("INSERT INTO project VALUES ('project', ?, 'Project', 1000, 1000)").run(CWD)
    database.prepare("INSERT INTO session VALUES ('ses_a', 'project', NULL, ?, 'OpenCode', 1000, 2000, NULL)").run(CWD)
    const message = database.prepare("INSERT INTO message VALUES (?, 'ses_a', ?, ?, ?)")
    const part = database.prepare("INSERT INTO part VALUES (?, ?, 'ses_a', ?, ?, ?)")
    const said: [string, string][] = [["user", sent(PERSON)], ["assistant", "Looking."], ["user", sent(WAKE)], ["assistant", "Track 3 is in."]]
    said.forEach(([role, text], index) => {
      const at = 1000 + index * 100
      message.run(`msg_${index}`, at, at, JSON.stringify({ role, time: { created: at, ...role === "assistant" && { completed: at + 50 } } }))
      part.run(`prt_${index}`, `msg_${index}`, at, at, JSON.stringify({ type: "text", text }))
    })
  } finally {
    database.close()
  }
}

/** agy's store: a conversation's `steps`, protobuf as agy 1.5.22 keeps a prompt (14: its input 19, the words 2) and a reply (15: 20, 8). */
function antigravityStore(): string {
  const message = (build: (writer: BinaryWriter) => void) => {
    const writer = new BinaryWriter()
    build(writer)
    return writer.finish()
  }
  const step = (kind: number, body: (writer: BinaryWriter) => void) => message((w) => {
    w.uint32(8).int32(kind).uint32(32).int32(3)
    body(w)
  })
  const prompt = (text: string) => step(14, (w) => w.uint32(154).bytes(message((input) => input.uint32(18).string(text))))
  const reply = (text: string) => step(15, (w) => w.uint32(162).bytes(message((said) => said.uint32(66).string(text))))
  const data = join(home, ".gemini", "antigravity-cli")
  const store = join(data, "conversations")
  mkdirSync(store, { recursive: true })
  const nativeId = "22410f1b-0000-4000-8000-000000000001"
  const path = join(store, `${nativeId}.db`)
  const db = new DatabaseSync(path)
  db.exec("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob, metadata blob)")
  const insert = db.prepare("INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, 3, ?)")
  ;[prompt(sent(PERSON)), reply("Looking."), prompt(sent(WAKE)), reply("Track 3 is in.")].forEach((payload, idx) => insert.run(idx, idx % 2 ? 15 : 14, payload))
  db.close()
  const summaries = new DatabaseSync(join(data, "conversation_summaries.db"))
  summaries.exec("CREATE TABLE conversation_summaries (conversation_id text, title text, preview text, workspace_uris text, last_modified_time text, step_count integer)")
  summaries.prepare("INSERT INTO conversation_summaries VALUES (?, 'Track 3', '', ?, '2026-12-08T09:10:05Z', 4)").run(nativeId, JSON.stringify([`file://${CWD}`]))
  summaries.close()
  return path
}

try {
  const claude = await emitClaudeSession(nativeStores, thread("claude"), { cwd: CWD, home })
  const codex = await emitCodexSession(nativeStores, thread("codex"), { cwd: CWD, home })
  const grok = await emitGrokSession(nativeStores, thread("grok"), { cwd: CWD, home })
  const cursor = await emitCursorSession(nativeStores, thread("cursor"), { cwd: CWD, home })
  devinStore()
  openCodeStore()
  const agy = antigravityStore()
  const devin = new DevinCliProvider(nativeStores, home)
  const openCode = new OpenCodeProvider(nativeStores, home)
  const sessions: [string, SessionProvider, string][] = [
    ["Claude Code", new ClaudeProvider(home), claude.path],
    ["Codex", new CodexProvider(nativeStores, home), codex.path],
    ["Grok", new GrokProvider(home), grok.path],
    ["Cursor", new CursorProvider(nativeStores, home), cursor.path],
    ["Devin", devin, (await rows(devin)).find((ref) => ref.nativeId === "devin-a")!.path],
    ["OpenCode", openCode, (await rows(openCode)).find((ref) => ref.nativeId === "ses_a")!.path],
    ["Antigravity", new AntigravityProvider(nativeStores, join(home, ".gemini")), agy],
  ]
  for (const [name, provider, path] of sessions) {
    const read = await provider.read(path)
    assert.ok(read, `${name} reads its session`)
    const prompts = read.entries.flatMap((entry) => (entry.type === "user" ? [entry.text.trim()] : []))
    assert.deepEqual(prompts, [PERSON, WAKE.trim()], `${name}: each prompt reads as what was said, without Mako's note ahead of it`)
    const wake = agentWords(prompts[1]!)
    assert.equal(wake?.from, YOUR_FINS, `${name}: the wake reads as from the Fins, not the person`)
    assert.equal(wake?.reports?.length, 1, `${name}: its report draws as its Fin's`)
    assert.equal(agentWords(prompts[0]!), undefined, `${name}: the person's own message stays theirs`)
  }
  console.log(`✓ a prompt behind Mako's note reads back as who sent it, from ${sessions.length} harnesses' saved history`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
