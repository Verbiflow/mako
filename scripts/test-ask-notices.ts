import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { setImmediate as turn } from "node:timers/promises"
import { childEntry, ThreadParentSchema } from "@mako/host/contracts/agents"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { NativeAgentSchema, type NativeAgent } from "@mako/host/contracts/native-agents"
import type { AgentAsk } from "@mako/host/contracts/agent-asks"
import { UNREPAIRED_READ, type LiveBatch, type LiveSnapshot, type LiveSummary } from "@mako/host/contracts/live-conversations"
import type { ContinuationResolution } from "@mako/host/contracts/thread-continuation"
import type { LiveHistoryChunk, LiveHistoryRead } from "@mako/host/contracts/live-history"
import { toast } from "sonner"

/**
 * Every ask said to the person stands for exactly as long as it's open: after every step of generated runs, each ask
 * still open has its notice in the attention centre, and no notice the person hasn't seen stands for an ask that isn't;
 * and no Session goes back to a revision older than one the window took of it, shown, listed or let go, since what was
 * answered by then would be asked again.
 * In the real renderer (`applyLiveBatch`, `applyLiveSnapshot`, `hydrateLiveSummaries`, `applyThreadActivity`, the
 * notification store and its visibility), over every source of an ask:
 * - an Apex Thread of two Sessions, older and newest, each with its own approval, question or tool ask and its own sign-out;
 * - two Fins asking approvals, questions and tool asks, heard by the newest Session alone, as the host sends them (`finReaders`);
 * - a Session another device runs, listed here, asking as its account's list says;
 * - an app outside Mako waiting on the person.
 * Asks open, are answered, and replace one another in any order; a Session starts and ends turns; reads of a Session
 * go out and are answered late and out of order, after newer batches; the window opens a Session and lets it go, loses
 * it and lists it again; the person looks at one subject or another; and the host restarts, its numbers begun again,
 * while reads of the start before are still out, each start named as a host names it (some with no generation, as a
 * build's before them, some after a data root's record was lost), none in the order any clock says. What the window can't know isn't checked: a
 * Session's own asks while it holds none of that Session, and the Fins' while it doesn't hold the newest, which alone
 * hears them. `SEEDS=<n>` runs more than CI's 300; a failure names its seed and step, and `SEED=<seed>` runs that one.
 */
/** The window's bridge: each read of a Session waits in the run's queue to be answered, late and in any order. */
let readSnapshot: (id: string) => Promise<LiveSnapshot | null> = async () => { throw new Error("no run") }
/** How the bridge goes on with a Thread opened by its path (`readContinuation`), answered when a case says. */
let resolveContinuation: (path: string) => Promise<ContinuationResolution> = async () => { throw new Error("no run") }
const bridgeMethods = { liveSnapshot: (id: string) => readSnapshot(id), resolveContinuation: (path: string) => resolveContinuation(path), livePermission: async () => {}, answerAgentAsk: async () => {}, liveClose: async () => {} }
/** The bridge, which a case gives the paged read a window opens a Session elsewhere by (`liveRead`) while it uses it. */
const bridge: typeof bridgeMethods & { liveRead?: (id: string, part: LiveHistoryRead) => Promise<LiveHistoryChunk> } = bridgeMethods
Object.defineProperty(globalThis, "window", { value: { mako: bridge }, configurable: true })
/**
 * The renderer's timers on a clock the run moves (a read's backoff, an animation frame), not the wall's: a step
 * moves it a frame, and the end of a run moves it as far as the last backoff asks. On real time every run waited out
 * its retries, and 300 of them took five minutes.
 */
const clock = (() => {
  let now = 0, ids = 0
  const due = new Map<number, { at: number; run: () => void }>()
  return {
    set: (run: () => void, ms = 0) => (due.set((ids += 1), { at: now + Math.max(0, ms), run }), ids),
    clear: (id?: number) => {
      if (id !== undefined) due.delete(id)
    },
    /** Runs every timer due by `ms` from now in the order it's due, each with its microtasks settled after it. */
    async advance(ms: number) {
      const until = now + ms
      for (;;) {
        const [id, next] = [...due].reduce<[number, { at: number; run: () => void }] | undefined>((first, each) => (!first || each[1].at < first[1].at ? each : first), undefined) ?? []
        if (!next || next.at > until) break
        due.delete(id!)
        now = next.at
        next.run()
        for (let wait = 0; wait < 6; wait += 1) await turn()
      }
      now = until
    },
  }
})()
Object.assign(globalThis, {
  setTimeout: (run: () => void, ms?: number) => clock.set(run, ms),
  clearTimeout: clock.clear,
  requestAnimationFrame: (run: () => void) => clock.set(run, 16),
  cancelAnimationFrame: clock.clear,
})
const { acpStore } = await import("../src/state/acp-state")
const { applyLiveBatch, applyLiveSnapshot, hydrateLive, hydrateLiveSummaries, listLive, liveFailure, readContinuation, readLive, readLives, recaptureLive, refreshOnOpen, refreshReconnectedOwner, unlistLive, unloadLive } = await import("../src/state/live-recovery")
const { installNotificationEnvironment, notificationsStore, reconcileVisible, subjectId } = await import("../src/state/notifications")
const { applyThreadGroupChange } = await import("../src/state/thread-groups")
const { applyThreadActivity } = await import("../src/state/threads")
const { answerLiveApproval } = await import("../src/state/live-approvals")
const { answerAgentAsk } = await import("../src/state/agent-ask-cards")
const { readBackLive } = await import("../src/state/live-recovery")
const { acp } = await import("../src/state/acp")
const { personNow } = await import("../src/state/screen-origin")
const { currentStarts, receivingLive } = await import("../src/state/live-door")
const { watchDoor } = await import("./live-door-watch")
// Every change to what a host said of a conversation, in every case and run, goes through the door.
const door = watchDoor(acpStore, receivingLive)
const throughTheDoor = (what: string) => assert.deepEqual(door.strays.splice(0), [], `${what}: changed a conversation's state without going through the door`)

/** mulberry32: the same run from the same seed. */
function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The generated asks: provider approvals and questions, agent tool asks, and a Fin's limit or remote wait. */
type Kind = "approval" | "question" | "needs-you" | "agent"
type Ask = { id: string; kind: Kind }
const agentAsk = (id: string): AgentAsk => ({ id, at: 1, want: { kind: "move", move: id, handsOff: true } })
// A tool ask is needs-you on its own conversation and a named approval on its Fin's path.
const noticeKind = (ask: Ask, fin = false) => ask.kind === "agent" ? fin ? "approval" : "needs-you" : ask.kind
/** One Session of the Apex Thread, as its host has it at one revision. */
type SessionState = { own?: Ask; signIn?: number; running: boolean }
const SESSIONS = ["older", "newest"] as const
type Session = (typeof SESSIONS)[number]
const FINS = ["a", "b"] as const
type Fin = (typeof FINS)[number]
/** Something of each Session of the Apex Thread. */
interface BySession<Value> { older: Value; newest: Value }
/** What each Fin asks the person now, if anything. */
interface FinAsks { a?: Ask; b?: Ask }
/** What the Session another device runs and the app outside Mako ask now, if anything. */
interface OtherAsks { remote?: Ask; outside?: number }

// The person looks at whichever subjects the run says, the window focused.
let visible = new Set<string>()
installNotificationEnvironment({
  visibleSubjects: () => visible, focused: () => true, now: () => Date.now(), cue: () => {}, toast: () => {}, dismissToast: () => {},
  desktop: async () => true, dismissDesktop: () => {}, badge: () => {}, schedule: () => () => {}, open: () => {}, announces: () => true,
})

async function run(seed: number, steps: number): Promise<Record<string, number>> {
  const pick = random(seed)
  const choose = <Value>(values: readonly Value[]) => values[Math.floor(pick() * values.length)]!
  const thread = ThreadIdSchema.parse(randomUUID())
  const ids = { older: SessionIdSchema.parse(randomUUID()), newest: SessionIdSchema.parse(randomUUID()) }
  const keys = { older: `older-${seed}`, newest: `newest-${seed}` }
  const remote = `remote-${seed}`, outside = `/outside/${seed}.jsonl`
  const subjects = { older: subjectId({ kind: "live", key: keys.older }), newest: subjectId({ kind: "live", key: keys.newest }), remote: subjectId({ kind: "live", key: remote }), outside: subjectId({ kind: "thread", path: outside }) }
  const finIds = { a: randomUUID(), b: randomUUID() }
  const quiet = (fin: Fin) => childEntry(ThreadParentSchema.parse({
    child: finIds[fin], parent: thread, parentSession: ids.older, name: `fin-${fin}`, role: "worker", origin: "started",
    asked: { brief: { objective: "Work" }, harness: "claude" }, op: `start-${fin}`, startedBy: { kind: "agent", session: ids.older }, createdAt: 1,
  }), { source: "live" }, {})
  let counter = 0
  const next = (prefix: string) => `${prefix}${(counter += 1)}`
  const counts = { asked: 0, answered: 0, replaced: 0, turns: 0, lateReads: 0, staleReads: 0, oldStartReads: 0, restarts: 0, legacyStarts: 0, needsYou: 0, agentAsks: 0, recaptures: 0, batchesDuringReads: 0, listings: 0, listingsDuringReads: 0, strays: 0, opened: 0, letGo: 0, removed: 0, looked: 0, several: 0 }

  // The host: each Session's state by its start and revision, the Fins (told to the newest alone), the remote Session,
  // the outside app. A restart is a new start (`E<n>`), its numbers begun again, what it holds carried over.
  const revisions: BySession<number> = { older: 1, newest: 1 }
  const history: BySession<Map<string, SessionState>> = { older: new Map(), newest: new Map() }
  const fins: FinAsks = {}
  // What the remote Session and the outside app ask, kept beside the Apex Thread's Sessions.
  const others: OtherAsks = {}
  const host = { start: 0, revision: revisions, history, fins, finsAt: new Map<string, FinAsks>(), remote: others.remote, outside: others.outside }
  // Each start's epoch as its host names it (`LiveConversations.epoch`): its generation on its data root, the root's
  // name, and a random part, here a clock that takes any value and sometimes goes back, which nothing may read as an
  // order. Some starts are a build's from before generations, with none; some follow a data root whose record was lost,
  // their generation begun again under a new name. Neither can be ordered against the others.
  const epochs: string[] = []
  const root = { name: `root${seed}`.padEnd(8, "0"), generation: 0, clock: Math.floor(pick() * 1e9) }
  const nameStart = () => {
    root.clock = pick() < 0.3 ? root.clock - Math.floor(pick() * 1e6) : Math.floor(pick() * 1e9)
    const kind = epochs.length === 0 ? "tagged" : choose(["tagged", "tagged", "tagged", "legacy", "lost"] as const)
    if (kind === "legacy") return `L${seed}x${epochs.length}c${Math.abs(root.clock).toString(36)}`
    if (kind === "lost") Object.assign(root, { name: `lost${seed}x${epochs.length}`.padEnd(8, "0"), generation: 0 })
    root.generation += 1
    return `g${root.generation}.${root.name}.${Math.abs(root.clock).toString(36)}`
  }
  epochs.push(nameStart())
  const epochOf = (start: number) => epochs[start]!
  const at = (epoch: string, revision: number) => `${epoch}:${revision}`
  const stampOf = (session: Session) => at(epochOf(host.start), host.revision[session])
  for (const session of SESSIONS) host.history[session].set(stampOf(session), { running: false })
  host.finsAt.set(stampOf("newest"), {})
  const now = (session: Session) => host.history[session].get(stampOf(session))!
  const roster = (fins: FinAsks) => ({
    limited: false,
    agents: FINS.map((fin): NativeAgent => {
      const ask = fins[fin]
      const entry = quiet(fin)
      return ask ? NativeAgentSchema.parse({ ...entry, child: { ...entry.child!, state: { kind: "blocked", question: `Fin ${fin} asks ${ask.id}`, on: "person", ask: { kind: noticeKind(ask, true), ...(ask.kind === "agent" && { named: true }), id: ask.id, options: [{ label: "Yes" }, { label: "No" }] } } } }) : entry
    }),
  })
  const permissions = (state: SessionState) => {
    if (!state.own || state.own.kind === "agent") return []
    // SAFETY: a permission request as the window reads it: its id, its words, and for a question, the question.
    return [{ id: state.own.id, observationId: state.own.id, sessionId: "s", title: `Run ${state.own.id}`, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }], ...(state.own.kind === "question" && { questions: [{ question: `Which ${state.own.id}?` }] }) } as never]
  }
  const control = (state: SessionState): NonNullable<LiveSnapshot["control"]> => ({
    activeBindingId: "00000000-0000-4000-8000-000000000001", bindings: [], transfers: [], merges: [],
    asks: state.own?.kind === "agent" ? [agentAsk(state.own.id)] : [],
  })
  const requests = (state: SessionState) => {
    if (!state.signIn) return []
    // SAFETY: a message held on a sign-out as the window reads it: its id, its state and its hold.
    return [{ id: `held-${state.signIn}`, text: "Go on", attachments: [], status: "held", createdAt: 1, signIn: { harness: "codex", account: "me", credential: "c", at: state.signIn } } as never]
  }
  const sessionOf = (session: Session, state: SessionState) => ({ id: keys[session], harness: "codex", cwd: "/fixture", title: `The ${session} Session`, status: state.running ? "running" as const : "ready" as const, connection: "connected" as const, modes: [], currentMode: null, configOptions: [] })
  const snapshot = (session: Session, epoch = epochOf(host.start), revision = host.revision[session]): LiveSnapshot => {
    const state = host.history[session].get(at(epoch, revision))!
    // The older Session never hears the Fins: its roster is theirs as it read them in, before any asked.
    const fins = session === "newest" ? host.finsAt.get(at(epoch, revision))! : {}
    return { session: sessionOf(session, state), threadId: thread, sessionId: ids[session], epoch, revision, createdAt: session === "older" ? 1 : 2, blocks: [], requests: requests(state), permissions: permissions(state), control: control(state), base: null, nativeAgents: roster(fins) }
  }
  /** What the window holds of each Session: not at all, listed, or shown. */
  const held = (session: Session) => acpStore.get().conversations[keys[session]]?.kind === "live"
  const heldRevision = (session: Session) => acpStore.get().conversations[keys[session]]?.revision
  /** What the window holds of a Session as of: its host's start and its revision there. */
  const heldAt = (session: Session) => {
    const conversation = acpStore.get().conversations[keys[session]]
    return conversation?.revision === undefined || !conversation.epoch ? undefined : { epoch: conversation.epoch, revision: conversation.revision }
  }
  /** A change to one Session: its next revision, sent to the window while it holds the Session. */
  const change = (session: Session, state: Partial<SessionState>, what: Partial<LiveBatch>, fins?: FinAsks) => {
    const before = now(session)
    const finsBefore = session === "newest" ? host.finsAt.get(stampOf(session))! : undefined
    const revision = (host.revision[session] += 1)
    host.history[session].set(stampOf(session), { ...before, ...state })
    if (session === "newest") host.finsAt.set(stampOf(session), fins ?? finsBefore!)
    if (!held(session)) return
    // A batch while a read of the Session is out: taken or waiting on it, the read no longer speaks alone.
    if (reads.some((read) => read.session === session)) counts.batchesDuringReads += 1
    lastSent[session] = { start: host.start, revision }
    applyLiveBatch({ id: keys[session], revision, epoch: epochOf(host.start), updates: [], ...what })
  }
  const listRemote = (initial = false) => {
    const ask = host.remote
    const summary: LiveSummary = { session: { id: remote, harness: "codex", cwd: "/elsewhere", title: "Elsewhere", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }, revision: counter, createdAt: 3, elsewhere: "another Mac", ...(ask && { waitingOn: `Wait ${ask.id}`, attention: { kind: noticeKind(ask), key: ask.id } }) }
    if (initial) listLive([summary])
    else hydrateLiveSummaries([summary], "reconnect")
  }
  /** Reads of a Session out now (the window's own, recovering, or the run's), answered as of when they were asked. */
  const reads: { session: Session; epoch: string; revision: number; answer: (snapshot: LiveSnapshot) => void }[] = []
  readSnapshot = (id) => {
    const session = SESSIONS.find((each) => keys[each] === id)
    // A retry left from a case or a run before this one: its conversation isn't this host's.
    if (!session) return Promise.reject(new Error("That conversation isn't on this host"))
    return new Promise((answer) => reads.push({ session, epoch: epochOf(host.start), revision: host.revision[session], answer }))
  }
  const settle = async () => {
    for (let wait = 0; wait < 6; wait += 1) await turn()
    await clock.advance(16)
  }
  const trail: string[] = []

  /** The newest batch the window was sent of each Session, by its start and revision: it holds at least that in the end. */
  const lastSent: BySession<{ start: number; revision: number } | undefined> = { older: undefined, newest: undefined }
  /** The newest the window has taken of each Session, its start and revision there, held now or not: never gone back past. */
  const newestTaken: BySession<{ start: number; revision: number }> = { older: { start: 0, revision: 1 }, newest: { start: 0, revision: 1 } }
  const check = (what: string) => {
    for (const session of SESSIONS) {
      const held = heldAt(session)
      if (!held) continue
      const taken = { start: epochs.indexOf(held.epoch), revision: held.revision }
      const before = newestTaken[session]
      assert.ok(taken.start > before.start || (taken.start === before.start && taken.revision >= before.revision), `seed ${seed}, after ${what}: the window took the ${session} Session back from ${before.revision} of start ${before.start} to ${taken.revision} of start ${taken.start}, answered asks with it\n${trail.slice(-16).join("\n")}`)
      newestTaken[session] = taken
    }
    const shown = notificationsStore.get().items.filter((item) => ["approval", "question", "needs-you"].includes(item.kind))
    const open = new Set<string>()
    const unknown = new Set<string>()
    for (const session of SESSIONS) {
      const held = heldAt(session)
      const state = held && host.history[session].get(at(held.epoch, held.revision))
      if (!state) {
        unknown.add(subjects[session])
        continue
      }
      if (state.own) open.add(`${subjects[session]}:${noticeKind(state.own)}:${state.own.id}`)
      // A sign-out waits behind its own approval or question, and is said once that's answered.
      if (state.signIn && !state.own) open.add(`${subjects[session]}:needs-you:sign-in:${state.signIn}`)
    }
    const newestAt = heldAt("newest")
    const fins = (newestAt && host.finsAt.get(at(newestAt.epoch, newestAt.revision))) || {}
    const finsKnown = newestAt !== undefined
    if (host.remote) open.add(`${subjects.remote}:${noticeKind(host.remote)}:${host.remote.id}`)
    if (host.outside !== undefined) open.add(`${subjects.outside}:needs-you:external:${host.outside}`)
    const where = () => `seed ${seed}, after ${what}:\n${trail.slice(-16).join("\n")}\nshown ${JSON.stringify(shown.map((item) => `${item.id}${item.seen ? " (seen)" : ""}`))}`
    for (const ask of open) assert.ok(shown.some((item) => item.id === ask), `${where()}\nan open ask has no notice: ${ask}`)
    for (const fin of FINS) {
      const ask = fins[fin]
      if (ask) assert.ok(shown.some((item) => item.id.endsWith(`:${noticeKind(ask, true)}:fin:${finIds[fin]}:${ask.id}`)), `${where()}\nFin ${fin}'s open ${ask.id} has no notice`)
    }
    for (const item of shown) {
      if (item.seen) continue
      const fin = item.id.includes(":fin:")
      if (fin) {
        if (!finsKnown) continue
        assert.ok(FINS.some((each) => fins[each] && item.id.endsWith(`:${noticeKind(fins[each]!, true)}:fin:${finIds[each]}:${fins[each]!.id}`)), `${where()}\na notice stands for a Fin's ask that isn't open: ${item.id}`)
      } else if (!unknown.has(item.subject.id)) assert.ok(open.has(item.id), `${where()}\na notice stands for an ask that isn't open: ${item.id}`)
    }
    if (open.size + FINS.filter((fin) => fins[fin]).length > 1) counts.several += 1
  }

  notificationsStore.set({ items: [] })
  acpStore.set({ activeKey: null, conversations: {} })
  // A run begins holding nothing: letting the last run's Sessions go is the fixture's, not a way in.
  door.strays.splice(0)
  visible = new Set()
  applyThreadGroupChange({ thread, group: { id: thread, sessions: [ids.older, ids.newest].map((id) => ({ id, origin: "started" as const, started: true })) } })
  for (const session of SESSIONS) {
    applyLiveSnapshot(snapshot(session))
    unloadLive(session === "older" ? keys.older : keys.newest)
  }
  acpStore.set({ activeKey: null })
  listRemote(true)
  for (let step = 0; step < steps; step += 1) {
    const roll = pick()
    const session = choose(SESSIONS)
    if (roll < 0.3) {
      // An ask opens, or one replaces another: a Session's own, a sign-out, a Fin's, the remote Session's, the outside app's.
      const source = choose(["own", "own", "sign-in", "fin", "fin", "remote", "outside"] as const)
      // A Session asks through its provider or Mako's tools; a Fin can ask either way too.
      const kind = choose(source === "own" ? ["approval", "question", "agent"] as const : source === "fin" ? ["approval", "question", "agent"] as const : ["approval", "question", "needs-you"] as const)
      const id = next("q")
      // A Fin's tree's limit notice asks nothing of the person (`personAsks`), so a Fin's asks are its own questions.
      const ask: Ask = { id, kind }
      if (kind === "agent") counts.agentAsks += 1
      if (kind === "needs-you" && (source === "fin" || source === "remote")) counts.needsYou += 1
      if (source === "own") {
        if (now(session).own) counts.replaced += 1
        else counts.asked += 1
        trail.push(`the ${session} Session asks ${ask.kind} ${ask.id}`)
        const state = { ...now(session), own: ask }
        change(session, { own: ask }, { permissions: permissions(state), control: control(state) })
      } else if (source === "sign-in") {
        if (now(session).signIn) continue
        counts.asked += 1
        const at = counter += 1
        trail.push(`the ${session} Session is signed out at ${at}`)
        change(session, { signIn: at }, { requests: requests({ ...now(session), signIn: at }) })
      } else if (source === "fin") {
        const fin = choose(FINS)
        if (host.fins[fin]) counts.replaced += 1
        else counts.asked += 1
        host.fins = { ...host.fins, [fin]: ask }
        trail.push(`Fin ${fin} asks ${ask.kind} ${ask.id}`)
        change("newest", {}, { nativeAgents: roster(host.fins) }, host.fins)
      } else if (source === "remote") {
        if (host.remote) counts.replaced += 1
        else counts.asked += 1
        host.remote = ask
        trail.push(`the remote Session asks ${ask.kind} ${ask.id}`)
        listRemote()
      } else {
        if (host.outside !== undefined) continue
        counts.asked += 1
        host.outside = counter += 1
        trail.push(`the outside app asks at ${host.outside}`)
        applyThreadActivity(outside, { provider: "claude", since: host.outside, status: "needs-input", detail: "Allow?" })
      }
    } else if (roll < 0.55) {
      // An ask is answered.
      const source = choose(["own", "sign-in", "fin", "remote", "outside"] as const)
      if (source === "own" && now(session).own) {
        counts.answered += 1
        const own = now(session).own!
        // The person answers it in this window, half the time: the answer's receipt is read back late, as it lands.
        const here = held(session) && pick() < 0.5
        trail.push(`the ${session} Session's ${own.id} answered${here ? " in this window" : ""}`)
        change(session, { own: undefined }, { permissions: [], control: control({ ...now(session), own: undefined }) })
        if (here) {
          // SAFETY: the answer as the approval card sends it; this window's bridge takes any.
          const allow = { outcome: "selected", optionId: "allow" } as never
          if (own.kind === "agent") void answerAgentAsk(keys[session], agentAsk(own.id), true)
          else void answerLiveApproval(keys[session], own.id, allow)
        }
      } else if (source === "sign-in" && now(session).signIn) {
        counts.answered += 1
        trail.push(`the ${session} Session is signed in again`)
        change(session, { signIn: undefined }, { requests: [] })
      } else if (source === "fin") {
        const fin = choose(FINS)
        if (!host.fins[fin]) continue
        counts.answered += 1
        trail.push(`Fin ${fin}'s ${host.fins[fin]!.id} answered`)
        host.fins = { ...host.fins, [fin]: undefined }
        change("newest", {}, { nativeAgents: roster(host.fins) }, host.fins)
      } else if (source === "remote" && host.remote) {
        counts.answered += 1
        trail.push(`the remote Session's ${host.remote.id} answered`)
        host.remote = undefined
        listRemote()
      } else if (source === "outside" && host.outside !== undefined) {
        counts.answered += 1
        trail.push("the outside app goes on")
        host.outside = undefined
        applyThreadActivity(outside, { provider: "claude", since: counter += 1, status: "active" })
      } else continue
    } else if (roll < 0.62) {
      counts.turns += 1
      const running = !now(session).running
      trail.push(`the ${session} Session ${running ? "starts" : "ends"} a turn`)
      change(session, { running }, { session: sessionOf(session, { ...now(session), running }) })
    } else if (roll < 0.7) {
      // The window reads a Session now (it opens it, or recovers it), or reads it into a new view of its history (a
      // recapture, `live-history`), answered later.
      if (held(session) && pick() < 0.35) {
        counts.recaptures += 1
        trail.push(`the window recaptures the ${session} Session at ${host.revision[session]}`)
        void recaptureLive(keys[session])
      } else {
        trail.push(`the window reads the ${session} Session at ${host.revision[session]}`)
        void hydrateLive(keys[session])
      }
    } else if (roll < 0.8) {
      // A read is answered, any of those out, as of when it was asked.
      const read = reads.splice(Math.floor(pick() * reads.length), 1)[0]
      if (!read) continue
      counts.lateReads += 1
      if (read.epoch === heldAt(read.session)?.epoch && read.revision < (heldRevision(read.session) ?? 0)) counts.staleReads += 1
      if (read.epoch !== epochOf(host.start)) counts.oldStartReads += 1
      trail.push(`the read of the ${read.session} Session at ${read.revision} of ${read.epoch} is answered`)
      read.answer(snapshot(read.session, read.epoch, read.revision))
    } else if (roll < 0.86) {
      if (held(session) && acpStore.get().conversations[keys[session]]?.hydrated) {
        counts.letGo += 1
        acpStore.set({ activeKey: null })
        trail.push(`the window lets the ${session} Session go: ${String(unloadLive(keys[session]))}`)
      } else {
        counts.opened += 1
        trail.push(`the window opens the ${session} Session at ${host.revision[session]}`)
        applyLiveSnapshot(snapshot(session))
      }
    } else if (roll < 0.9) {
      if (!held(session)) {
        trail.push(`the window lists the ${session} Session again at ${host.revision[session]}`)
        applyLiveSnapshot(snapshot(session))
        unloadLive(keys[session])
      } else {
        counts.removed += 1
        trail.push(`the window loses the ${session} Session`)
        unlistLive([keys[session]])
      }
    } else if (roll < 0.92) {
      // A snapshot no read brought, of a start this window can't place (another data root's), saying what the Session
      // said long ago: it never replaces what the window holds.
      if (!held(session)) continue
      counts.strays += 1
      const state = snapshot(session, epochOf(0), 1)
      trail.push(`a stray answer of another data root says the ${session} Session as it began`)
      applyLiveSnapshot({ ...state, epoch: `g1.stray${seed}x.${counter}` })
    } else if (roll < 0.94) {
      // The host lists a Session the window holds as it stands (a listing, or a reconnect's summaries): its start and
      // revision now, which a read out no longer speaks alone against. One it doesn't hold is listed without its asks,
      // which only its batches and snapshots say.
      if (!held(session)) continue
      counts.listings += 1
      if (reads.some((read) => read.session === session)) counts.listingsDuringReads += 1
      const state = now(session)
      const summary: LiveSummary = { session: sessionOf(session, state), threadId: thread, sessionId: ids[session], epoch: epochOf(host.start), revision: host.revision[session], createdAt: session === "older" ? 1 : 2 }
      trail.push(`the host lists the ${session} Session at ${host.revision[session]} of ${epochOf(host.start)}`)
      if (pick() < 0.5) listLive([summary])
      else hydrateLiveSummaries([summary], "reconnect")
    } else if (roll < 0.96) {
      // The host restarts: a new start, its numbers begun again, holding what it held. It tells the window by what it sends
      // from then on; reads the last start had out are answered late, as that start had it.
      counts.restarts += 1
      epochs.push(nameStart())
      if (!epochs.at(-1)!.startsWith("g")) counts.legacyStarts += 1
      host.start += 1
      for (const each of SESSIONS) {
        const carried = host.history[each].get(at(epochOf(host.start - 1), host.revision[each]))!
        const fins = each === "newest" ? host.finsAt.get(at(epochOf(host.start - 1), host.revision[each]))! : undefined
        host.revision[each] = 1
        host.history[each].set(stampOf(each), carried)
        if (fins) host.finsAt.set(stampOf(each), fins)
      }
      trail.push(`the host restarts as ${epochOf(host.start)}`)
    } else {
      counts.looked += 1
      visible = new Set(Object.values(subjects).filter(() => pick() < 0.3))
      trail.push(`the person looks at ${[...visible].join(" ") || "nothing"}`)
      reconcileVisible()
    }
    await settle()
    check(trail.at(-1)!)
    throughTheDoor(`seed ${seed}, after ${trail.at(-1)!}`)
  }
  // Every read answered, and every Session held again as it stands: everything open has its notice, nothing more.
  // Reads it asks again after a while (`hydrateLive`'s backoff) are waited for, and answered too.
  for (let round = 0, quiet = 0; round < 80 && quiet < 3; round += 1) {
    const read = reads.shift()
    if (!read) {
      quiet += 1
      await clock.advance(8_000)
      await settle()
      continue
    }
    quiet = 0
    read.answer(snapshot(read.session, read.epoch, read.revision))
    await settle()
  }
  // What it was sent of a Session it still holds, it holds, or newer: no batch waiting on a read is dropped by it.
  for (const session of SESSIONS) {
    const sent = lastSent[session], heldNow = heldAt(session)
    if (!sent || !heldNow) continue
    const taken = { start: epochs.indexOf(heldNow.epoch), revision: heldNow.revision }
    assert.ok(taken.start > sent.start || (taken.start === sent.start && taken.revision >= sent.revision), `seed ${seed}: the window was sent the ${session} Session's revision ${sent.revision} of start ${sent.start} and holds only ${taken.revision} of start ${taken.start}\n${trail.slice(-16).join("\n")}`)
  }
  for (const session of SESSIONS) if (!held(session)) applyLiveSnapshot(snapshot(session))
  await settle()
  check("the end")
  throughTheDoor(`seed ${seed}, at the end`)
  return counts
}

// Whatever brings a snapshot (a read, or an action's answer), one older than the revision this window holds of its
// conversation, shown or only listed after it was let go of, is past: taken, it would ask an answered question again.
{
  const thread = ThreadIdSchema.parse(randomUUID()), session = SessionIdSchema.parse(randomUUID()), key = "listed-past"
  const fin = childEntry(ThreadParentSchema.parse({ child: randomUUID(), parent: thread, parentSession: session, name: "fin", role: "worker", origin: "started", asked: { brief: { objective: "Work" }, harness: "claude" }, op: "start-fin", startedBy: { kind: "agent", session }, createdAt: 1 }), { source: "live" }, {})
  const asking = NativeAgentSchema.parse({ ...fin, child: { ...fin.child!, state: { kind: "blocked", question: "Which?", on: "person", ask: { kind: "question", id: "which", options: [{ label: "This" }] } } } })
  const at = (revision: number, agents: NativeAgent[]): LiveSnapshot => ({ session: { id: key, harness: "codex", cwd: "/fixture", title: "Listed", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }, threadId: thread, sessionId: session, epoch: "E", revision, createdAt: 1, blocks: [], requests: [], permissions: [], base: null, nativeAgents: { agents, limited: false } })
  visible = new Set()
  notificationsStore.set({ items: [] })
  applyLiveSnapshot(at(1, [asking]))
  unloadLive(key)
  applyLiveBatch({ id: key, revision: 2, epoch: "E", updates: [], nativeAgents: { agents: [fin], limited: false } })
  applyLiveSnapshot(at(1, [asking]))
  assert.equal(acpStore.get().conversations[key]?.revision, 2, "a listed Session takes no snapshot older than it")
  assert.equal(notificationsStore.get().items.filter((item) => !item.seen).length, 0, "and its answered question isn't asked again")
}

// Host starts, ordered by their generation on one data root and never by any clock: a reply of an older start is past,
// whatever its revision, shown or listed, and a newer start is taken at once, though its clock went back. A reply whose
// order can't be established (a build's start from before generations, or a start this window never saw) never
// replaces what the window holds: the current host is read afresh instead, once.
{
  const thread = ThreadIdSchema.parse(randomUUID()), session = SessionIdSchema.parse(randomUUID())
  const fin = childEntry(ThreadParentSchema.parse({ child: randomUUID(), parent: thread, parentSession: session, name: "fin", role: "worker", origin: "started", asked: { brief: { objective: "Work" }, harness: "claude" }, op: "start-fin", startedBy: { kind: "agent", session }, createdAt: 1 }), { source: "live" }, {})
  const asking = NativeAgentSchema.parse({ ...fin, child: { ...fin.child!, state: { kind: "blocked", question: "Which?", on: "person", ask: { kind: "question", id: "which", options: [{ label: "This" }] } } } })
  // SAFETY: an approval as the window reads it.
  const approval = { id: "approve", observationId: "o", sessionId: "s", title: "Run", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] } as never
  const state = (key: string, epoch: string, revision: number, agents: NativeAgent[], permissions: never[] = []): LiveSnapshot => ({ session: { id: key, harness: "codex", cwd: "/fixture", title: "Restarted", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }, threadId: thread, sessionId: session, epoch, revision, createdAt: 1, blocks: [], requests: [], permissions, base: null, nativeAgents: { agents, limited: false } })
  /** The bridge's reads in turn: each waits to be answered, and says how many were asked. */
  const bridgeReads: ((snapshot: LiveSnapshot | null) => void)[] = []
  readSnapshot = () => new Promise((answer) => bridgeReads.push(answer))
  const unseen = () => notificationsStore.get().items.filter((item) => !item.seen).length
  /** The approval a Session shows, if any. */
  const approvalShown = (key: string) => {
    const conversation = acpStore.get().conversations[key]
    return conversation?.kind === "live" ? conversation.permission?.id : undefined
  }
  const fresh = () => {
    visible = new Set()
    notificationsStore.set({ items: [] })
    bridgeReads.length = 0
  }
  /** Answers each read of the bridge with `answer` as it goes out, one asked again after a backoff too: how many. */
  const answerEach = async (answer: () => LiveSnapshot) => {
    let reads = 0
    for (let quiet = 0; quiet < 2;) {
      const read = bridgeReads.shift()
      if (!read) {
        quiet += 1
        await clock.advance(8_000)
        continue
      }
      reads += 1
      read(answer())
      for (let wait = 0; wait < 6; wait += 1) await turn()
    }
    return reads
  }

  // Tagged starts of one data root, the newer's clock gone back: the newer is taken at once, the older's reply is past.
  {
    const key = "restarted-tagged", older = "g1.taggedroot.zzzzzz9", newer = "g2.taggedroot.0000001"
    fresh()
    applyLiveSnapshot(state(key, older, 1, [asking], [approval]))
    // SAFETY: the answer as the approval card sends it.
    const answering = answerLiveApproval(key, "approve", { outcome: "selected", optionId: "allow" } as never)
    await turn()
    assert.ok(unloadLive(key), "let go of while its receipt is read")
    applyLiveBatch({ id: key, revision: 2, epoch: older, updates: [], permissions: [], nativeAgents: { agents: [asking], limited: false } })
    applyLiveSnapshot(state(key, newer, 1, [fin]))
    assert.equal(acpStore.get().conversations[key]?.epoch, newer, "a newer start is taken at once, whatever its clock says")
    bridgeReads.shift()!(state(key, older, 2, [asking]))
    await answering
    assert.equal(acpStore.get().conversations[key]?.epoch, newer, "a reply of the older start doesn't replace it")
    assert.equal(unseen(), 0, "and its answered question isn't asked again")
    assert.equal(bridgeReads.length, 0, "with nothing more to read")
  }

  // Starts with no generation, one this window never saw before it held the other: a late reply of either can't be
  // placed, so it's refused and the current host read afresh, once, whose answer is taken.
  {
    const key = "restarted-unseen", newer = "LegacyNewer1", older = "LegacyOlder2"
    fresh()
    const reading = readBackLive(key)
    await turn()
    applyLiveSnapshot(state(key, newer, 1, [fin]))
    bridgeReads.shift()!(state(key, older, 2, [asking]))
    await reading
    await turn()
    assert.equal(acpStore.get().conversations[key]?.epoch, newer, "a reply it can't place doesn't replace what it holds")
    assert.equal(bridgeReads.length, 1, "the current host is read afresh")
    bridgeReads.shift()!(state(key, newer, 1, [fin]))
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().conversations[key]?.epoch, newer)
    assert.equal(unseen(), 0, "no answered question asked again")
    assert.equal(bridgeReads.length, 0, "once")
  }

  // A snapshot no read brought (an action's answer) of a start the window can't place isn't taken either: the current
  // host is read afresh, and its answer is.
  {
    const key = "restarted-unasked", held = "LegacyHeld01", other = "LegacyOther2"
    fresh()
    applyLiveSnapshot(state(key, held, 3, [fin]))
    applyLiveSnapshot(state(key, other, 9, [asking]))
    assert.equal(acpStore.get().conversations[key]?.epoch, held, "a snapshot of a start it can't place doesn't replace what it holds")
    assert.equal(unseen(), 0, "nor asks what it says")
    assert.equal(bridgeReads.length, 1, "the current host is read afresh")
    bridgeReads.shift()!(state(key, held, 4, [fin]))
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().conversations[key]?.revision, 4, "and its answer is taken")
  }

  // While a fresh read is out (one asked for a reply it couldn't place), a batch of a newer start says the Session asks:
  // the read no longer speaks alone, so its answer of the start it was asked at isn't taken, and the batch's start is
  // read. (#524's ninth review: the answer was taken, the batch waiting on it dropped, and the approval never shown.)
  {
    const key = "fresh-crossed", held = "g1.rootAAAA.a", asked = "g1.rootBBBB.b", newer = "g2.rootBBBB.c"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, held, 1, [fin]))
    applyLiveSnapshot(state(key, asked, 1, [fin]))
    assert.equal(bridgeReads.length, 1, "a start it can't place is read afresh")
    applyLiveBatch({ id: key, revision: 1, epoch: newer, updates: [], permissions: [approval] })
    bridgeReads.shift()!(state(key, asked, 1, [fin]))
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.notEqual(acpStore.get().conversations[key]?.epoch, asked, "the read's answer isn't taken once a batch came")
    assert.equal(bridgeReads.length, 1, "the newer start is read")
    bridgeReads.shift()!(state(key, newer, 1, [fin], [approval]))
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().conversations[key]?.epoch, newer)
    assert.equal(approvalShown(key), "approve", "and its approval is shown")
    acpStore.set({ activeKey: null })
  }

  // Approvals a harness asks together are answered in turn: the card shows the first and counts the rest, so the person
  // knows more follow (before, only the first was ever visible).
  {
    const key = "asked-together", epoch = "g1.togetherroot.a"
    fresh()
    // SAFETY: approvals as the window reads them.
    const asking = (id: string) => ({ id, observationId: "o", sessionId: "s", title: "Run", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] }) as never
    const second = asking("approve-2"), third = asking("approve-3")
    applyLiveSnapshot(state(key, epoch, 1, [fin], [approval, second]))
    const behind = () => { const conversation = acpStore.get().conversations[key]; return conversation?.kind === "live" ? conversation.approvalsBehind : -1 }
    assert.equal(approvalShown(key), "approve")
    assert.equal(behind(), 1, "a snapshot counts the approvals behind the card")
    applyLiveBatch({ id: key, revision: 2, epoch, updates: [], permissions: [approval, second, third] })
    assert.equal(behind(), 2, "a batch recounts them")
    applyLiveBatch({ id: key, revision: 3, epoch, updates: [] })
    assert.equal(behind(), 2, "a batch that doesn't list approvals keeps the count")
    applyLiveBatch({ id: key, revision: 4, epoch, updates: [], permissions: [third] })
    assert.equal(approvalShown(key), "approve-3")
    assert.equal(behind(), undefined, "the last one waits alone")
  }

  // A reply of a start between the one held and a newer one whose batch waits on it is taken, and the newer start's
  // batch still goes on after it, never dropped.
  {
    const key = "between-starts", held = "g1.betweenroot.a", between = "g2.betweenroot.b", newer = "g3.betweenroot.c"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, held, 5, [fin]))
    applyLiveBatch({ id: key, revision: 1, epoch: newer, updates: [], permissions: [approval] })
    assert.equal(bridgeReads.length, 1, "a batch of a start it holds none of reads the Session")
    bridgeReads.shift()!(state(key, between, 1, [fin]))
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(bridgeReads.length, 1, "the newer start's batch, waiting, goes on and reads again")
    bridgeReads.shift()!(state(key, newer, 1, [fin], [approval]))
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().conversations[key]?.epoch, newer)
    assert.equal(approvalShown(key), "approve", "and its approval is shown")
    acpStore.set({ activeKey: null })
  }

  // While a read for a newer start is out, the stream goes on in a start it can't order against that one (a build's
  // from before generations): the read's answer is taken, newer than what's held, and the stream's batches go on after
  // it. Neither start is known current then, so the stream's is read afresh, and taken with its approval.
  {
    const key = "stream-start-kept", held = "g1.keptroot.a", newer = "g2.keptroot.b", legacy = "LegacyKept01"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, held, 9, [fin]))
    applyLiveBatch({ id: key, revision: 2, epoch: newer, updates: [] })
    assert.equal(bridgeReads.length, 1, "a batch of a start it holds none of reads the Session")
    applyLiveBatch({ id: key, revision: 2, epoch: legacy, updates: [] })
    applyLiveBatch({ id: key, revision: 3, epoch: legacy, updates: [], permissions: [approval] })
    bridgeReads.shift()!(state(key, newer, 2, [fin]))
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(bridgeReads.length, 1, "the stream's start, waiting, goes on and reads again")
    // Each read answered as it goes out, a read asked again after a while (`hydrateLive`'s backoff) too.
    let reads = 0
    for (let quiet = 0; quiet < 2;) {
      const read = bridgeReads.shift()
      if (!read) {
        quiet += 1
        await clock.advance(600)
        continue
      }
      reads += 1
      read(state(key, legacy, 3, [fin], [approval]))
      for (let wait = 0; wait < 6; wait += 1) await turn()
    }
    assert.ok(reads <= 2, `read again, then afresh at most once: ${reads}`)
    assert.equal(acpStore.get().conversations[key]?.epoch, legacy, "the stream's start is taken")
    assert.equal(approvalShown(key), "approve", "and its approval is shown")
    acpStore.set({ activeKey: null })
  }

  // The person closes a Session while reads of it are out (the window's own, and one of the person's): their late
  // answers, newer than what the window held and asking the person, speak for a Session the window no longer holds.
  // Closing tells the host nothing it says back to this window's reads, so they never bring the Session back with its
  // ask, nor read it again.
  for (const via of ["hydrate", "read back"] as const) {
    const key = `closed-while-read-${via.replace(" ", "-")}`, epoch = "g1.closedroot.a"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    const reading = via === "hydrate" ? hydrateLive(key) : readBackLive(key)
    await turn()
    assert.ok(acp.close(personNow()), "the person closes the Session")
    assert.equal(acpStore.get().conversations[key], undefined)
    bridgeReads.shift()!(state(key, epoch, 4, [fin], [approval]))
    await reading
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().conversations[key], undefined, `${via}: the late answer doesn't bring the closed Session back`)
    assert.equal(unseen(), 0, `${via}: nor ask what it says`)
    assert.equal(bridgeReads.length, 0, `${via}: nor read it again`)
    acpStore.set({ activeKey: null })
  }

  // Several reads out when the person closes a Session, another Session's read beside them; then the Session listed
  // and opened again, which reads it itself, and closed once more during the read that follows, with reads of the
  // first close still out: each read of the Session out at a close is closed, however many, moved since or not, and
  // only those; the other Session's answer is taken with its ask; and a closed read's end leaves the reopened Session's
  // reads alone (a read asked again during the open's read still goes out).
  {
    const key = "closed-with-reads", other = "open-beside-closed", epoch = "g1.severalroot.a"
    const answered = async () => {
      for (let wait = 0; wait < 6; wait += 1) await turn()
    }
    fresh()
    applyLiveSnapshot(state(other, epoch, 3, [fin]))
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    const hydrating = hydrateLive(key)
    const reads = [readBackLive(key), readBackLive(key), readBackLive(other)]
    await turn()
    assert.ok(acp.close(personNow()), "the person closes the Session")
    const [hydration, readBack, lingering, beside] = bridgeReads.splice(0, 4)
    readBack!(state(key, epoch, 4, [fin], [approval]))
    beside!(state(other, epoch, 4, [fin], [approval]))
    await answered()
    assert.equal(acpStore.get().conversations[key], undefined, "a read back doesn't bring the closed Session back")
    assert.equal(acpStore.get().conversations[other]?.revision, 4, "the other Session's answer is taken")
    assert.equal(approvalShown(other), "approve", "with its ask")
    // Listed and opened again: it's read, and asked again meanwhile (a reply of a start it can't place).
    listLive([{ session: state(key, epoch, 6, [fin]).session, epoch, revision: 6, createdAt: 1 }])
    assert.ok(acp.open(personNow(), key), "opened again")
    await turn()
    assert.equal(bridgeReads.length, 1, "the open reads it itself")
    applyLiveSnapshot(state(key, "LegacyClosed1", 9, [fin]))
    hydration!(state(key, epoch, 5, [fin], [approval]))
    assert.equal(await hydrating, false, "the first close's hydration isn't taken")
    bridgeReads.shift()!(state(key, epoch, 6, [fin]))
    await answered()
    assert.equal(acpStore.get().conversations[key]?.revision, 6, "the open's read is taken")
    assert.equal(bridgeReads.length, 1, "and the read asked again meanwhile goes out")
    assert.ok(acp.close(personNow()), "the person closes it again")
    bridgeReads.shift()!(state(key, epoch, 7, [fin], [approval]))
    lingering!(state(key, epoch, 7, [fin], [approval]))
    await Promise.all(reads)
    await answered()
    assert.equal(acpStore.get().conversations[key], undefined, "neither the read again nor one moved by the listing brings it back")
    assert.equal(unseen(), 1, "the only ask said is the other Session's")
    assert.equal(bridgeReads.length, 0, "and nothing is read again")
    acpStore.set({ activeKey: null })
  }

  // The person opens a Session again (a link to it, `openRelated`) while the read they closed it during is still out:
  // that read speaks for nothing now, so the open reads the Session itself rather than share it, and the Session opens.
  {
    const key = "reopened-while-closed-read", epoch = "g1.reopenroot.a"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    const closedRead = hydrateLive(key)
    await turn()
    assert.ok(acp.close(personNow()), "the person closes the Session")
    const opening = acp.openRelated(key)
    await turn()
    assert.equal(bridgeReads.length, 2, "the open reads the Session itself")
    bridgeReads.shift()!(state(key, epoch, 4, [fin]))
    assert.equal(await closedRead, false, "the closed read's answer isn't taken")
    bridgeReads.shift()!(state(key, epoch, 4, [fin], [approval]))
    await opening
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().activeKey, key, "the Session opens")
    assert.equal(acpStore.get().conversations[key]?.revision, 4)
    assert.equal(approvalShown(key), "approve", "with its ask")
    assert.equal(bridgeReads.length, 0, "and nothing more is read")
    acpStore.set({ activeKey: null })
  }

  /** Lets what answered settle, and what waits on a backoff go out. */
  const settled = async () => {
    for (let wait = 0; wait < 6; wait += 1) await turn()
    await clock.advance(8_000)
    for (let wait = 0; wait < 6; wait += 1) await turn()
  }

  // The same open, the closed read answering first: its end leaves the open's read the one in flight, so a later
  // caller (another open, a return to the Thread) shares it rather than read the Session again.
  {
    const key = "reopened-read-shared", epoch = "g1.sharedopen.a"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    const closedRead = hydrateLive(key)
    await turn()
    assert.ok(acp.close(personNow()), "the person closes the Session")
    const opening = acp.openRelated(key)
    await turn()
    assert.equal(bridgeReads.length, 2, "the open reads the Session itself")
    bridgeReads.shift()!(state(key, epoch, 4, [fin], [approval]))
    assert.equal(await closedRead, false, "the closed read's answer isn't taken")
    await turn()
    const again = hydrateLive(key)
    refreshOnOpen(key)
    await turn()
    assert.equal(bridgeReads.length, 1, "a later caller shares the open's read")
    bridgeReads.shift()!(state(key, epoch, 5, [fin], [approval]))
    await opening
    await again
    await settled()
    assert.equal(acpStore.get().conversations[key]?.revision, 5, "the open's read is taken")
    assert.equal(approvalShown(key), "approve", "with its ask")
    assert.equal(bridgeReads.length, 0, "and nothing more is read")
    acpStore.set({ activeKey: null })
  }

  // A read asked again while the window's own is out (a reply of a start it can't place), then the person closes the
  // Session and opens it again: what was asked of the closed read went with it, so the open's read, the host's word
  // now, is the only one, and nothing reads the Session again after it.
  {
    const key = "reopened-after-reread", epoch = "g1.rereadopen.a"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    const closedRead = hydrateLive(key)
    await turn()
    applyLiveSnapshot(state(key, "LegacyReread1", 9, [fin]))
    assert.equal(bridgeReads.length, 1, "asked again, it waits on the read out")
    assert.ok(acp.close(personNow()), "the person closes the Session")
    const opening = acp.openRelated(key)
    await turn()
    assert.equal(bridgeReads.length, 2, "the open reads the Session itself")
    bridgeReads.shift()!(state(key, epoch, 4, [fin]))
    assert.equal(await closedRead, false, "the closed read's answer isn't taken")
    bridgeReads.shift()!(state(key, epoch, 5, [fin], [approval]))
    await opening
    await settled()
    assert.equal(acpStore.get().conversations[key]?.revision, 5, "the open's read is taken")
    assert.equal(approvalShown(key), "approve", "with its ask")
    assert.equal(bridgeReads.length, 0, "and nothing reads the Session again")
    acpStore.set({ activeKey: null })
  }

  // The same open, a batch with an ask arriving while both reads are out, so it waits on the open's read; then the
  // closed read answers first, with nothing or with less than the window held. That answer speaks for nothing, so the
  // batch still waits, goes on after the open's answer, and the Session opens with its ask.
  for (const late of ["nothing", "older"] as const) {
    const key = `reopened-batch-waits-${late}`, epoch = "g1.waitopen.a"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    const closedRead = hydrateLive(key)
    await turn()
    assert.ok(acp.close(personNow()), "the person closes the Session")
    const opening = acp.openRelated(key)
    await turn()
    assert.equal(bridgeReads.length, 2, "the open reads the Session itself")
    applyLiveBatch({ id: key, revision: 5, epoch, updates: [], permissions: [approval] })
    await turn()
    bridgeReads.shift()!(late === "nothing" ? null : state(key, epoch, 2, [fin]))
    assert.equal(await closedRead, false, `${late}: the closed read's answer isn't taken`)
    await turn()
    bridgeReads.shift()!(state(key, epoch, 4, [fin]))
    await opening
    await settled()
    await answerEach(() => state(key, epoch, 5, [fin], [approval]))
    assert.equal(acpStore.get().activeKey, key, `${late}: the Session opens`)
    assert.equal(acpStore.get().conversations[key]?.revision, 5, `${late}: at the batch that waited on the open's read`)
    assert.equal(approvalShown(key), "approve", `${late}: with its ask`)
    acpStore.set({ activeKey: null })
  }

  // The person closes a Session during a read and its host lists it again: the closed read is no read of the listed
  // Session in flight. A batch for it merges on the listed row, as one does when no read was out at the close, rather
  // than read it whole and hold it off screen.
  {
    const key = "closed-read-listed-batch", epoch = "g1.listedbatch.a"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    const closedRead = hydrateLive(key)
    await turn()
    assert.ok(acp.close(personNow()), "the person closes the Session")
    listLive([{ session: state(key, epoch, 6, [fin]).session, epoch, revision: 6, createdAt: 1 }])
    applyLiveBatch({ id: key, revision: 7, epoch, updates: [], permissions: [approval] })
    await turn()
    assert.equal(acpStore.get().conversations[key]?.revision, 7, "the batch merges on the listed row")
    assert.equal(bridgeReads.length, 1, "and reads nothing more")
    bridgeReads.shift()!(state(key, epoch, 4, [fin]))
    assert.equal(await closedRead, false, "the closed read's answer isn't taken")
    await settled()
    assert.equal(bridgeReads.length, 0, "nor does its end")
    const listed = acpStore.get().conversations[key]
    assert.equal(listed?.kind === "live" && listed.hydrated, false, "the listed Session stays listed")
  }

  // The person closes a Session during a read and its host lists it again; a read back then answers a start the window
  // can't place, so the window asks the host afresh. The closed read is no read in flight to wait for, so that read
  // goes out, and once.
  {
    const key = "closed-read-reads-afresh", epoch = "g1.afreshroot.a"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    const closedRead = hydrateLive(key)
    await turn()
    assert.ok(acp.close(personNow()), "the person closes the Session")
    listLive([{ session: state(key, epoch, 6, [fin]).session, epoch, revision: 6, createdAt: 1 }])
    const back = readBackLive(key)
    await turn()
    assert.equal(bridgeReads.length, 2, "the read back goes out beside the closed read")
    bridgeReads.splice(1, 1)[0]!(state(key, "LegacyAfresh1", 9, [fin]))
    await back
    for (let wait = 0; wait < 6; wait += 1) await turn()
    bridgeReads.shift()!(state(key, epoch, 4, [fin]))
    assert.equal(await closedRead, false, "the closed read's answer isn't taken")
    await settled()
    assert.equal(bridgeReads.length, 1, "the window reads the host afresh")
    bridgeReads.shift()!(state(key, epoch, 6, [fin]))
    await settled()
    assert.equal(bridgeReads.length, 0, "once")
  }

  // A Session another device runs, opened, the page this device kept of it drawn while the read that opens it is out.
  // The person closes it during that read, opens it again by a link (`openRelated`), whose read is taken at the
  // revision the closed read was asked at, so nothing moves the closed read on, and moves on, so it's let go of to its
  // listed row. That read's kept page, answering last, is no picture of the Session now, so it isn't drawn on the row,
  // nor marked as a preview that nothing would clear.
  {
    const key = "closed-read-preview", epoch = "g1.previewroot.a"
    const listed: LiveSummary = { session: state(key, epoch, 3, [fin]).session, threadId: thread, sessionId: session, epoch, revision: 3, createdAt: 1, elsewhere: "another Mac" }
    const pages: ((page: LiveSnapshot) => void)[] = []
    bridge.liveRead = () => new Promise((answer) => pages.push((page) => {
      const data = JSON.stringify(page)
      answer({ record: randomUUID(), offset: 0, data, next: null, total: data.length })
    }))
    const page = (revision: number, text: string): LiveSnapshot => ({ ...state(key, epoch, revision, [fin]), blocks: [{ type: "user", text }] })
    fresh()
    listLive([listed])
    acpStore.set({ activeKey: key })
    const closedRead = hydrateLive(key, false, false, true, "open")
    await turn()
    assert.equal(pages.length, 1, "the open reads the Session")
    assert.ok(acp.close(personNow()), "the person closes the Session")
    const opening = acp.openRelated(key)
    await turn()
    assert.equal(pages.length, 2, "the open by a link reads it itself")
    pages.splice(1, 1)[0]!(page(3, "Read once open again"))
    await opening
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().conversations[key]?.revision, 3, "its read is taken")
    acpStore.set({ activeKey: null })
    assert.ok(unloadLive(key), "and the Session is let go of to its listed row")
    pages.shift()!({ ...page(3, "Kept before the close"), copy: { at: 1, preview: true, recovering: true } })
    for (let wait = 0; wait < 6; wait += 1) await turn()
    for (let next = pages.shift(); next; next = pages.shift()) {
      next(page(3, "Read once open again"))
      for (let wait = 0; wait < 6; wait += 1) await turn()
    }
    assert.equal(await closedRead, false, "the closed read's answer isn't taken")
    await settled()
    const row = acpStore.get().conversations[key]
    assert.deepEqual(row?.kind === "live" && row.blocks, [], "the closed read's kept page isn't drawn on the row")
    assert.equal(row?.kind === "live" && row.copy, undefined, "nor marked as a preview")
    assert.equal(pages.length, 0, "and nothing more is read")
    delete bridge.liveRead
  }

  // A read of a Session superseded by its owner coming back (`refreshReconnectedOwner`), which waits on that read to
  // read again after it, then the person closes the Session and opens it again by a link, whose read is taken. The
  // superseded read answers last: the Session was closed during it, so what it would read again is the open's to
  // have read, and nothing reads the Session after it.
  {
    const key = "closed-read-superseded", epoch = "g1.supersededroot.a"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    const closedRead = hydrateLive(key)
    await turn()
    const reconnected = refreshReconnectedOwner(key)
    await turn()
    assert.equal(bridgeReads.length, 1, "the reconnect waits on the read out")
    assert.ok(acp.close(personNow()), "the person closes the Session")
    const opening = acp.openRelated(key)
    await turn()
    assert.equal(bridgeReads.length, 2, "the open reads the Session itself")
    bridgeReads.splice(1, 1)[0]!(state(key, epoch, 4, [fin], [approval]))
    await opening
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().conversations[key]?.revision, 4, "the open's read is taken")
    bridgeReads.shift()!(state(key, epoch, 4, [fin]))
    await settled()
    const after = bridgeReads.length
    for (let read = bridgeReads.shift(); read; read = bridgeReads.shift()) read(state(key, epoch, 4, [fin], [approval]))
    assert.equal(after, 0, "nothing reads the Session after the superseded read")
    assert.equal(await closedRead, false, "whose answer isn't taken")
    assert.equal(await reconnected, false)
    assert.equal(approvalShown(key), "approve", "the open's ask still shown")
    acpStore.set({ activeKey: null })
  }

  // The read the person closed a Session during fails late: there's nothing to refresh, so nothing says it couldn't be.
  {
    const key = "closed-read-fails", epoch = "g1.failclosed.a"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    let fail: (error: Error) => void = () => {}
    readSnapshot = () => new Promise((_answer, failed) => { fail = failed })
    const errors: string[] = []
    const shown = toast.error
    // SAFETY: the toast the window would show, counted rather than drawn.
    toast.error = ((title: string) => { errors.push(title); return "" }) as typeof toast.error
    const reading = hydrateLive(key)
    await turn()
    assert.ok(acp.close(personNow()), "the person closes the Session")
    fail(new Error("The journal can't be read"))
    assert.equal(await reading, false)
    for (let wait = 0; wait < 6; wait += 1) await turn()
    toast.error = shown
    readSnapshot = () => new Promise((answer) => bridgeReads.push(answer))
    assert.deepEqual(errors, [], "no error for a Session the person closed")
    assert.equal(acpStore.get().conversations[key], undefined)
    acpStore.set({ activeKey: null })
  }

  // The read the person closed a Session during is refused late because this computer is reading the account's list
  // again (`UNREPAIRED_READ`): the Session is gone, so nothing waits for its naming, and nothing says it's catching up,
  // as the close cleared (`forgetLive`).
  {
    const key = "closed-read-unrepaired", epoch = "g1.unrepairedclosed.a"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    let refuse: (error: Error) => void = () => {}
    readSnapshot = () => new Promise((_answer, refused) => { refuse = refused })
    const reading = hydrateLive(key)
    await turn()
    assert.ok(acp.close(personNow()), "the person closes the Session")
    refuse(new Error(UNREPAIRED_READ))
    assert.equal(await reading, false)
    for (let wait = 0; wait < 6; wait += 1) await turn()
    readSnapshot = () => new Promise((answer) => bridgeReads.push(answer))
    assert.equal(liveFailure(key), undefined, "the closed Session isn't marked as catching up")
    assert.equal(acpStore.get().conversations[key], undefined)
    acpStore.set({ activeKey: null })
  }

  // Reads that name no conversation (a Thread opened by its path, `readContinuation`; the rewinds a host recovers,
  // `readLives`) out when the person closes a Session their answers turn out to name: the close goes on their record
  // too, so neither brings the Session back with its ask. One asked once it's open again is taken.
  {
    const key = "closed-while-unkeyed-read", epoch = "g1.unkeyedroot.a", path = "/fixture/closed-while-unkeyed.jsonl"
    let continued: (resolved: ContinuationResolution) => void = () => {}
    resolveContinuation = () => new Promise((done) => { continued = done })
    const attached = (snapshot: LiveSnapshot): ContinuationResolution => ({ transport: "attached", provider: "codex", conversationId: key, snapshot })
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, epoch, 3, [fin]))
    const continuing = readContinuation(path)
    let rewound: (snapshots: LiveSnapshot[]) => void = () => {}
    const rewinding = readLives(() => new Promise((done) => { rewound = done }))
    await turn()
    assert.ok(acp.close(personNow()), "the person closes the Session")
    continued(attached(state(key, epoch, 4, [fin], [approval])))
    await continuing
    rewound([state(key, epoch, 5, [fin], [approval])])
    await rewinding
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().conversations[key], undefined, "neither answer brings the closed Session back")
    assert.equal(unseen(), 0, "nor asks what it says")
    const again = readContinuation(path)
    await turn()
    continued(attached(state(key, epoch, 6, [fin])))
    await again
    assert.equal(acpStore.get().conversations[key]?.revision, 6, "a Thread opened by its path once more is taken")
    resolveContinuation = async () => { throw new Error("no run") }
    acpStore.set({ activeKey: null })
  }

  // Two reads out when the stream moves on in another start and the window loses the Session: the first's answer is
  // past, and what waited on it goes with the Session; the second's, of the stream's start but behind a batch the stream
  // sent while it was out, is past too, though the window holds nothing to set it against.
  {
    const key = "heard-behind", held = "g1.behindroot.a", other = "LegacyOther9", legacy = "LegacyAhead1"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, held, 3, [fin]))
    const first = hydrateLive(key)
    const second = readBackLive(key)
    await turn()
    for (const revision of [2, 3, 4, 5]) applyLiveBatch({ id: key, revision, epoch: legacy, updates: [] })
    acpStore.set({ activeKey: null })
    unlistLive([key])
    bridgeReads.shift()!(state(key, other, 7, [fin]))
    await first
    bridgeReads.shift()!(state(key, legacy, 2, [fin]))
    await second
    for (let wait = 0; wait < 6; wait += 1) await turn()
    for (let read = bridgeReads.shift(); read; read = bridgeReads.shift()) {
      read(state(key, legacy, 5, [fin]))
      for (let wait = 0; wait < 6; wait += 1) await turn()
    }
    const now = acpStore.get().conversations[key]
    assert.ok(now === undefined || now.revision === 5, `the window holds nothing, or the stream's newest; it holds ${now?.revision} of ${now?.epoch}`)
  }

  // Two reads out of a Session when its host restarts on a data root whose record was lost, its generation begun again,
  // and asks the person: answered late, both of the start before, each is taken, but neither says its start is current
  // again. The first's take once did, and the second's then dropped every batch of the stream's start as past, its
  // approval never shown and nothing read again. (Seed 237 of the generated runs.)
  {
    const key = "restarted-lost-root", held = "g3.heldroot.a", lost = "g1.lostroot.b"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, held, 3, [fin]))
    const first = readBackLive(key)
    const second = hydrateLive(key)
    await turn()
    applyLiveBatch({ id: key, revision: 2, epoch: lost, updates: [] })
    applyLiveBatch({ id: key, revision: 3, epoch: lost, updates: [], permissions: [approval] })
    bridgeReads.shift()!(state(key, held, 3, [fin]))
    await first
    bridgeReads.shift()!(state(key, held, 3, [fin]))
    await second
    assert.equal(currentStarts.get(key), lost, "the hydrate's take of the start before doesn't say it's current")
    for (let wait = 0; wait < 6; wait += 1) await turn()
    const reads = await answerEach(() => state(key, lost, 3, [fin], [approval]))
    assert.equal(acpStore.get().conversations[key]?.epoch, lost, `the stream's start is taken, read ${reads} times`)
    assert.equal(reads, 1, "read once")
    assert.equal(approvalShown(key), "approve", "and its approval is shown")
    acpStore.set({ activeKey: null })
  }

  // The same restart, the old host's late answers one past the reads' record (its last revision, whose batch the
  // window never heard). The first is past what the window holds and is taken, but the stream has left its start: the
  // take doesn't say that start is current, so the second answer doesn't drop the stream's waiting batches as past,
  // and they read the restarted host, whose approval shows.
  {
    const key = "restarted-past-record", held = "g3.pastroot.a", lost = "g1.lostroot.g"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, held, 3, [fin]))
    const first = readBackLive(key)
    const second = hydrateLive(key)
    await turn()
    applyLiveBatch({ id: key, revision: 2, epoch: lost, updates: [] })
    applyLiveBatch({ id: key, revision: 3, epoch: lost, updates: [], permissions: [approval] })
    bridgeReads.shift()!(state(key, held, 4, [fin]))
    await first
    bridgeReads.shift()!(state(key, held, 4, [fin]))
    await second
    assert.equal(currentStarts.get(key), lost, "the hydrate's take past the record doesn't say its start is current")
    for (let wait = 0; wait < 6; wait += 1) await turn()
    const reads = await answerEach(() => state(key, lost, 3, [fin], [approval]))
    assert.equal(acpStore.get().conversations[key]?.epoch, lost, `the stream's start is taken, read ${reads} times`)
    assert.equal(reads, 1, "read once")
    assert.equal(approvalShown(key), "approve", "and its approval is shown")
    acpStore.set({ activeKey: null })
  }

  // After the same restart's late answers are taken and the stream's start read: the answers of the start left are
  // each taken without saying it's current, and only while they're taken. A stray batch of a start the window can't
  // order then reads twice, as any does: its first answer goes on with it, as the stray start was the last said when
  // the take began, but says the stream's start is current, so the second answer leaves the stray batch past. Were
  // the takes after a left one still kept from saying their start, the stray start would stay the last said, and the
  // stray batch would read a third time.
  {
    const key = "stray-after-left", held = "g3.strayleft.a", lost = "g1.lostroot.q", stray = "LegacyQseven"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, held, 3, [fin]))
    const first = readBackLive(key)
    const second = hydrateLive(key)
    await turn()
    applyLiveBatch({ id: key, revision: 2, epoch: lost, updates: [] })
    bridgeReads.shift()!(state(key, held, 4, [fin]))
    await first
    bridgeReads.shift()!(state(key, held, 4, [fin]))
    await second
    for (let wait = 0; wait < 6; wait += 1) await turn()
    const caughtUp = await answerEach(() => state(key, lost, 2, [fin]))
    assert.equal(acpStore.get().conversations[key]?.epoch, lost, `the stream's start is taken, read ${caughtUp} times`)
    assert.equal(currentStarts.get(key), lost, "and said current")
    applyLiveBatch({ id: key, revision: 1, epoch: stray, updates: [] })
    const reads = await answerEach(() => state(key, lost, 2, [fin], [approval]))
    assert.equal(reads, 2, "the stray batch's own read, then one after it")
    assert.equal(currentStarts.get(key), lost, "whose answers say the stream's start is current")
    assert.equal(approvalShown(key), "approve", "and its ask is shown")
    acpStore.set({ activeKey: null })
  }

  // The same restart while a failed read of the Session is on record (not a timeout): its batches start no read of
  // their own then. The answer of the start before is taken, which clears the failure, and the batches still waiting
  // go on after it and read the restarted host, once.
  {
    const key = "failed-across-lost-root", held = "g2.failroot.a", lost = "g1.lostroot.e"
    fresh()
    applyLiveSnapshot(state(key, held, 3, [fin]))
    readSnapshot = () => Promise.reject(new Error("The snapshot is too large"))
    await hydrateLive(key)
    readSnapshot = () => new Promise((answer) => bridgeReads.push(answer))
    const reading = readBackLive(key)
    await turn()
    applyLiveBatch({ id: key, revision: 2, epoch: lost, updates: [], permissions: [approval] })
    assert.equal(bridgeReads.length, 1, "the batch starts no read while the failure is on record")
    bridgeReads.shift()!(state(key, held, 3, [fin]))
    await reading
    const reads = await answerEach(() => state(key, lost, 2, [fin], [approval]))
    assert.equal(acpStore.get().conversations[key]?.epoch, lost, `the stream's start is taken, read ${reads} times`)
    assert.equal(reads, 1, "read once")
    assert.equal(approvalShown(key), "approve", "and its approval is shown")
  }

  // A read sent while the window holds no revision of the Session (a start's, as `liveStart` is read) across the same
  // restart: it has no record to stand at, so its answer goes to its caller's take, as one did before (the start is
  // adopted: its binding, the follow-ups typed while it started), and the stream's start is read after it.
  {
    const key = "start-across-lost-root", asked = "g1.startroot.a", lost = "g1.lostroot.c"
    fresh()
    let answer: (snapshot: LiveSnapshot) => void = () => {}
    const taken: string[] = []
    const reading = readLive(key, () => new Promise<LiveSnapshot>((done) => { answer = done }), (snapshot) => {
      taken.push(`${snapshot.epoch}:${snapshot.revision}`)
      applyLiveSnapshot(snapshot)
    })
    await turn()
    applyLiveBatch({ id: key, revision: 1, epoch: lost, updates: [], permissions: [approval] })
    answer(state(key, asked, 1, [fin]))
    await reading
    assert.deepEqual(taken, [`${asked}:1`], "the start's answer goes to its caller's take")
    await answerEach(() => state(key, lost, 1, [fin], [approval]))
    assert.equal(acpStore.get().conversations[key]?.epoch, lost, "and the stream's start is taken after it")
    assert.equal(approvalShown(key), "approve", "with its approval")
  }

  // A read with a record and a caller's own take (a start's restore, `restorePendingStart`, reads the Session it
  // holds) across the same restart, answered at the record: the answer still goes to that take, which adopts the start
  // (its draft key, the follow-ups typed while it started), and the stream's start is read after it.
  {
    const key = "held-take-across-lost-root", held = "g3.takeroot.a", lost = "g1.lostroot.h"
    fresh()
    applyLiveSnapshot(state(key, held, 3, [fin]))
    let answer: (snapshot: LiveSnapshot) => void = () => {}
    const taken: string[] = []
    const reading = readLive(key, () => new Promise<LiveSnapshot>((done) => { answer = done }), (snapshot) => {
      taken.push(`${snapshot.epoch}:${snapshot.revision}`)
      applyLiveSnapshot(snapshot)
    })
    await turn()
    applyLiveBatch({ id: key, revision: 1, epoch: lost, updates: [], permissions: [approval] })
    answer(state(key, held, 3, [fin]))
    await reading
    assert.deepEqual(taken, [`${held}:3`], "the answer goes to its caller's take")
    const reads = await answerEach(() => state(key, lost, 1, [fin], [approval]))
    assert.equal(acpStore.get().conversations[key]?.epoch, lost, `and the stream's start is taken after it, read ${reads} times`)
    assert.equal(reads, 1, "by the batch's own read")
    assert.equal(approvalShown(key), "approve", "with its approval")
  }

  // One batch of a start the window can't order, never said again, while a read is out of the Session it holds: the
  // host is still the one it holds, and answers newer than the read's record, with an ask. That answer is the host's
  // word, past anything the window holds, and is taken at once, its ask shown without another read.
  {
    const key = "stray-start-newer", held = "g2.strayroot.a", stray = "LegacyStray1"
    fresh()
    applyLiveSnapshot(state(key, held, 3, [fin]))
    const reading = readBackLive(key)
    await turn()
    applyLiveBatch({ id: key, revision: 1, epoch: stray, updates: [] })
    bridgeReads.shift()!(state(key, held, 4, [fin], [approval]))
    await reading
    assert.equal(acpStore.get().conversations[key]?.revision, 4, "the newer answer is taken")
    assert.equal(approvalShown(key), "approve", "its ask shown at once")
    await answerEach(() => state(key, held, 4, [fin], [approval]))
    assert.equal(acpStore.get().conversations[key]?.epoch, held)
  }

  // A restart on the same data root, its batch first: the answer of the start held can be placed before the stream's,
  // so it's taken as it always was, and the newer start's batch goes on after it and reads that start, once.
  {
    const key = "restart-same-root", held = "g1.sameroot.a", newer = "g2.sameroot.b"
    fresh()
    acpStore.set({ activeKey: key })
    applyLiveSnapshot(state(key, held, 3, [fin]))
    const reading = readBackLive(key)
    await turn()
    applyLiveBatch({ id: key, revision: 1, epoch: newer, updates: [], permissions: [approval] })
    bridgeReads.shift()!(state(key, held, 3, [fin]))
    await reading
    for (let wait = 0; wait < 6; wait += 1) await turn()
    const reads = await answerEach(() => state(key, newer, 1, [fin], [approval]))
    assert.equal(acpStore.get().conversations[key]?.epoch, newer)
    assert.equal(reads, 1, "the batch's own read, and no other")
    assert.equal(approvalShown(key), "approve", "and its approval is shown")
    acpStore.set({ activeKey: null })
  }

  // A stray batch of a start the window can't order while two reads of the Session are out, the host still the one it
  // holds. The batch's own read answers the start held, and its take says that start is current, but the stray batch
  // goes on after it and reads once more: the take checks the batch against the start last said before it says its
  // own (`takeSnapshot`), and that was the stray start. The second answer then leaves the stray batch past. Neither
  // is a left take; only the older read's answer, given last, is one (the stream had left the start held when it
  // went out), and it is taken without another read.
  {
    const key = "stray-start-said", held = "g1.saidroot.a", stray = "LegacySaid01"
    fresh()
    applyLiveSnapshot(state(key, held, 3, [fin]))
    const first = readBackLive(key)
    await turn()
    applyLiveBatch({ id: key, revision: 1, epoch: stray, updates: [] })
    assert.equal(bridgeReads.length, 2, "the stray batch reads the Session")
    // Every read but the first answered as it goes out, then the first.
    let reads = 0
    for (let quiet = 0; quiet < 2;) {
      const read = bridgeReads.length > 1 ? bridgeReads.splice(1, 1)[0] : undefined
      if (!read) {
        quiet += 1
        await clock.advance(8_000)
        continue
      }
      reads += 1
      read(state(key, held, 3, [fin]))
      for (let wait = 0; wait < 6; wait += 1) await turn()
    }
    assert.equal(reads, 2, "the batch's read, then one after it")
    bridgeReads.shift()!(state(key, held, 3, [fin]))
    await first
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(await answerEach(() => state(key, held, 3, [fin])), 0, "the older read's answer reads nothing more")
    assert.equal(acpStore.get().conversations[key]?.epoch, held)
  }

  // A read out of a Session its host stops listing here: its answer, newer than anything the window took, speaks for a
  // Session no longer listed, and never brings it back with its ask.
  {
    const key = "unlisted-while-read", epoch = "g1.unlistroot.a"
    fresh()
    applyLiveSnapshot(state(key, epoch, 2, [fin]))
    const reading = readBackLive(key)
    await turn()
    unlistLive([key])
    bridgeReads.shift()!(state(key, epoch, 3, [fin], [approval]))
    await reading
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().conversations[key], undefined, "the unlisted Session stays gone")
    assert.equal(unseen(), 0, "and its ask isn't said")
  }

  // A listed Session asking the person when the window loses its host, answered while it's away: the reconnect's
  // summary carries no permission, so the window keeps the one it held and reads the Session again, whose answer says
  // it's answered, and its notice goes.
  {
    const key = "reconnect-answered-away", epoch = "g1.awayroot0.a"
    fresh()
    applyLiveSnapshot(state(key, epoch, 3, [fin], [approval]))
    unloadLive(key)
    assert.equal(unseen(), 1, "its approval is said")
    hydrateLiveSummaries([{ session: state(key, epoch, 5, [fin]).session, epoch, revision: 5, createdAt: 1 }], "reconnect")
    assert.equal(approvalShown(key), "approve", "the reconnect doesn't take it for answered")
    assert.equal(bridgeReads.length, 1, "it's read again")
    bridgeReads.shift()!(state(key, epoch, 5, [fin]))
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(approvalShown(key), undefined, "the read says it's answered")
    assert.equal(unseen(), 0, "and its notice goes")
  }

  // Starts with no generation, the newer said by this window's own stream: what it says of that start is taken, and a
  // late reply of the start before is refused and read afresh.
  {
    const key = "restarted-streamed", older = "LegacyFirst1", newer = "LegacyThen22"
    fresh()
    applyLiveSnapshot(state(key, older, 4, [asking]))
    unloadLive(key)
    const reading = readBackLive(key)
    await turn()
    applyLiveBatch({ id: key, revision: 1, epoch: newer, updates: [], nativeAgents: { agents: [fin], limited: false } })
    await turn()
    assert.equal(bridgeReads.length, 2, "a batch of a start it holds none of reads the Session again")
    bridgeReads.splice(1, 1)[0]!(state(key, newer, 1, [fin]))
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().conversations[key]?.epoch, newer, "the start its stream says is taken")
    bridgeReads.shift()!(state(key, older, 5, [asking]))
    await reading
    await turn()
    assert.equal(acpStore.get().conversations[key]?.epoch, newer, "a late reply of the start before isn't")
    bridgeReads.shift()?.(state(key, newer, 1, [fin]))
    for (let wait = 0; wait < 6; wait += 1) await turn()
    assert.equal(acpStore.get().conversations[key]?.epoch, newer)
    assert.equal(unseen(), 0, "and its answered question isn't asked again")
  }
}

// A listed Session that skips revisions is read again and let go once its last read settles, though a burst of 101
// skips came while the first was out; and each later skip reads once, never again by itself.
{
  const key = "skipped-revisions"
  let revision = 1, reads = 0
  const at = (now = revision): LiveSnapshot => ({ session: { id: key, harness: "codex", cwd: "/fixture", title: "Skipped", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] }, epoch: "000000001.skip", revision: now, createdAt: 1, blocks: [], requests: [], permissions: [], base: null, nativeAgents: { agents: [], limited: false } })
  let first = (_snapshot: LiveSnapshot) => {}
  readSnapshot = () => {
    reads += 1
    return reads === 1 ? new Promise((answer) => { first = answer }) : Promise.resolve(at())
  }
  applyLiveSnapshot(at())
  assert.ok(unloadLive(key))
  revision = 4
  applyLiveBatch({ id: key, revision, epoch: "000000001.skip", updates: [] })
  assert.equal(reads, 1, "a skip reads it again")
  for (let burst = 0; burst < 100; burst += 1) applyLiveBatch({ id: key, revision: (revision += 3), epoch: "000000001.skip", updates: [] })
  first(at(4))
  for (let wait = 0; wait < 20; wait += 1) await turn()
  assert.equal(acpStore.get().conversations[key]?.revision, revision, "caught up past the burst")
  assert.equal(acpStore.get().conversations[key]?.hydrated, false, "and let go once its last read settled")
  const settled = reads
  for (let wait = 0; wait < 20; wait += 1) await turn()
  assert.equal(reads, settled, "no read after the burst settles")
  for (let skip = 0; skip < 20; skip += 1) {
    applyLiveBatch({ id: key, revision: (revision += 3), epoch: "000000001.skip", updates: [] })
    for (let wait = 0; wait < 4; wait += 1) await turn()
  }
  assert.equal(reads, settled + 20, "one read for each later skip, never a loop")
  assert.equal(acpStore.get().conversations[key]?.hydrated, false, "each let go again")
}

// A listed Session let go of while a message waited behind its turn: the batches that run that message and end its
// turn say it finished. The listed path kept the queue it was let go with, so a turn's end never counted as the last.
{
  const key = "finished-after-queued", epoch = "000000001.fini"
  const session = (status: "running" | "ready") => ({ id: key, harness: "codex", cwd: "/fixture", title: "Queued then done", status, connection: "connected" as const, modes: [], currentMode: null, configOptions: [] })
  const first = { id: "first", text: "Do it", attachments: [], status: "dispatching" as const }
  const next = { id: "next", text: "Then this", attachments: [], status: "queued" as const }
  readSnapshot = async () => { throw new Error("no read expected") }
  applyLiveSnapshot({ session: session("running"), epoch, revision: 1, createdAt: 1, blocks: [], requests: [first, next], permissions: [], base: null, nativeAgents: { agents: [], limited: false } })
  assert.ok(unloadLive(key), "let go of while its next message waits")
  applyLiveBatch({ id: key, revision: 2, epoch, updates: [], requests: [{ ...first, status: "completed" }, { ...next, status: "dispatching" }] })
  applyLiveBatch({ id: key, revision: 3, epoch, updates: [], session: session("ready"), requests: [{ ...first, status: "completed" }, { ...next, status: "completed" }] })
  for (let wait = 0; wait < 6; wait += 1) await turn()
  assert.equal(acpStore.get().conversations[key]?.hydrated, false, "still only listed")
  const finished = notificationsStore.get().items.filter((item) => item.kind === "finished" && item.subject.id === subjectId({ kind: "live", key }))
  assert.equal(finished.length, 1, "its turn's end is said, once")
}

const only = process.env.SEED
const seeds = only ? [Number(only)] : Array.from({ length: Number(process.env.SEEDS ?? 300) }, (_, at) => at + 1)
const totals: Record<string, number> = {}
for (const seed of seeds) for (const [name, count] of Object.entries(await run(seed, 120))) totals[name] = (totals[name] ?? 0) + count
// The runs have to have tried what they're for.
throughTheDoor("the cases")
if (!only) for (const [name, count] of Object.entries(totals)) assert.ok(count >= seeds.length / 10, `too few ${name}: ${JSON.stringify(totals)}`)
console.log(`Ask notices: over ${seeds.length} generated runs, every ask open had its notice and none the person hadn't seen stood for one answered, after every step (${Object.entries(totals).map(([name, count]) => `${count} ${name}`).join(", ")})`)
process.exit(0)
