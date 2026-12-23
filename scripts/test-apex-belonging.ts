import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import { apexWorkedAt, workedWords } from "@mako/host/contracts/apex-belonging"
import type { RouteAnswer, RouteAsk } from "@mako/host/contracts/routing"
import { ApexBelonging, KeptBelongingThreads, belongingThreadsOf, filedByPerson, pointsAt, type BelongingThread } from "@mako/host/conversations/apex-belonging"
import { ApexRouter, type RouterModel } from "@mako/host/conversations/routing"

/**
 * Where a Thread of its own belongs, and an Apex's latest work elsewhere (`conversations/apex-belonging.ts`), on the
 * day it was made for: the person's Apex "Thread Environments and Cloud" last written to Nov 17, a Fin's report waking
 * it Nov 19, and ten days of their work on it in a terminal's Claude Code session, a Thread of its own Mako named
 * after its first exchange.
 */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const DAY = 24 * 60 * 60_000
const NOW = Date.parse("2026-11-28T21:00:00Z")
const iso = (ms: number) => new Date(ms).toISOString()
const APEX = uuid(1)
const TERMINAL = uuid(2)
const OTHER = uuid(3)
const FOLDER = "/Users/ana/makomono"

// ── When an Apex was last worked ──

const lastWrote = Date.parse("2026-11-18T01:54:57Z")
const finStarted = Date.parse("2026-11-18T02:19:18Z")
const wokeByFin = Date.parse("2026-11-19T12:00:00Z")
assert.equal(apexWorkedAt(lastWrote, [{ startedAt: finStarted }]), finStarted, "a Fin starting is work on the Apex")
assert.equal(apexWorkedAt(undefined, []), undefined)
assert.equal(workedWords(Date.parse("2026-11-17T18:00:00Z"), NOW), "Last worked Nov 17")
assert.equal(workedWords(NOW - 3 * 60 * 60_000, NOW), "Last worked 3 hours ago")

const rows: ReportedSession[] = [
  // The Apex's conversation: the person's last message Nov 17 (PST), a Fin's report waking it on the 19th.
  { session: uuid(11), thread: APEX, threadTitle: "Thread Environments and Cloud", conversation: "c-apex", harness: "claude", title: "Thread Environments and Cloud", state: "idle", folder: FOLDER, createdAt: iso(NOW - 60 * DAY), activityAt: iso(wokeByFin), promptedAt: iso(lastWrote), generation: 1, fins: [{ thread: uuid(20), name: "rail-order-2", harness: "claude", state: { kind: "ended", outcome: "done" }, startedAt: iso(finStarted) }] },
  // The terminal's session: Mako hasn't opened it, so its harness's last write is when it was worked in.
  { session: uuid(12), thread: TERMINAL, threadTitle: "Mako performance and memory usage", conversation: "native:x", harness: "claude", title: "Mako performance and memory usage", state: "idle", folder: FOLDER, createdAt: iso(NOW - 10 * DAY), activityAt: iso(NOW - 2 * 60 * 60_000), generation: 1, capture: { path: "/Users/ana/.claude/projects/-Users-ana-makomono/a4b7.jsonl" } },
  { session: uuid(13), thread: OTHER, threadTitle: "Plan the holiday rota", conversation: "c-other", harness: "codex", title: "Plan the holiday rota", state: "idle", folder: "/Users/ana/notes", createdAt: iso(NOW - DAY), activityAt: iso(NOW - 60_000), promptedAt: iso(NOW - 60 * 60_000), generation: 1 },
]
const threads = belongingThreadsOf(rows, NOW)
const apexRow = threads.find((each) => each.thread === APEX)!
assert.equal(apexRow.apex, true)
assert.equal(apexRow.workedAt, finStarted, "the Fin's report on the 19th never makes the Apex worked in")
assert.equal(threads.find((each) => each.thread === TERMINAL)!.workedAt, NOW - 2 * 60 * 60_000, "a terminal's session, by its harness's write")
assert.equal(threads.find((each) => each.thread === TERMINAL)!.capture, rows[1]!.capture!.path)
const busy = belongingThreadsOf([{ ...rows[0]!, fins: [{ ...rows[0]!.fins![0]!, state: { kind: "working" } }] }], NOW)[0]!
assert.equal(busy.workedAt, NOW, "a Fin at work: the Apex is being worked now")

// Every Thread opened asks where it belongs: the list is read once for the host's list as it stands, again once it moves.
const kept = new KeptBelongingThreads()
let named = 0
const list = [...rows]
const read = () => {
  named += 1
  return rows
}
assert.equal(kept.of(list, read), kept.of(list, read), "the same list: the same Threads")
assert.equal(named, 1, "read once while the host's list stands")
assert.deepEqual(kept.of([...rows], read).map((each) => each.thread), threads.map((each) => each.thread), "a new list is read again")
assert.equal(named, 2)

// ── The router reads an Apex that leads Fins by its title and its Fins' work, only for a Thread's Apex ──

const asked: string[] = []
const model: RouterModel = {
  id: "google/flash",
  label: "Flash",
  complete: async (request) => {
    asked.push(request.prompt)
    return JSON.stringify({ to: "makomono-apex", level: "clear", also: null, why: "Mako perf work is this Apex's", cluster: "mako perf" })
  },
}
const led = [{ thread: APEX, handle: "makomono-apex", name: "Thread Environments and Cloud", folder: FOLDER, conversation: "c-apex" }]
const router = new ApexRouter({
  apexes: () => [],
  ledApexes: () => led,
  recent: () => ["model-load", "send-slow", "transcript-render-2"],
  working: () => false,
  model: async () => model,
  now: () => NOW,
})
assert.equal((await router.route({ text: "Make the rail render faster on cold start", folder: FOLDER })).level, "none", "a draft's composer addresses deliberate Apexes alone")
assert.equal(asked.length, 0)
const placed = await router.route({ text: "Mako performance and memory usage", folder: FOLDER }, { minWords: 3, led: true })
assert.deepEqual(placed, { level: "clear", to: APEX, why: "Mako perf work is this Apex's", cluster: "mako perf" })
assert.deepEqual(JSON.parse(asked[0]!).apexes[0].recent, ["model-load", "send-slow", "transcript-render-2"], "described by the work its Fins took")

// ── The offer, filing, Undo and dismissal ──

const root = mkdtempSync(join(tmpdir(), "mako-belonging-"))
try {
  const edges = new Map<string, { origin: "attached" | "linked"; startedBy: { kind: "person" }; parent: string; child: string }>()
  const store = {
    edges: () => ({ of: (child: string) => edges.get(child) }),
    releaseEdge: (child: string) => {
      const edge = edges.get(child)
      edges.delete(child)
      return edge
    },
  }
  const routed: { ask: RouteAsk; options: unknown }[] = []
  let answer: RouteAnswer = { level: "clear", to: APEX, why: "Mako perf work is this Apex's" }
  const told: { apex: string; text?: string }[] = []
  const placed: string[] = []
  const linked: string[] = []
  const attached: string[] = []
  let listed: BelongingThread[] = threads
  let listReads = 0
  let apexReads = 0
  const belonging = new ApexBelonging({
    // SAFETY: the store's edges and their release are all the service reads of it.
    store: () => store as never,
    threads: () => {
      listReads += 1
      return listed
    },
    apexes: () => {
      apexReads += 1
      return [{ thread: APEX, name: "Thread Environments and Cloud", conversation: "c-apex" }]
    },
    route: async (ask, options) => {
      routed.push({ ask, options })
      return answer
    },
    attach: async (apex, thread) => {
      attached.push(thread)
      edges.set(thread, { origin: "attached", startedBy: { kind: "person" }, parent: apex, child: thread })
      return { filed: true, apex, name: "Thread Environments and Cloud", thread, fin: "holiday-rota" }
    },
    link: async (apex, capture) => {
      linked.push(capture)
      edges.set(TERMINAL, { origin: "linked", startedBy: { kind: "person" }, parent: apex, child: TERMINAL })
      return { filed: true, apex, name: "Thread Environments and Cloud", thread: TERMINAL, fin: "mako-performance" }
    },
    changed: (apex, text) => told.push({ apex, ...(text && { text }) }),
    placed: (thread) => placed.push(thread),
    path: join(root, "belongs.json"),
    now: () => NOW,
  })

  assert.deepEqual(await belonging.belongs(TERMINAL), { apex: APEX, name: "Thread Environments and Cloud", why: "Mako perf work is this Apex's" })
  assert.deepEqual(routed[0]!.ask, { text: "Mako performance and memory usage", folder: FOLDER, sourceKey: `belongs:${FOLDER}` })
  assert.deepEqual(routed[0]!.options, { minWords: 3, led: true })
  await belonging.belongs(TERMINAL)
  assert.equal(routed.length, 1, "judged once for its words, then kept")
  assert.equal(await belonging.belongs(APEX), null, "an Apex is offered to none")

  // The Apex's Overview: the terminal's session, worked in since the Apex was; the notes Thread is another folder's.
  listReads = 0
  apexReads = 0
  const elsewhere = await belonging.elsewhere(APEX)
  assert.deepEqual(elsewhere.map((each) => each.thread), [TERMINAL])
  // Each read is a pass over every Thread or every Apex: once a look, never once a Thread (47 s at 3,000 Threads).
  assert.deepEqual({ listReads, apexReads }, { listReads: 1, apexReads: 1 }, "a look reads the Thread list and the Apexes once")
  assert.equal(elsewhere[0]!.title, "Mako performance and memory usage")

  // File it there: a terminal's session is linked, the Apex hears it once, and the offer and the line go.
  const filed = await belonging.file(TERMINAL, APEX)
  assert.deepEqual(filed, { filed: true, apex: APEX, name: "Thread Environments and Cloud", thread: TERMINAL, fin: "mako-performance" })
  assert.deepEqual(linked, [rows[1]!.capture!.path])
  assert.match(told.at(-1)!.text!, /The person filed “Mako performance and memory usage” \(fin:mako-performance\) under you/)
  assert.equal(await belonging.belongs(TERMINAL), null, "filed, it's the Apex's: no offer")
  assert.deepEqual(placed, [TERMINAL], "every window hears where it is now")
  // SAFETY: a principal ID is a UUID the store mints; any UUID stands for one here.
  assert.ok(filedByPerson({ origin: "linked", startedBy: { kind: "person", principal: uuid(99) as never } }))
  // SAFETY: as above, a UUID standing for the person's principal.
  assert.equal(filedByPerson({ origin: "started", startedBy: { kind: "person", principal: uuid(99) as never } }), false, "a Fin its Apex started never goes back by Undo")

  // Undo: a Thread of its own again, and not offered there a second time.
  assert.deepEqual(belonging.unfile(TERMINAL), { unfiled: true, thread: TERMINAL })
  assert.equal(edges.has(TERMINAL), false)
  assert.deepEqual(placed, [TERMINAL, TERMINAL], "and hears it's back on its own, at once")
  assert.equal(await belonging.belongs(TERMINAL), null, "taken back out: not offered there again")
  assert.ok("refused" in belonging.unfile(TERMINAL), "nothing to take back twice")

  // A Mako conversation is moved in, as a Thread the person moved; a dismissed one isn't offered again.
  listed = [...threads.filter((each) => each.thread !== OTHER), { ...threads.find((each) => each.thread === OTHER)!, folder: FOLDER }]
  answer = { level: "clear", to: APEX, why: "rota is Ops's" }
  belonging.dismiss(OTHER)
  assert.equal(await belonging.belongs(OTHER), null)
  assert.ok("filed" in (await belonging.file(OTHER, APEX)), "the person may still file it by hand")
  assert.deepEqual(attached, [OTHER])

  // Doubt is never kept: no model, or a slow one, is asked again later.
  const fresh = uuid(4)
  listed = [...listed, { thread: fresh, title: "Profile the rail on a cold start", harness: "claude", folder: FOLDER, workedAt: NOW, conversation: "c-fresh" }]
  answer = { level: "unsure", why: "no utility model connected" }
  assert.equal(await belonging.belongs(fresh), null)
  answer = { level: "clear", to: APEX, why: "rail perf" }
  assert.equal((await belonging.belongs(fresh))?.apex, APEX)

  // ── A reference isn't belonging ──
  // A new Thread whose first message points at another Thread (a chip of it, "look at X") is named after those words.
  // A router that matches that name says clear; the Thread refers to that work, so it's offered nowhere.
  const LED = uuid(5)
  const ROBOT = "Rover sim demo video"
  const pointing = uuid(6)
  const cut = uuid(7)
  const naming = uuid(8)
  listed = [...listed,
    { thread: pointing, title: `Look at ${ROBOT} , the copy there is better`, harness: "claude", folder: FOLDER, workedAt: NOW, conversation: "c-pointing" },
    { thread: cut, title: "Look at Rover sim demo vi…", harness: "claude", folder: FOLDER, workedAt: NOW, conversation: "c-cut" },
    { thread: naming, title: "Tighten the copy like rail-order-2 did", harness: "claude", folder: FOLDER, workedAt: NOW, conversation: "c-naming" },
    { thread: LED, title: ROBOT, harness: "codex", folder: FOLDER, workedAt: NOW - DAY, conversation: "c-led", apex: true },
  ]
  const referencing = new ApexBelonging({
    // SAFETY: as above, the edges are all it reads of the store.
    store: () => store as never,
    threads: () => listed,
    apexes: () => [{ thread: LED, name: ROBOT, conversation: "c-led", fins: ["rail-order-2"] }],
    route: async () => ({ level: "clear", to: LED, why: "Matches apex name directly" }),
    attach: async () => ({ refused: "unused", why: "not asked" }),
    link: async () => ({ refused: "unused", why: "not asked" }),
    changed: () => undefined,
    path: join(root, "belongs-references.json"),
    now: () => NOW,
  })
  assert.equal(await referencing.belongs(pointing), null, "a Thread that names another Thread to look at isn't offered to it")
  assert.equal(await referencing.belongs(cut), null, "nor when its name is cut short mid-word")
  assert.equal(await referencing.belongs(naming), null, "nor when it names one of the Apex's Fins")
  const latest = (await referencing.elsewhere(LED)).map((each) => each.thread)
  assert.ok(![pointing, cut, naming].some((thread) => latest.includes(thread)), "and an Apex's Overview doesn't call it its latest work")
  assert.ok(latest.includes(fresh), "while a Thread that only matches its work still is")
  assert.equal(pointsAt(`Look at ${ROBOT}, the co…`, [ROBOT]), true)
  assert.equal(pointsAt("Look at Rover sim…", [ROBOT]), true, "a cut title keeps the name's first words")
  assert.equal(pointsAt("Rover sims in the lab", [ROBOT]), false, "a word shared isn't the name")
  assert.equal(pointsAt("Make the rail render faster", ["Rail"]), false, "a one-word name is any title's word")
  assert.equal(pointsAt("Profile the rail on a cold start", ["Thread Environments and Cloud"]), false)

  await belonging.flushed()
  const kept = JSON.parse(readFileSync(join(root, "belongs.json"), "utf8"))
  assert.equal(kept.threads[TERMINAL].dismissed, true)
  assert.equal(kept.threads[OTHER].filed, APEX)
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log("apex belonging: an Apex worked by the person's words and its Fins' starts, never a wake; a Thread of its own judged once by its name and offered under the Apex that leads Fins; filed, undone, dismissed; latest work elsewhere; doubt never kept")
