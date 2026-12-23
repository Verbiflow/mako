import { randomUUID } from "node:crypto"
import { z } from "zod"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Actor, SessionId } from "@mako/host/contracts/thread-identity"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { CHILDREN_BINDING } from "@mako/host/contracts/native-agents"
import type { LiveStartOptions } from "@mako/host/contracts/live-conversations"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import { Apexes, type ApexesDeps } from "@mako/host/conversations/apexes"
import { ApexBelonging, KeptBelongingThreads, belongingThreadsOf } from "@mako/host/conversations/apex-belonging"
import { ApexRouter, type RoutableApex, type RouterModel } from "@mako/host/conversations/routing"
import { ThreadStore, type JournalFacts } from "@mako/host/threads/store"
import { threadHandle } from "@mako/host/contracts/thread-handles"
import { notesForBrief, notesSince, withSharedNotes, type SharedNoteKind } from "@mako/host/contracts/shared-notes"

/**
 * What Apexes cost in a stand-in world: several Apexes with long descriptions and plans, thousands of Threads of their
 * own, hundreds of Fins and a week of messages between Apexes, on a real Thread store, with a scripted utility model
 * that counts its calls and the characters it was sent. Wired as `conversations/index.ts` wires them. Not a check:
 * numbers for a person to read, and the inputs `test-performance-budgets.ts` holds Apexes to.
 *
 *   npx tsx scripts/bench-apexes.ts [--threads 3000] [--apexes 8] [--fins 600] [--json out.json]
 */
const args = process.argv.slice(2)
const arg = (name: string, fallback: number) => Number(args[args.indexOf(`--${name}`) + 1]) || fallback
const THREADS = arg("threads", 3000)
const APEXES = arg("apexes", 8)
const FINS = arg("fins", 600)
const MESSAGES = arg("messages", 400)
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : undefined

/** What the scripted model reads of the router's prompt: the handles it was offered. */
const PromptSchema = z.object({ apexes: z.array(z.object({ handle: z.string() })) })

const root = mkdtempSync(join(tmpdir(), "mako-bench-apexes-"))
const migration: Actor = { kind: "service", name: "migration" }
let clock = Date.parse("2026-12-20T12:00:00Z")
const now = () => clock

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

async function timed<T>(runs: number, work: () => T | Promise<T>): Promise<{ ms: number; last: T }> {
  const times: number[] = []
  let last!: T
  for (let run = 0; run < runs; run += 1) {
    const began = performance.now()
    last = await work()
    times.push(performance.now() - began)
  }
  return { ms: Math.round(median(times) * 1000) / 1000, last }
}

try {
  const store = new ThreadStore(join(root, "threads.sqlite"), { now })
  const folder = join(root, "app")
  mkdirSync(folder)
  type Session = { cwd: string; harness: string; title?: string; status?: string; modes: { id: string; access?: "auto" | "full" | "edits" }[]; launchMode?: string; currentMode?: string }
  const sessions = new Map<string, Session>()
  const conversationOf = new Map<string, string>()
  const sessionOf = new Map<string, SessionId>()
  const rows: ReportedSession[] = []
  function thread(title: string, at: number, cwd = folder) {
    const facts: JournalFacts = { conversationId: randomUUID(), createdAt: at, harness: "claude", bindings: [{ provider: "claude", nativeId: randomUUID(), path: `/claude/${randomUUID()}` }] }
    const placed = store.registerJournal(facts, migration)
    store.keepThreadTitle(placed.thread, title)
    sessions.set(facts.conversationId, { cwd, harness: "claude", title, modes: [{ id: "auto", access: "auto" }], launchMode: "auto", currentMode: "auto" })
    conversationOf.set(placed.thread, facts.conversationId)
    sessionOf.set(placed.thread, placed.session)
    return { thread: String(placed.thread), session: String(placed.session), conversation: facts.conversationId }
  }
  const roster = new Map<string, NativeAgent[]>()
  const deps: ApexesDeps = {
    store: () => store,
    live: {
      // SAFETY: the service reads only cwd, harness, title, status and the access fields of a session, which these hold.
      session: (id: string) => sessions.get(id) as never,
      // SAFETY: the service reads only a summary's session ID and title.
      listed: () => [...sessions.keys()].map((id) => ({ session: { id, title: sessions.get(id)!.title } }) as never),
      submit: () => {},
      held: () => undefined,
    },
    agents: () => ({
      roster: (conversation: string) => roster.get(conversation) ?? [],
      leadsFins: () => false,
      conversationFor: (each: string) => conversationOf.get(each),
      membersChanged: () => {},
      tellApex: () => {},
    }),
    startLive: async (harness: string, cwd: string, options: LiveStartOptions) => {
      const facts: JournalFacts = { conversationId: options.conversationId, createdAt: clock, harness, bindings: [{ provider: harness, nativeId: randomUUID(), path: `/${harness}/${randomUUID()}` }] }
      const placed = store.registerJournal(facts, migration)
      sessions.set(options.conversationId, { cwd, harness, ...(options.title && { title: options.title }), modes: [{ id: "auto", access: "auto" }], launchMode: "auto", currentMode: "auto" })
      conversationOf.set(placed.thread, options.conversationId)
      sessionOf.set(placed.thread, placed.session)
      if (options.apex) service.made(placed.thread, options.apex)
    },
    worktrees: async () => false,
    userRoot: join(root, "user"),
    emit: () => {},
    now,
  }
  const service = new Apexes(deps)

  // ── The world ──
  const AREAS = ["Mobile apps", "Billing and invoices", "Search index", "Desk transcript", "Sync daemon", "Cloud sandboxes", "Docs site", "Release pipeline", "Auth and accounts", "Rail sidebar", "Notifications", "Data export"]
  const apexes: { thread: string; conversation: string; name: string }[] = []
  for (let n = 0; n < APEXES; n += 1) {
    const name = AREAS[n % AREAS.length]!
    const made = await service.create({
      name: `${name}${n >= AREAS.length ? ` ${n}` : ""}`,
      description: `${name}: features, fixes and performance for the ${name.toLowerCase()}.\nCovers: src/${name.toLowerCase().replace(/\W+/g, "-")}, its tests and its docs, release notes for it, and its budgets.\nNot: anything another Apex covers; the API (Backend).`,
      cwd: folder, harness: "claude", clientKey: `apex-${n}`,
    }, "person")
    if ("refused" in made) throw new Error(made.why)
    apexes.push({ thread: made.thread, conversation: made.conversation, name })
    // A long plan, near its cap, and long rules.
    const notes = join(root, "user", "apexes", made.thread)
    mkdirSync(notes, { recursive: true })
    const items = Array.from({ length: 80 }, (_, i) => `- [${i % 3 ? " " : "x"}] Item ${i} for ${name}: a step of the plan, with enough words to read as one.`)
    writeFileSync(join(notes, "PLAN.md"), `# ${name}\n\n## Now\n${items.slice(0, 30).join("\n")}\n\n## Next\n${items.slice(30, 60).join("\n")}\n\n## Blocked\n${items.slice(60).join("\n")}\n`)
    writeFileSync(join(notes, "RULES.md"), `${Array.from({ length: 40 }, (_, i) => `- Rule ${i} for ${name}: always do the careful thing, and say why in the commit.`).join("\n")}\n`)
  }
  // Fins under each Apex.
  for (let n = 0; n < FINS; n += 1) {
    const apex = apexes[n % apexes.length]!
    clock += 1_000
    const child = thread(`${apex.name} fin ${n}: fix the thing in ${apex.name.toLowerCase()}`, clock)
    store.keepEdge({
      child: ThreadIdSchema.parse(child.thread), parent: ThreadIdSchema.parse(apex.thread), parentSession: sessionOf.get(apex.thread)!, name: `fin-${n}`,
      role: "worker", origin: "started", asked: { brief: { objective: `Fix ${n}` } }, op: `start:${n}`, startedBy: store.person(), createdAt: clock,
    })
    const list = roster.get(apex.conversation) ?? []
    // SAFETY: a Fin's entry as `childEntry` makes one, with only the fields the digest reads.
    list.push({ bindingId: CHILDREN_BINDING, provider: "claude", nativeId: `fin-${n}`, kind: "subagent", title: `fin-${n}`, state: { kind: "working" }, observedAt: clock, since: clock, child: { thread: child.thread, name: `fin-${n}`, origin: "started", state: n % 5 ? { kind: "ended", outcome: "done" } : { kind: "working" } } } as NativeAgent)
    roster.set(apex.conversation, list)
  }
  // Threads of their own, most worked in this week.
  const TOPICS = ["fix flaky test in", "speed up", "write docs for", "refactor", "debug crash in", "plan the holiday rota", "look at", "review PR for"]
  const own: string[] = []
  for (let n = 0; n < THREADS; n += 1) {
    clock += 60_000
    const area = AREAS[n % AREAS.length]!.toLowerCase()
    own.push(thread(`${TOPICS[n % TOPICS.length]} ${area} ${n}`, clock).thread)
  }
  // A week of messages between Apexes.
  for (let n = 0; n < MESSAGES; n += 1) {
    const from = apexes[n % apexes.length]!
    const to = apexes[(n + 1) % apexes.length]!
    store.keepApexMessage({ request: randomUUID(), sender: { thread: ThreadIdSchema.parse(from.thread), session: sessionOf.get(from.thread)! }, thread: ThreadIdSchema.parse(to.thread), conversation: to.conversation, label: from.name, fin: { name: from.name }, at: clock - n * 60_000 })
  }
  // The host's list, as `SessionPublisher.named` says it: one row per Thread.
  const iso = (ms: number) => new Date(ms).toISOString()
  for (const [each, conversation] of conversationOf) {
    const session = sessions.get(conversation)!
    const apex = apexes.find((one) => one.thread === each)
    rows.push({ session: sessionOf.get(each)!, thread: each, threadTitle: session.title, conversation, harness: "claude", title: session.title, state: "idle", folder: session.cwd, createdAt: iso(clock - 30 * 86_400_000), activityAt: iso(clock), promptedAt: iso(apex ? clock - 9 * 86_400_000 : clock - Math.floor(Math.random() * 6 * 86_400_000)), generation: 1, ...(apex && { apex: { name: apex.name, at: clock } }) })
  }
  clock += 1_000

  // ── Wired as conversations/index.ts wires them ──
  let modelCalls = 0
  let promptChars = 0
  const model: RouterModel = {
    id: "stand-in/utility",
    label: "Stand-in",
    complete: async (request) => {
      modelCalls += 1
      promptChars += request.instructions.length + request.prompt.length
      const handle = PromptSchema.parse(JSON.parse(request.prompt)).apexes[0]?.handle ?? null
      return JSON.stringify({ to: handle, level: "likely", also: null, why: "stand-in", cluster: "stand in" })
    },
  }
  const ledApexes = (): RoutableApex[] => {
    const parents = new Set(store.edges().all.map((edge) => edge.parent))
    return [...parents].flatMap((each) => {
      const id = ThreadIdSchema.safeParse(each).data
      if (!id || store.edges().of(id) || store.apex(id)) return []
      const conversation = conversationOf.get(id)
      const session = conversation ? sessions.get(conversation) : undefined
      if (!conversation || !session) return []
      return [{ thread: id, handle: threadHandle(id, session.cwd, store.handleLength(id)), name: session.title ?? "", folder: session.cwd, conversation }]
    })
  }
  const recent = (each: string): string[] =>
    [...store.edges().children(each)].sort((a, b) => b.createdAt - a.createdAt).slice(0, 3)
      .flatMap((edge) => store.thread(edge.child)?.title ?? edge.asked.brief?.objective?.split(/[.\n]/, 1)[0] ?? [])
  const router = new ApexRouter({ apexes: () => service.entries(), ledApexes, recent, working: () => false, model: async (onUsage) => ({ ...model, complete: async (request, signal) => { onUsage(undefined); return model.complete(request, signal) } }), now })
  let threadsCalls = 0
  const belongingList = new KeptBelongingThreads()
  const belonging = new ApexBelonging({
    store: () => store,
    // As core-conversations.ts reads it: kept while the host's list is the same list.
    threads: () => belongingList.of(rows, () => {
      threadsCalls += 1
      return rows
    }),
    apexes: () => [...service.entries(), ...ledApexes()].map((apex) => ({ ...apex, fins: recent(apex.thread) })),
    route: (ask, options) => router.route(ask, options),
    attach: async () => ({ refused: "failed", why: "bench" }),
    link: async () => ({ refused: "failed", why: "bench" }),
    changed: () => {},
    path: join(root, "routing", "belongs.json"),
    now,
  })

  const results: Record<string, number> = {}
  const say = (key: string, value: number, unit: string) => {
    results[key] = value
    console.log(`${key.padEnd(44)} ${String(value).padStart(10)} ${unit}`)
  }
  console.log(`World: ${APEXES} Apexes, ${FINS} Fins, ${THREADS} Threads of their own, ${MESSAGES} messages between Apexes\n`)

  // Who's who: what every route, belonging ask, turn start and apexes event reads.
  say("list() ms", (await timed(20, () => service.list())).ms, "ms")
  say("entries() ms", (await timed(20, () => service.entries())).ms, "ms")
  say("between(apex) ms", (await timed(20, () => service.between(apexes[0]!.thread))).ms, "ms")
  say("ledApexes() ms", (await timed(20, () => ledApexes())).ms, "ms")
  say("belongingThreadsOf(rows) ms", (await timed(10, () => belongingThreadsOf(rows, clock))).ms, "ms")

  // Routing a draft: the host's own work around the one model call, and what the model is sent.
  let n = 0
  const routed = await timed(20, () => router.route({ text: `please speed up the search index and its tests now ${n++}`, folder }))
  say("route(draft) host ms (model stubbed)", routed.ms, "ms")
  modelCalls = 0
  promptChars = 0
  await router.route({ text: "please speed up the search index and its tests again", folder })
  say("route(draft) model calls", modelCalls, "calls")
  say("route(draft) prompt chars", promptChars, "chars")
  await router.route({ text: "please speed up the search index and its tests again", folder })
  say("route(same draft again) model calls", modelCalls - 1, "calls")

  // Belonging: a Thread's offer (asked once a Thread opens), judged then kept.
  modelCalls = 0
  threadsCalls = 0
  const first = await timed(1, () => belonging.belongs(own.at(-1)!))
  say("belongs(thread) first ms", first.ms, "ms")
  say("belongs(thread) first model calls", modelCalls, "calls")
  const kept = await timed(20, () => belonging.belongs(own.at(-1)!))
  say("belongs(thread) kept ms", kept.ms, "ms")
  threadsCalls = 0
  await belonging.belongs(own.at(-1)!)
  say("belongs(thread) kept threads() rebuilds", threadsCalls, "rebuilds")

  // An Apex's Overview: its latest work elsewhere, judging at most a few a look.
  modelCalls = 0
  threadsCalls = 0
  const look = await timed(1, () => belonging.elsewhere(apexes[0]!.thread))
  say("elsewhere(apex) first ms", look.ms, "ms")
  say("elsewhere(apex) first model calls", modelCalls, "calls")
  say("elsewhere(apex) first threads() rebuilds", threadsCalls, "rebuilds")
  threadsCalls = 0
  const again = await timed(5, () => belonging.elsewhere(apexes[0]!.thread))
  say("elsewhere(apex) again ms", again.ms, "ms")
  say("elsewhere(apex) again threads() rebuilds", threadsCalls / 5, "rebuilds")

  // An Apex's turn start: its standing lines and turn lines, and the characters they put in its context.
  const apex = apexes[0]!
  const standing = await timed(10, () => service.standing(apex.conversation, new Set()))
  say("standing(apex) ms", standing.ms, "ms")
  say("standing(apex) chars", Object.values(standing.last).join("\n").length, "chars")
  const turn = await timed(1, () => service.turnLines(apex.conversation, true))
  say("turnLines(apex) first ms", turn.ms, "ms")
  say("turnLines(apex) first chars", turn.last.join("\n").length, "chars")
  const turnAgain = await timed(10, () => service.turnLines(apex.conversation))
  say("turnLines(apex) again ms", turnAgain.ms, "ms")
  say("turnLines(apex) again chars", turnAgain.last.join("\n").length, "chars")
  say("healthMoved() ms", (await timed(10, () => service.healthMoved())).ms, "ms")

  // The Overview's other host reads.
  say("plan(apex) ms", (await timed(20, () => service.plan(apex.thread))).ms, "ms")
  say("rules(apex) ms", (await timed(20, () => service.rules(apex.thread, "apex"))).ms, "ms")
  say("suggestions() ms", (await timed(10, () => service.suggestions(() => false))).ms, "ms")
  say("apexes bytes", JSON.stringify(service.list()).length, "bytes")

  // Gathering: Threads of their own moved under an Apex.
  const gather = own.slice(0, 20)
  const gathered = await timed(1, () => service.gather(apex.thread, gather, true, "person"))
  say("gather(20 threads) ms", gathered.ms, "ms")
  say("gather(20 threads) moved", "refused" in gathered.last ? 0 : gathered.last.moved.length, "threads")

  // NOTES.md at its caps (every section full, each line its longest): what a Fin's start and a message to one read of it.
  const kinds: SharedNoteKind[] = ["asked", "everyone", "decided", "learned", "pulls", "files"]
  const full = withSharedNotes(undefined, kinds.flatMap((kind) => Array.from({ length: 60 }, (_, i) => ({ kind, at: clock - i * 60_000, by: `fin:fin-${i}`, text: `${kind} ${i}: ${"the search index rebuild keeps its shards warm and its budget held ".repeat(6)}`.slice(0, 400) }))))!
  say("NOTES.md at its caps bytes", full.length, "bytes")
  const brief = "Speed up the search index rebuild and keep its budget"
  const forBrief = await timed(20, () => notesForBrief(full, brief))
  say("notesForBrief(full NOTES.md) ms", forBrief.ms, "ms")
  say("notesForBrief(full NOTES.md) chars carried", forBrief.last.join("\n").length, "chars")
  const since = await timed(20, () => notesSince(full, clock - 3_600_000, brief, "fin:fin-1", "a message"))
  say("notesSince(full NOTES.md) ms", since.ms, "ms")
  say("notesSince(full NOTES.md) chars carried", since.last.join("\n").length, "chars")

  if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify({ world: { apexes: APEXES, fins: FINS, threads: THREADS, messages: MESSAGES }, results }, null, 2)}\n`)
  store.close()
} finally {
  rmSync(root, { recursive: true, force: true })
}
