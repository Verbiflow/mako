import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { CodexProvider, SessionCatalog, type ThreadRef } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { JsonObject } from "@mako/host/contracts/json"
import { READ_EVERY_MS } from "@mako/host/conversations/agent-runs"
import { AgentsWorld } from "./lib/agents-world.ts"
import { removeScratch } from "./lib/remove-scratch.mjs"

/*
 * A run Mako follows (`agents_link`, a Fin in another process) shows each step as its harness writes it: its tail is
 * read at each write, at most every `READ_EVERY_MS`. The catalog looks at a Session nobody reads once a pace, which on
 * Windows was all a run's writes got: Codex holds its rollout open, Windows reports each write, and the pace held every
 * one after the first. A run watches its Session's files instead (`watchWrites`): told of each write by a watch of
 * each file, it reads its own tail, while nothing is decoded for it and its row, capture and push keep the pace of a
 * Session nobody reads. The watch ends with the run, however that comes.
 *
 *   npx tsx scripts/test-followed-run-writes.ts
 */

const PACE_MS = 3_000
/** The catalog's telling of a watched file's change, a page read and a busy machine's slack, on top of the run's read interval. */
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
const processes: ChildProcess[] = []
const live = () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
  processes.push(child)
  return child.pid!
}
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
  const ended = "01a0f000-0000-7000-8000-00000000000c"
  const endedElsewhere = "01a0f000-0000-7000-8000-00000000000d"
  const released = "01a0f000-0000-7000-8000-00000000000e"
  const elsewhere = "01a0f000-0000-7000-8000-00000000000f"
  const state = new DatabaseSync(join(home, ".codex", "state_5.sqlite"))
  state.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, updated_at_ms INTEGER, thread_source TEXT, rollout_path TEXT)")
  const titles = [[linked, "A linked run"], [unfollowed, "Nobody reads this"], [ended, "Stopped here"], [endedElsewhere, "Ended by another host"], [released, "Let go of"], [elsewhere, "Run on another device"]] as const
  for (const [id, title] of titles) {
    state.prepare("INSERT INTO threads VALUES (?, NULL, ?, ?, ?, 'user', ?)").run(id, title, root, Date.now(), rollout(id))
    writeFileSync(rollout(id), line("session_meta", { id, cwd: root }) + line("turn_context", { model: "gpt-5.6-sol" }) + message("user", title))
  }
  state.close()

  const watches = new FedWatches()
  const catalog = new SessionCatalog([new CodexProvider(new NativeStores(false), home)], { recordsPath: join(root, "records"), recordsHome: home, watches, writePaceMs: PACE_MS })
  sessions = catalog
  // Row moves (each a `thread-ref` on the host) and captures (each a push to the account after it), by Session.
  const moves = new Map<string, number>()
  const captures = new Map<string, number>()
  const records = catalog["records"]
  assert.ok(records, "the catalog keeps records")
  const wrote = records.wrote.bind(records)
  records.wrote = (ref: ThreadRef) => {
    captures.set(ref.path, (captures.get(ref.path) ?? 0) + 1)
    wrote(ref)
  }
  await catalog.scan()
  catalog.startWatching()
  const listed = (path: string) => catalog.list().find((ref) => ref.path === path)

  // Each tail read of the linked run: when, and how many entries its Session held then.
  const reads: { at: number; total: number }[] = []
  const subscribers = new Set<(event: HostEvent) => void>()
  catalog.onEvent((event) => {
    if (event.type !== "updated" && event.type !== "added") return
    moves.set(event.ref.path, (moves.get(event.ref.path) ?? 0) + 1)
    for (const subscriber of subscribers) subscriber({ type: "thread-ref", ref: event.ref })
  })
  /** The watches the runs hold on the catalog now, by path, as the host's `WriteWatches` holds them on its reader. */
  const watching = new Map<string, number>()
  world = new AgentsWorld({
    root,
    finLimit: () => 4,
    script: () => "ok",
    catalog: {
      nativePath: (identity) => catalog.list().find((ref) => ref.harness === identity.harness && ref.nativeId === identity.nativeId)?.path,
      ref: (path) => listed(path),
      async page(path, before, limit) {
        const page = await catalog.page(path, before, limit)
        if (page && path === rollout(linked)) reads.push({ at: Date.now(), total: page.total })
        return page
      },
      activityFor: () => undefined,
      subscribe(subscriber) {
        subscribers.add(subscriber)
        return () => void subscribers.delete(subscriber)
      },
      announce: () => {},
      watchWrites(path, onWrite) {
        watching.set(path, (watching.get(path) ?? 0) + 1)
        const stop = catalog.watchWrites(path, onWrite)
        let stopped = false
        return () => {
          if (stopped) return
          stopped = true
          watching.set(path, (watching.get(path) ?? 1) - 1)
          stop()
        }
      },
    },
  })
  const watched = (id: string) => (watching.get(rollout(id)) ?? 0) > 0
  const apex = await world.apex("claude", "full")
  const link = async (session: string, name: string) => {
    const adopted = await world!.agents.link(apex.caller, { harness: "codex", session, pid: live(), name })
    assert.ok(!("refused" in adopted), JSON.stringify(adopted))
    return adopted
  }
  await link(linked, "linked")
  await until(() => reads.length > 0, "the linked run's first read")
  await pause(PACE_MS + 100)
  assert.ok(watched(linked), "a run watches its Session")
  assert.equal(catalog["follows"].size, 0, "a run's watch is no follow: nothing is decoded or sent for it")

  /** One write as Codex makes it, heard as Windows hears it. */
  let writes = 0
  const write = (path: string, text: string) => {
    appendFileSync(path, text)
    watches.hear(path, "change")
    if (writes++ % 2 === 0) watches.hear(path, "change")
  }
  const totalNow = async () => (await catalog.page(rollout(linked), undefined, 1))?.total ?? 0

  // Bursts as a Codex turn writes them, faster than the pace, to the run's Session and to one nobody reads alike.
  const movesOf = (id: string) => moves.get(rollout(id)) ?? 0
  const capturesOf = (id: string) => captures.get(rollout(id)) ?? 0
  const before = { linkedMoves: movesOf(linked), linkedCaptures: capturesOf(linked), otherMoves: movesOf(unfollowed), otherCaptures: capturesOf(unfollowed) }
  const seen: number[] = []
  const started = Date.now()
  for (let burst = 0; burst < 8; burst++) {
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
  const span = Date.now() - started
  // Both Sessions' last writes are looked at within a pace of them.
  await pause(PACE_MS + 300)
  const linkedMoves = movesOf(linked) - before.linkedMoves
  const otherMoves = movesOf(unfollowed) - before.otherMoves
  const linkedCaptures = capturesOf(linked) - before.linkedCaptures
  const otherCaptures = capturesOf(unfollowed) - before.otherCaptures
  const bound = Math.ceil(span / PACE_MS) + 1
  console.log(`watched run: each burst reached its tail read ${seen.join(", ")} ms after it was written`)
  console.log(`over ${span} ms: the run's Session ${linkedMoves} row moves and ${linkedCaptures} captures; one nobody reads ${otherMoves} and ${otherCaptures} (a pace allows ${bound})`)
  assert.ok(seen.every((ms) => ms <= READ_EVERY_MS + SLACK_MS), `a burst waited past the run's read interval (${READ_EVERY_MS} ms): ${seen.join(", ")} ms`)
  assert.ok(linkedMoves <= bound && otherMoves <= bound, "both Sessions' rows keep the pace")
  assert.ok(Math.abs(linkedMoves - otherMoves) <= 1, `a run's Session moves its row as one nobody reads does (${linkedMoves} and ${otherMoves})`)
  assert.ok(Math.abs(linkedCaptures - otherCaptures) <= 1, `and is captured as often (${linkedCaptures} and ${otherCaptures})`)
  assert.equal(catalog["follows"].size, 0, "nothing followed the run's Session")

  // A run stopped here ends its watch as its end is kept (`end`).
  await link(ended, "ended")
  await until(() => watched(ended), "the stopped run's watch")
  await world.agents.stop(apex.caller, { child: "ended" })
  await until(() => !watched(ended), "a stopped run's watch to end", 2_000)

  // A run another host ended: the next write takes in what the store keeps and ends the watch (`sync`).
  const endedThere = await link(endedElsewhere, "ended-elsewhere")
  await until(() => watched(endedElsewhere), "the run's watch")
  const kept = world.store.edges().of(endedThere.child)
  assert.ok(kept?.run)
  assert.ok(world.store.keepRun(kept, { ...kept.run, ended: { at: Date.now(), kind: "done" } }), "another host keeps its end")
  write(rollout(endedElsewhere), message("assistant", "A last line after its end."))
  await until(() => !watched(endedElsewhere), "the watch of a run another host ended to end at its next write", 2_000)

  // A run let go of, its edge gone from the store: its watch goes with it (`unfollow`).
  const letGo = await link(released, "released")
  await until(() => watched(released), "the run's watch")
  assert.ok(world.store.releaseEdge(letGo.child, ["linked"]), "the run is let go of")
  write(rollout(released), message("assistant", "Written after it was let go of."))
  await until(() => !watched(released), "a run let go of to end its watch", 2_000)

  // A run on another device: no process of it here is checked, so only a write takes in the end its host keeps. Moved
  // there once the last run with a process here is stopped, and once a liveness check has taken that in and stopped.
  const remote = await link(elsewhere, "on-another-device")
  await until(() => watched(elsewhere), "the run's watch")
  await world.agents.stop(apex.caller, { child: "linked" })
  await until(() => !watched(linked), "the last run with a process here to end")
  const local = world.store.edges().of(remote.child)
  assert.ok(local?.run && world.store.keepRun(local, { ...local.run, device: "0b7e1c2a-4d5f-4a6b-8c9d-0e1f2a3b4c5d" }), "its run moves to another device")
  await pause(2_500)
  assert.ok(watched(elsewhere), "a run on another device is watched here too")
  const moved = world.store.edges().of(remote.child)
  assert.ok(moved?.run && world.store.keepRun(moved, { ...moved.run, ended: { at: Date.now(), kind: "done" } }), "its own host keeps its end")
  write(rollout(elsewhere), message("assistant", "A last line from the other device."))
  await until(() => !watched(elsewhere), "the watch of a run ended on another device to end at its next write", 1_000)

  // The host's runs end with it, and their watches with them (`dispose`).
  await world.close()
  world = undefined
  assert.ok(![...watching.values()].some((count) => count > 0), `no watch outlives the host (${[...watching].filter(([, count]) => count > 0).map(([path]) => path).join(", ")})`)
  assert.equal(catalog["writeWatches"].size, 0, "and the catalog holds none")
  console.log("followed run writes: each burst within the run's read interval, its row and captures paced as a Session nobody reads, its watch ended with it")
} finally {
  for (const child of processes) child.kill("SIGKILL")
  await world?.close()
  await sessions?.stop()
  removeScratch(root)
}
