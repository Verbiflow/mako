import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { CodexProvider, SessionCatalog } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { JsonObject } from "@mako/host/contracts/json"
import { READ_EVERY_MS } from "@mako/host/conversations/agent-runs"
import { AgentsWorld } from "./lib/agents-world.ts"
import { removeScratch } from "./lib/remove-scratch.mjs"

/*
 * A run Mako follows (`agents_link`, a Fin in another process) shows each step as its harness writes it: its tail is
 * read at each write, at most every `READ_EVERY_MS`. The catalog looks at a Session nobody follows once a pace, which
 * on Windows is what a run's writes got: Codex holds its rollout open, Windows reports each write, and the pace held
 * every one after the first. A followed run follows its Session in the catalog, as a reader does, so each burst it
 * writes reaches its tail read within that interval; a Session nobody follows keeps the pace.
 *
 *   npx tsx scripts/test-followed-run-writes.ts
 */

const PACE_MS = 3_000
/** The catalog's own debounce, a page read and a busy machine's slack, on top of the run's read interval. */
const SLACK_MS = 400
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check: () => boolean, what: string, ms = 10_000) => {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(10)
  }
}

/** The catalog's watches, fed as a Windows watch reports writes: a `change` for each, a second for every other one. */
class FedWatches {
  readonly roots = new Map<string, (path: string, heard: "rename" | "change") => void>()
  watchRoot(root: string, onChange: (path: string, heard: "rename" | "change") => void) {
    this.roots.set(root, onChange)
    return { close: () => void this.roots.delete(root) }
  }
  hear(path: string, heard: "rename" | "change") {
    for (const [root, onChange] of this.roots) if (path.startsWith(root + sep)) onChange(path, heard)
  }
}

const root = mkdtempSync(join(tmpdir(), "mako-followed-run-writes-"))
const run = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
let world: AgentsWorld | undefined
let sessions: SessionCatalog | undefined
try {
  const home = join(root, "home")
  const dated = join(home, ".codex", "sessions", "2026", "12", "24")
  mkdirSync(dated, { recursive: true })
  const line = (type: string, payload: JsonObject) => `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`
  const message = (role: "user" | "assistant", text: string) => line("response_item", { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] })
  const rollout = (id: string) => join(dated, `rollout-2026-12-24T10-00-00-${id}.jsonl`)
  const linked = "01a0f000-0000-7000-8000-00000000000a"
  const unfollowed = "01a0f000-0000-7000-8000-00000000000b"
  const state = new DatabaseSync(join(home, ".codex", "state_5.sqlite"))
  state.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, updated_at_ms INTEGER, thread_source TEXT, rollout_path TEXT)")
  for (const [id, title] of [[linked, "A linked run"], [unfollowed, "Nobody follows this"]] as const) {
    state.prepare("INSERT INTO threads VALUES (?, NULL, ?, ?, ?, 'user', ?)").run(id, title, root, Date.now(), rollout(id))
    writeFileSync(rollout(id), line("session_meta", { id, cwd: root }) + line("turn_context", { model: "gpt-5.6-sol" }) + message("user", title))
  }
  state.close()

  const watches = new FedWatches()
  const catalog = new SessionCatalog([new CodexProvider(new NativeStores(false), home)], { watches, writePaceMs: PACE_MS })
  sessions = catalog
  await catalog.scan()
  catalog.startWatching()
  const listed = (path: string) => catalog.list().find((ref) => ref.path === path)

  // Each tail read of the linked run: when, and how many entries its Session held then.
  const reads: { at: number; total: number }[] = []
  const moves = new Map<string, number>()
  const subscribers = new Set<(event: HostEvent) => void>()
  catalog.onEvent((event) => {
    if (event.type !== "updated" && event.type !== "added") return
    moves.set(event.ref.path, (moves.get(event.ref.path) ?? 0) + 1)
    for (const subscriber of subscribers) subscriber({ type: "thread-ref", ref: event.ref })
  })
  let follows = 0
  world = new AgentsWorld({
    root,
    finLimit: () => 1,
    script: () => "ok",
    catalog: {
      nativePath: (identity) => catalog.list().find((ref) => ref.harness === identity.harness && ref.nativeId === identity.nativeId)?.path,
      ref: (path) => listed(path),
      async page(path, before, limit) {
        const page = await catalog.page(path, before, limit)
        if (page && path === rollout(linked)) reads.push({ at: Date.now(), total: page.total })
        return page
      },
      activity: () => ({}),
      subscribe(subscriber) {
        subscribers.add(subscriber)
        return () => void subscribers.delete(subscriber)
      },
      announce: () => {},
      // As the host's catalog follows for a run (`ReaderFollows.followWrites`): a follow whose entries go nowhere.
      followWrites(path: string) {
        follows += 1
        return catalog.follow(path, listed(path)?.bytes ?? 0, () => {})
      },
    },
  })
  const apex = await world.apex("claude", "full")
  const adopted = await world.agents.link(apex.caller, { harness: "codex", session: linked, pid: run.pid!, name: "linked" })
  assert.ok(!("refused" in adopted), JSON.stringify(adopted))
  await until(() => reads.length > 0, "the linked run's first read")
  await pause(READ_EVERY_MS + 100)

  /** One write as Codex makes it, heard as Windows hears it. */
  let writes = 0
  const write = (path: string, text: string) => {
    appendFileSync(path, text)
    watches.hear(path, "change")
    if (writes++ % 2 === 0) watches.hear(path, "change")
  }
  const totalNow = async () => (await catalog.page(rollout(linked), undefined, 1))?.total ?? 0

  // Bursts as a Codex turn writes them, faster than the pace: each must reach the run's tail read within its interval.
  const seen: number[] = []
  for (let burst = 0; burst < 6; burst++) {
    for (let item = 0; item < 3; item++) {
      write(rollout(linked), message("assistant", `Step ${item} of burst ${burst}.`))
      write(rollout(unfollowed), message("assistant", `Unfollowed ${item} of burst ${burst}.`))
      await pause(5)
    }
    const wrote = Date.now()
    const total = await totalNow()
    await until(() => reads.some((read) => read.at >= wrote && read.total >= total), `burst ${burst} in the run's tail read`, PACE_MS * 2)
    seen.push(reads.find((read) => read.at >= wrote && read.total >= total)!.at - wrote)
    await pause(700)
  }
  console.log(`followed run: ${follows} follow(s) asked; each burst reached its tail read ${seen.join(", ")} ms after it was written`)
  assert.ok(seen.every((ms) => ms <= READ_EVERY_MS + SLACK_MS), `a burst waited past the run's read interval (${READ_EVERY_MS} ms): ${seen.join(", ")} ms`)
  assert.ok(follows >= 1, "the run follows its Session in the catalog")

  // A Session nobody follows keeps the pace: its row moved at most once a pace for the same writes.
  const span = 6 * 700 + 6 * 15
  const bound = Math.ceil(span / PACE_MS) + 1
  console.log(`unfollowed Session: ${moves.get(rollout(unfollowed)) ?? 0} row moves for the same writes (a pace allows ${bound})`)
  assert.ok((moves.get(rollout(unfollowed)) ?? 0) <= bound, "a Session nobody follows is still paced")

  // An ended run's follow ends with it.
  await world.agents.stop(apex.caller, { child: "linked" })
  run.kill("SIGKILL")
  console.log("followed run writes: each burst within the run's read interval, a Session nobody follows paced")
} finally {
  run.kill("SIGKILL")
  await world?.close()
  await sessions?.stop()
  removeScratch(root)
}
