import type { LiveRequest, LiveSnapshot, LiveSummary } from "@mako/host/contracts/live-conversations"
import type { Entry } from "@mako/sessions/entries"
import { childEntry, type ChildJournal, type ChildState, type ChildThread, type FinRerouted, type ThreadParent } from "@mako/host/contracts/agents"
import { movedLine, type FallbackStep } from "@mako/host/contracts/fin-fallback"
import { harnessLabel } from "@/lib/harness-label"
import type { FinTuningWords } from "@mako/host/contracts/fin-tuning"
import { BRIEF_CLOSE, briefIntro, fromAgent, FROM_AGENTS, PASSED_ON_NOTE, passedOn, rollup, rosterChildren, YOUR_LEAD } from "@mako/host/contracts/children"
import { appendFinReports } from "@mako/host/contracts/fin-reports"
import type { ChildLanding, NativeAgent } from "@mako/host/contracts/native-agents"
import type { ThreadSpend } from "@mako/host/contracts/agent-tools"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { ThreadRef } from "@/lib/types"
import type { ThreadWorktree, WorktreeSummary } from "@mako/host/contracts/thread-worktrees"

/*
 * An Apex and its Fins for the desk's and the phone's fixtures (`?mock&app=apex`): "Mobile polish", a Claude Thread
 * whose turn runs while twelve Fins stand in every state, two of them on the person, one asking its Apex, two
 * queued. Each started Fin has its own live conversation, listed with its edge (`parent`) as the host lists it, so
 * the rail's filter is what keeps it out of the list; one waits on an approval.
 */

export const APEX_THREAD = "1ead1ead-0000-4000-8000-000000001ead"
export const APEX_SESSION = "1ead1ead-1000-4000-8000-000000001ead"
export const APEX_CONVERSATION = "1ead1ead-2000-4000-8000-000000001ead"
export const APEX_TITLE = "Mobile polish"
export const APEX_CWD = "/Users/you/mako"
/**
 * `&apex=quiet`: the Apex of 2026-11-28 as its phone showed it. The person last wrote to it ten days ago, a Fin's
 * report woke it two days after that, and every Fin has finished; their work on it since went to a terminal's Claude
 * Code session, a Thread of its own the router places under it (`MOCK_ELSEWHERE`).
 */
export const QUIET_APEX = new URLSearchParams(globalThis.location?.search).get("apex") === "quiet"
const AGO = QUIET_APEX ? 10 * 24 * 60 * 60_000 : 0
const STARTED = Date.now() - AGO - 52 * 60_000

/** Loft, another device of the person's that the phone's and the laptop browser's fixtures list beside the Apex's. */
export const PLACED_DEVICE = "00000000-0000-4000-8000-00000000106f"
export const PLACED_WHERE = "Loft"

interface ChildFixture {
  name: string
  title: string
  harness: string
  model: string
  state: ChildState
  minutes: number
  toolUses?: number
  objective: string
  said?: string
}

/**
 * `&fins=overview`: the twelve with every section of the Overview filled. Thread list swipe finished with the
 * person's decision, Settings deep links waits on its pull request's checks, Pull to refresh failed, and three of
 * them have a worktree whose branch has an open pull request (`apexWorktrees`, `apexWorktreeSummaries`).
 */
const OVERVIEW_SCENE = new URLSearchParams(globalThis.location?.search).get("fins") === "overview"
const OVERVIEW_STATES = new Map<string, ChildState>(OVERVIEW_SCENE ? [
  ["swipe", { kind: "ended", outcome: "done", decision: { question: "Merge #371 into main?", on: "person", ask: { kind: "report", id: "report:swipe:merge", options: [{ label: "Merge", detail: "Squash it into main; every check is green." }, { label: "Leave open", detail: "Keep it for a review first." }], recommended: 0, action: "Decide whether the swipe fix lands now." } } }],
  ["deep-links", { kind: "idle", waitingOn: [{ kind: "pull-request", ref: "you/mako#368", repository: "you/mako", number: 368, until: "checks" }], since: Date.now() - 12 * 60_000 }],
  ["pull-refresh", { kind: "ended", outcome: "failed", reason: "npm run test:phone failed: two cases time out on the simulator." }],
] : [])
/**
 * `&fins=proposal`: Sheet motion on iPad proposes an automation, which only the person approves, where its change is
 * shown: its ask carries Decline alone and where that is (`review`), as a Fin's proposal reaches its Apex.
 */
const PROPOSAL_SCENE = new URLSearchParams(globalThis.location?.search).get("fins") === "proposal"
if (PROPOSAL_SCENE)
  OVERVIEW_STATES.set("sheet-motion", { kind: "blocked", on: "approval", question: "Wants to add the automation Fix drift on red harness bumps. Only you can approve this.", ask: { kind: "approval", id: "a7c0ffee-0000-4000-8000-0000000094a1", named: true, options: [{ label: "Decline" }], review: { of: "automation", target: "fix-drift", proposal: "proposal-fix-drift", project: "/Users/you/mako" } } })
/** `&fins=landing`: three finished Fins whose pull requests Mako lands for the Apex, one in each phase the row says. */
const LANDINGS = new Map<string, ChildLanding>(new URLSearchParams(globalThis.location?.search).get("fins") === "landing" ? [
  ["swipe", { pull: "#371", phase: "waiting" }],
  ["deep-links", { pull: "#368", phase: "queued" }],
  ["pull-refresh", { pull: "#366", phase: "merging" }],
] : [])
/** `&fincount=200`: that many Fins under the Apex in place of the twelve, in every state, for a long Overview. */
const LONG_STEP = new URLSearchParams(globalThis.location?.search).has("longstep")
const FIN_COUNT = Number(new URLSearchParams(globalThis.location?.search).get("fincount") ?? 0)

/** The twelve, as the prototype has them: 2 need you, 5 working (one asking its Apex), 2 queued, 3 done. */
const CHILDREN: ChildFixture[] = ([
  { name: "push-wording", title: "Quiet-hours push wording", harness: "codex", model: "gpt-5.6-sol", state: { kind: "blocked", on: "person", question: "Which tone for the quiet-hours notice? Plain or friendly?", ask: { kind: "report", id: "report:push-wording:tone", options: [{ label: "Plain", detail: "Pushes are held until 7:00." }, { label: "Friendly", detail: "Quiet hours: we'll tell you at 7:00." }], recommended: 0, action: "Pick the tone the phone ships with." } }, minutes: 14, toolUses: 22, objective: "Write the quiet-hours notice the phone shows when pushes are held, in both tones, and ask which one ships." },
  { name: "sheet-motion", title: "Sheet motion on iPad", harness: "cursor", model: "composer-2.5", state: { kind: "blocked", on: "approval", question: "Approve: npm ci", ask: { kind: "approval", id: "a7c0ffee-0000-4000-8000-00000000a11c", options: [{ label: "Allow once" }, { label: "Always allow" }, { label: "Reject" }] } }, minutes: 22, toolUses: 41, objective: "Make the sheet's open and close motion match the iPad's split view, on the composer branch. Done when the sheet case passes on an iPad in both themes. Report with what you changed and the shots.", said: "The sheet animates from its own height, so in split view it starts off screen. I'll measure the container instead, then run the iPad case." },
  { name: "composer-chips", title: "Composer chips on iPad", harness: "claude", model: "claude-opus-5-5", state: { kind: "working", phase: "Running the iPad cases", step: "Shell npm run test:phone" }, minutes: 18, toolUses: 64, objective: "Make the composer's chips wrap on an iPad the way they do on a Mac." },
  { name: "dictation", title: "Dictation fallback", harness: "codex", model: "gpt-5.6-sol", state: { kind: "working", step: "Edit src/web-client/dictation.ts" }, minutes: 11, toolUses: 30, objective: "When the recognizer is unavailable, fall back to the keyboard's dictation without an error." },
  { name: "token-refresh", title: "Push token refresh", harness: "grok", model: "grok-4.7", state: { kind: "blocked", on: "lead", question: "Should an expired token be dropped or retried once?" }, minutes: 9, toolUses: 12, objective: "Refresh a phone's push token when the platform rotates it, without a second registration." },
  { name: "outbox", title: "Offline outbox retry", harness: "opencode", model: "kimi-k3", state: { kind: "working", step: "Read src/web-client/outbox.ts" }, minutes: 6, toolUses: 8, objective: "Retry the outbox once the page is back online, oldest first." },
  { name: "hunks", title: "Review screen hunks", harness: "devin", model: "swe-2", state: { kind: "starting", step: "launching" }, minutes: 0.4, objective: "Read the review screen's hunks from the record instead of the file." },
  { name: "haptics", title: "Haptics audit", harness: "claude", model: "claude-sonnet-5-5", state: { kind: "queued", reason: "tree-running", ahead: 0, after: ["push-wording"], evidence: "push-wording · Needs “Plain” from you" }, minutes: 0, objective: "List every haptic the phone plays and where." },
  { name: "share-sheet", title: "Share sheet copy", harness: "cursor", model: "composer-2.5", state: { kind: "queued", reason: "tree-running", ahead: 1 }, minutes: 0, objective: "Word the share sheet's actions in the app's copy style." },
  { name: "swipe", title: "Thread list swipe", harness: "codex", model: "gpt-5.6-sol", state: { kind: "ended", outcome: "done", reason: "Swipe to archive now springs back below the threshold; PR on your branch." }, minutes: 31, toolUses: 52, objective: "Make the list's swipe to archive spring back below its threshold." },
  { name: "deep-links", title: "Settings deep links", harness: "claude", model: "claude-opus-5-5", state: { kind: "idle" }, minutes: 27, toolUses: 19, objective: "Open each settings page from a link." },
  { name: "pull-refresh", title: "Pull to refresh", harness: "grok", model: "grok-4.7", state: { kind: "ended", outcome: "done", reason: "Pull to refresh reads the account list again and keeps its place." }, minutes: 40, toolUses: 33, objective: "Pull to refresh reads the account list again." },
] satisfies ChildFixture[]).map((fixture): ChildFixture => (QUIET_APEX ? { ...fixture, state: { kind: "ended", outcome: "done", reason: "Finished, with its PR on your branch." } } : OVERVIEW_STATES.has(fixture.name) ? { ...fixture, state: OVERVIEW_STATES.get(fixture.name)! } : fixture))

/**
 * `&fins=limit`: the tree on 2026-11-05 once the person had clicked: Cursor ran out, they continued three of its Fins on
 * Claude Code, and one had nowhere to go and stopped with its work unfinished. The Apex's transcript says it in one line,
 * and nothing asks the person. Its Apex moved a Fin itself too (`agents_move`): once refused, then moved.
 * `&runout=wait` (or ask): the same tree with the person's wait. Two Fins wait for Cursor's reset, and the first carries
 * the tree's one notice, with the reset and the next place.
 */
const LIMIT_SCENE = new URLSearchParams(globalThis.location?.search).get("fins") === "limit"
const LIMIT_WAITS = LIMIT_SCENE && ["wait", "ask"].includes(new URLSearchParams(globalThis.location?.search).get("runout") ?? "")
const LIMIT_UNTIL = "Sun 12:00 AM PST"
const LIMIT_MOVED = `Continued on Claude Code: you chose it when Cursor ran out, until ${LIMIT_UNTIL}`
const LIMIT_OUT = `Out of accounts until ${LIMIT_UNTIL}: Cursor and Claude Code (work)`
// The host's words for the tree's notice (`limitNoticeWords`), as its row reads it.
const LIMIT_RAN = `Cursor is out until ${LIMIT_UNTIL}`
const LIMIT_DID = LIMIT_WAITS ? "2 Fins wait" : "you continued 3 Fins on Claude Code · 1 Fin has nowhere to go · 7 reports wait for the Threads that started them"
/** Sunday's midnight, three days on: the reset the waiting Fins go on at by themselves. */
const LIMIT_RESET = Date.now() + 3 * 24 * 60 * 60_000
const LIMIT_NOTICE = { id: "limit:cursor::1793923200000", harness: "cursor", line: `${LIMIT_RAN} · ${LIMIT_DID}`, waiting: { count: 2, at: LIMIT_RESET, resets: true, version: "1ead1ead-7a00-4000-8000-000000000001" } }
/** What each Fin of the scene becomes: a moved one runs on Claude Code now, and the one that couldn't stays on Cursor. */
const LIMIT_FINS = new Map<string, (entry: NativeAgent) => NativeAgent>(LIMIT_WAITS ? [
  ["sheet-motion", (entry) => ({ ...entry, provider: "cursor", model: "composer-2.5", child: { ...entry.child!, limitNotice: LIMIT_NOTICE, state: { kind: "idle" } } })],
  ["share-sheet", (entry) => ({ ...entry, provider: "cursor", model: "composer-2.5", child: { ...entry.child!, state: { kind: "idle" } } })],
] : [
  ["sheet-motion", (entry) => ({ ...entry, provider: "claude", model: "claude-opus-5-5", child: { ...entry.child!, moved: LIMIT_MOVED, state: { kind: "working", step: "Edit src/web-client/sheet.tsx" } } })],
  ["share-sheet", (entry) => ({ ...entry, provider: "claude", model: "claude-opus-5-5", child: { ...entry.child!, moved: LIMIT_MOVED, state: { kind: "working", step: "Read src/web-client/share.tsx" } } })],
  ["hunks", (entry) => ({ ...entry, provider: "cursor", model: "composer-2.5", child: { ...entry.child!, moved: LIMIT_OUT, state: { kind: "ended", outcome: "stopped", reason: LIMIT_OUT, unfinished: true } } })],
])
/** The Apex's own moves of a Fin: once refused, in the words a harness that wouldn't let go said on 2026-11-30, then moved. */
const APEX_MOVES = [
  { type: "tool" as const, id: "apex-move-refused", name: "mcp__mako__agents_move", toolKind: "other" as const, title: "mako: agents move", input: JSON.stringify({ child: "dictation", harness: "codex", clientKey: "dictation-codex" }),
    output: `refused: unavailable\n${JSON.stringify({ refused: "unavailable", why: "dictation stayed on Claude Code: Its harness wouldn't let go of it. Nothing changed; ask again to move it." })}`, status: "failed" as const },
  { type: "tool" as const, id: "apex-move-moved", name: "mcp__mako__agents_move", toolKind: "other" as const, title: "mako: agents move", input: JSON.stringify({ child: "dictation", harness: "codex", clientKey: "dictation-codex-2" }),
    output: JSON.stringify({ moved: [{ child: "dictation", name: "dictation", from: "claude", harness: "codex", state: "moved", hears: "dictation takes what waited for it there now, with its whole conversation." }] }), status: "completed" as const },
]

function childThread(index: number): string {
  return `1ead1ead-3000-4000-8000-${String(index + 1).padStart(12, "0")}`
}
function childSession(index: number): string {
  return `1ead1ead-4000-4000-8000-${String(index + 1).padStart(12, "0")}`
}
function childConversation(index: number): string {
  return `1ead1ead-5000-4000-8000-${String(index + 1).padStart(12, "0")}`
}

/** Whether the Fin has started here: a queued one has no conversation yet. */
function started(fixture: ChildFixture): boolean {
  return fixture.state.kind !== "queued"
}

/** What a Fin's Thread shows and its journal holds, for `childState` to read a state back from. */
interface ChildShowing {
  thread: Partial<ChildThread>
  journal: ChildJournal
}

function shown(state: ChildState, child: string, at: number): ChildShowing {
  switch (state.kind) {
    case "queued":
      return { thread: { queued: { reason: state.reason, ahead: state.ahead, after: state.after, evidence: state.evidence } }, journal: {} }
    case "starting":
      return { thread: { starting: state.step }, journal: {} }
    case "working":
      return {
        thread: { working: true, ...(state.step && { step: state.step }), ...(state.quiet && { quiet: state.quiet }) },
        journal: state.phase ? { latest: { id: `report:${child}:phase`, child: ThreadIdSchema.parse(child), status: "progress", summary: state.phase, ownerGeneration: 1, at } } : {},
      }
    case "blocked":
      return { thread: { waiting: { question: state.question, on: state.on, ...(state.ask && { ask: state.ask }) } }, journal: {} }
    case "idle":
      return { thread: {}, journal: {} }
    case "ended": {
      const decision = state.decision
      if (!decision?.ask) return { thread: { ended: { outcome: state.outcome, ...(state.reason && { reason: state.reason }), at } }, journal: {} }
      const { options, recommended, action } = decision.ask
      const latest = { id: decision.ask.id, child: ThreadIdSchema.parse(child), status: "done" as const, summary: "It's finished and green.", question: decision.question, ...(options && { options }), ...(recommended !== undefined && { recommended }), ...(action && { action }), ...(decision.on === "person" && { decides: "person" as const }), ownerGeneration: 1, at }
      return { thread: {}, journal: { latest } }
    }
  }
}

/** What each Fin runs on, as its harness's catalog words it (`finTuningWords`); one passed over a model its harness stopped listing. */
const RUNS_ON = new Map<string, FinTuningWords>(Object.entries({
  "push-wording": { model: "GPT-5.6 Sol", reasoning: "High", fast: true },
  "sheet-motion": { model: "Composer 2.5", fast: true },
  "composer-chips": { model: "Opus 5.5", reasoning: "High" },
  dictation: { model: "GPT-5.6 Sol", reasoning: "Medium" },
  "token-refresh": { model: "Grok 4.7", reasoning: "High" },
  outbox: { model: "Kimi K3", reasoning: "High" },
  hunks: { model: "SWE-2", reasoning: "High" },
  haptics: { model: "Opus 5.5", reasoning: "Medium" },
  "share-sheet": { model: "Composer 2.5" },
  swipe: { model: "GPT-5.6 Sol", reasoning: "Extra high" },
  "deep-links": { model: "Opus 5.5", reasoning: "High" },
  "pull-refresh": { model: "Grok 4.7", reasoning: "High" },
}))
/** The person's rule each Fin was started by (`mock-bridge`'s policy), or none that fit. */
const RULES = new Map<string, { n?: number; when: string }>([
  ["composer-chips", { n: 1, when: "UI, CSS and anything someone looks at: components, motion, visual polish" }],
  ["deep-links", { n: 1, when: "UI, CSS and anything someone looks at: components, motion, visual polish" }],
  ["push-wording", { n: 2, when: "Anything that isn't frontend: APIs, migrations, the host, tests" }],
  ["dictation", { n: 2, when: "Anything that isn't frontend: APIs, migrations, the host, tests" }],
  ["swipe", { n: 2, when: "Anything that isn't frontend: APIs, migrations, the host, tests" }],
  ["sheet-motion", { n: 3, when: "Quick lookups, renames and one-line fixes" }],
  ["share-sheet", { n: 3, when: "Quick lookups, renames and one-line fixes" }],
  ["haptics", { when: "No rule fit" }],
])
/** A Fin whose Claude account ran out mid-turn and went on in the same session on the person's next one. */
const MOVED = new Map<string, FinRerouted>([["composer-chips", movedTo({ why: "account", harness: "claude", account: "account-work", label: "work@example.com" }, "personal@example.com")]])
function movedTo(step: FallbackStep, account: string): FinRerouted {
  const now = Date.now()
  const until = now + 40 * 60_000
  // As the host words a harness, before a window has read the harnesses' names.
  const line = movedLine({ step, from: { harness: step.harness, account }, until, window: "5-hour limit" }, (harness) => (harness === "claude" ? "Claude Code" : harnessLabel(harness)), now)
  return { from: step.harness, account, until, to: step, at: now - 4 * 60_000, line }
}
const PASSED_OVER = new Map([["token-refresh", "Your Fins default for Grok, grok-4.6-mini, isn't listed by Grok anymore: it runs on Grok 4.7 instead."]])

const SPAWNED_BEFORE_MS = 80 * 3_600_000

/** One Fin's roster entry, made by `childEntry` from its edge and what its Thread shows, as the host makes it. */
export function apexFin(index: number, state: ChildState = CHILDREN[index]!.state): NativeAgent {
  const fixture = CHILDREN[index]!
  const now = Date.now()
  // Spawned days ago, each at work or standing as it does for its own `minutes`: a row's time is the second, never the first.
  const stoodSince = now - AGO - fixture.minutes * 60_000
  const createdAt = stoodSince - SPAWNED_BEFORE_MS
  const child = childThread(index)
  const apex = SessionIdSchema.parse(APEX_SESSION)
  const edge: ThreadParent = {
    child: ThreadIdSchema.parse(child),
    parent: ThreadIdSchema.parse(APEX_THREAD),
    parentSession: apex,
    name: fixture.name,
    role: "worker",
    origin: "started",
    asked: { brief: { objective: fixture.objective }, harness: fixture.harness, model: fixture.model },
    op: `start:${APEX_SESSION}:${fixture.name}`,
    startedBy: { kind: "agent", session: apex },
    createdAt,
    tuned: { source: PASSED_OVER.has(fixture.name) ? "used" : "apex", ...(PASSED_OVER.has(fixture.name) && { note: PASSED_OVER.get(fixture.name) }), ...(RULES.has(fixture.name) && { rule: RULES.get(fixture.name) }), ...(MOVED.has(fixture.name) && { rerouted: MOVED.get(fixture.name) }) },
  }
  const { thread, journal } = shown(state, child, now - 60_000)
  const entry = childEntry(
    edge,
    {
      source: "live",
      title: fixture.title,
      harness: fixture.harness,
      model: fixture.model,
      ...(RUNS_ON.has(fixture.name) && { runsOn: RUNS_ON.get(fixture.name) }),
      startedAt: createdAt,
      updatedAt: stoodSince,
      ...(state.kind === "working" && { workSince: stoodSince }),
      ...(fixture.toolUses && { toolUses: fixture.toolUses }),
      ...(started(fixture) && { session: SessionIdSchema.parse(childSession(index)), conversation: childConversation(index), nativeId: `apex-fin-${index}`, path: `/mock/apex-fin-${index}.jsonl` }),
      ...thread,
    },
    journal
  )
  if (fixture.name === "swipe" && entry.child && new URLSearchParams(globalThis.location?.search).get("fins") === "decisions") {
    entry.child.questions = [371, 372].map(number => ({
      question: "Include archived Threads in the swipe test?", done: true,
      ask: { kind: "report", id: `report:swipe:${number}`, subject: `#${number}`, options: [{ label: "Include" }, { label: "Skip" }] },
    }))
  }
  if (entry.child && new URLSearchParams(globalThis.location?.search).get("fins") === "delivery") {
    if (fixture.name === "swipe") entry.child.delivery = { actions: 0, pulls: [
      { repository: "example/app", number: 371, stage: "queued", at: Date.now() - 3_600_000 },
      { repository: "example/kit", number: 102, stage: "review" },
    ] }
    if (fixture.name === "composer-chips") entry.child.delivery = { actions: 0, pulls: [{ repository: "example/app", number: 366, stage: "checks" }] }
    if (fixture.name === "deep-links" && state.kind === "idle") entry.child.delivery = {
      actions: LONG_STEP ? 2 : 1, pulls: [],
      discussion: {
        action: LONG_STEP ? "Map links to settings pages before moving notification preferences to the new account screen" : "Map links to settings pages",
        owner: "This Thread",
      },
    }
  }
  if (LANDINGS.has(fixture.name) && entry.child) entry.child.landing = LANDINGS.get(fixture.name)
  const limited = LIMIT_SCENE && entry.child ? LIMIT_FINS.get(fixture.name) : undefined
  // What it waits on comes from its report, which this fixture doesn't write: said on the entry as its host would say it.
  if (state.kind === "idle" && state.waitingOn && entry.child) return { ...entry, since: state.since, child: { ...entry.child, state } }
  return limited ? limited(entry) : entry
}

/** Harnesses that report no cost of their own, so the fixture's figures for them are Mako's estimates. */
const ESTIMATED = new Set(["codex", "opencode", "cursor"])

/**
 * What the Apex and its Fins spent, as its host's `agents.threadSpend` sums it from memory: each started Fin by its tool
 * calls, "composer-chips" with two Fins of its own under it, and "pull-refresh" out of memory, so not counted yet.
 */
export function apexThreadSpend(): ThreadSpend {
  const figure = (usd: number, tokens: number, harness: string) => ({ usd: Math.round(usd * 100) / 100, tokens, ...(ESTIMATED.has(harness) && { estimated: true as const }) })
  const own = figure(4.86, 3_120_000, "claude")
  const fins = CHILDREN.filter((fixture) => started(fixture) && fixture.toolUses && fixture.name !== "pull-refresh").map((fixture) => {
    const under = fixture.name === "composer-chips" ? 2 : 0
    return { fixture, row: { name: fixture.name, under, ...figure(fixture.toolUses! * 0.071 * (1 + under * 0.6), fixture.toolUses! * 46_000 * (1 + under * 0.6), fixture.harness) } }
  })
  const models = new Map<string, ThreadSpend["models"][number]>()
  const add = (harness: string, model: string, usd: number, tokens: number) => {
    const key = `${harness}\u0000${model}`
    const sum = models.get(key) ?? { model, harness, route: "subscription" as const, usd: 0, tokens: 0, ...(ESTIMATED.has(harness) && { estimated: true as const }) }
    sum.usd = Math.round((sum.usd + usd) * 100) / 100
    sum.tokens += tokens
    models.set(key, sum)
  }
  add("claude", "claude-opus-5-5", own.usd, own.tokens)
  for (const { fixture, row } of fins) add(fixture.harness, fixture.model, row.usd, row.tokens)
  const usd = Math.round((own.usd + fins.reduce((sum, { row }) => sum + row.usd, 0)) * 100) / 100
  return {
    usd,
    tokens: own.tokens + fins.reduce((sum, { row }) => sum + row.tokens, 0),
    estimated: true,
    own,
    fins: fins.map(({ row }) => row).sort((left, right) => right.usd - left.usd),
    models: [...models.values()].sort((left, right) => right.usd - left.usd),
    unread: 1,
  }
}

export function apexFins(): NativeAgent[] {
  if (FIN_COUNT > 1 && new URLSearchParams(globalThis.location?.search).get("fins") === "delivery") {
    const active = Array.from({ length: FIN_COUNT - 1 }, (_, index) => benchChild(index, { kind: "working" }))
    return [...active, apexFin(CHILDREN.findIndex(child => child.name === (LONG_STEP ? "deep-links" : "swipe")))]
  }
  if (FIN_COUNT > 0) return Array.from({ length: FIN_COUNT }, (_, index) => benchChild(index, CHURN[index % CHURN.length]!))
  return CHILDREN.map((_, index) => apexFin(index))
}

/** The Fins of `&fins=overview` that work in a worktree of their own, and the pull request each branch has open. */
const OVERVIEW_PULLS: { name: string; pull: Omit<NonNullable<WorktreeSummary["pull"]>, "branch" | "head"> }[] = [
  { name: "swipe", pull: { number: 371, title: "Spring the list's swipe to archive back below its threshold", url: "https://github.com/you/mako/pull/371", state: "open", checks: "passed" } },
  { name: "deep-links", pull: { number: 368, title: "Open each settings page from a link", url: "https://github.com/you/mako/pull/368", state: "open", checks: "running" } },
  { name: "composer-chips", pull: { number: 366, title: "Wrap the composer's chips on an iPad", url: "https://github.com/you/mako/pull/366", state: "draft", checks: "failed" } },
]

export function apexWorktrees(): ThreadWorktree[] {
  if (!OVERVIEW_SCENE) return []
  return OVERVIEW_PULLS.map(({ name }) => ({
    path: `/Users/you/.mako/worktrees/mako-${name}`,
    thread: ThreadIdSchema.parse(childThread(CHILDREN.findIndex((fixture) => fixture.name === name))),
    repoRoot: APEX_CWD,
    project: APEX_CWD,
    branch: `mako/${name}`,
    base: "4f1c2e9",
    createdAt: STARTED,
  }))
}

export function apexWorktreeSummaries(): WorktreeSummary[] {
  return apexWorktrees().map((worktree, index) => ({
    path: worktree.path,
    into: "main",
    ahead: 2,
    changes: 0,
    landing: { kind: "open", into: "main", commits: 2 },
    pull: { ...OVERVIEW_PULLS[index]!.pull, branch: worktree.branch, head: "9a1c2e4" },
    behind: { from: "origin/main", commits: 0 },
  }))
}

/** The states a churned Fin steps through, one a tick, as a real one moves. */
export const CHURN: ChildState[] = [
  { kind: "working", step: "Read src/web-client/thread.tsx" },
  { kind: "working", step: "Shell npm run test:phone" },
  { kind: "blocked", on: "lead", question: "Which branch should this land on?" },
  { kind: "working", phase: "Writing the report" },
  { kind: "blocked", on: "person", question: "Allow network access for npm ci?" },
  { kind: "ended", outcome: "done", reason: "Done." },
  { kind: "queued", reason: "tree-running", ahead: 0 },
]

/** A Fin of `count` for the bench: the twelve repeated, each its own Thread. */
export function benchChild(index: number, state: ChildState): NativeAgent {
  const base = apexFin(index % CHILDREN.length, state)
  const thread = `1ead1ead-6000-4000-8000-${String(index + 1).padStart(12, "0")}`
  return { ...base, nativeId: `mako-child:${thread}`, title: `${base.title} ${index + 1}`, child: { ...base.child!, thread } }
}

/** The bench's rail: `count` Apexes over ten folders, each with `children` Fins not yet started, in every state. */
interface BenchApexes {
  snapshots: LiveSnapshot[]
  summaries: LiveSummary[]
  refs: ThreadRef[]
}

/** The `n`th bench Apex's Thread, Session, conversation, folder and name (`benchApexes`, and its profile in `mock-apexes.ts`). */
export function benchApex(apex: number) {
  const id = (group: string) => `1ead1ead-${group}-4000-8000-${String(apex + 1).padStart(12, "0")}`
  return { thread: id("9000"), session: id("a000"), conversation: id("b000"), cwd: `/Users/you/bench-${apex % 10}`, title: `Apex ${apex + 1}` }
}

export function benchApexes(count: number, children: number): BenchApexes {
  const snapshots: LiveSnapshot[] = []
  const summaries: LiveSummary[] = []
  const refs: ThreadRef[] = []
  const at = new Date().toISOString()
  for (let apex = 0; apex < count; apex++) {
    const { thread, session, conversation, cwd, title } = benchApex(apex)
    const agents = Array.from({ length: children }, (_, index): NativeAgent => {
      const base = apexFin(index % CHILDREN.length, CHURN[(apex + index) % CHURN.length]!)
      const child = `1ead1ead-c000-4000-8${apex.toString(16).padStart(3, "0")}-${String(index + 1).padStart(12, "0")}`
      refs.push({ harness: base.provider, nativeId: `bench-child-${apex}-${index}`, path: `/mock/bench-child-${apex}-${index}.jsonl`, cwd, title: `${base.title} ${index + 1}`, updatedAt: at, threadId: child, parent: { thread, session } })
      return { ...base, nativeId: `mako-child:${child}`, title: `${base.title} ${index + 1}`, child: { thread: child, origin: "started", state: base.child!.state } }
    })
    const snapshot: LiveSnapshot = {
      session: { id: conversation, harness: "claude", nativeId: `bench-apex-${apex}`, cwd, title, connection: "connected", status: apex % 3 === 0 ? "running" : "ready", modes: [], currentMode: "default", configOptions: [] },
      revision: 1,
      createdAt: STARTED,
      threadPath: `/mock/bench-apex-${apex}.jsonl`,
      threadId: thread,
      sessionId: session,
      base: null,
      permissions: [],
      requests: [],
      blocks: [{ type: "text", text: "Reading the digest." }],
      control: { activeBindingId: conversation, bindings: [], merges: [], transfers: [], actions: [] },
      nativeAgents: { agents, limited: false },
    }
    snapshots.push(snapshot)
    const rolled = rollup(rosterChildren(snapshot.nativeAgents))
    summaries.push({ session: snapshot.session, revision: 1, createdAt: STARTED, threadPath: snapshot.threadPath, threadId: thread, sessionId: session, children: rolled })
    refs.push({ harness: "claude", nativeId: `bench-apex-${apex}`, path: snapshot.threadPath!, cwd, title, updatedAt: new Date(Date.now() - apex * 60_000).toISOString(), threadId: thread, sessionId: session, bytes: 4_000 })
  }
  return { snapshots, summaries, refs }
}

function brief(fixture: ChildFixture): string {
  return [fromAgent(YOUR_LEAD), briefIntro(fixture.name), "", fixture.objective, "", BRIEF_CLOSE].join("\n")
}

/** What the person wrote to the Apex that its Sheet motion Fin was for, and the Apex passed on. */
export const ROUTED_WORDS = "The sheet still jumps when the keyboard opens in split view."
const ROUTED_AT = Date.now() - AGO - 4 * 60_000
const ROUTED_REQUEST = "1ead1ead-8100-4000-8000-000000000002"
const DIRECT_REQUEST = "1ead1ead-8200-4000-8000-000000000001"
const DIRECT_RECEIVED = "1ead1ead-8300-4000-8000-000000000001"
const SHEET_MOTION = 1
/** What the person wrote from the Apex straight to Dictation: no turn of the Apex's ran for it. */
export const DIRECT_WORDS = "Keep the keyboard's own mic as the fallback, and say nothing when it takes over."
const DIRECT_AT = Date.now() - AGO - 2 * 60_000
const DICTATION = 3
const WAKE_AT = QUIET_APEX ? Date.now() - AGO + 2 * 24 * 60 * 60_000 : Date.now() - 90_000
/** A wake as the host writes one (`digest`): the Apex's words, then the same reports as data, which the person reads as each Fin's message. */
const WAKE_TEXT = appendFinReports(
  [
    FROM_AGENTS,
    "1 waits on the person:",
    `  • "push-wording" (Codex): Which tone for the quiet-hours notice? Plain or friendly?`,
    "1 finished:",
    `  • "swipe" (Codex) done: Swipe to archive now springs back below the threshold; PR on your branch.`,
    "    pull-request: https://github.com/acme/phone/pull/214",
    "5 working, 2 queued, 1 idle, 2 ended.",
    "Each report is whole here. Reply to the person, start more work, or end your turn.",
  ].join("\n"),
  [
    { report: "report:push-wording:tone", fin: childThread(0), name: "Quiet-hours push wording", harness: "codex", status: "needs-input", line: "Which tone for the quiet-hours notice? Plain or friendly?", options: [{ label: "Plain", detail: "Pushes are held until 7:00." }, { label: "Friendly", detail: "Quiet hours: we'll tell you at 7:00." }], recommended: 0, forPerson: true },
    { report: "report:swipe:done", fin: childThread(9), name: "Thread list swipe", harness: "codex", status: "done", line: "Swipe to archive now springs back below the threshold; PR on your branch.", artifacts: [{ kind: "pull-request", ref: "https://github.com/acme/phone/pull/214" }] },
  ]
)

/** What stands in the Apex's conversation ahead of its own turns: the requests and the blocks that drew them. */
interface EarlierTurns {
  requests: LiveRequest[]
  blocks: Entry[]
}

const EARLIER_WORDS = [
  "The sheet measures its container once the keyboard's inset settles, so split view no longer starts it off screen.",
  "Each Fin's report lands as its own message under the wake, with its options live while the ask is yours.",
  "The Shiver card keeps the Fins on screen through every transition; only the background line waits for the turn's end.",
  "Rows the transcript has not laid out stand at the size they last measured, or an estimate until they mount.",
]

/**
 * `turns` earlier exchanges ahead of the Apex's own, for a long Thread (`?mock&app=apex&turns=260`): each a prompt,
 * a few tool calls, and an answer of prose, a list and code of varying length, so the transcript windows its rows.
 */
function earlierTurns(turns: number, heavy = false, calls = 0): EarlierTurns {
  const requests: LiveRequest[] = []
  const blocks: Entry[] = []
  for (let turn = 0; turn < turns; turn += 1) {
    const id = `1ead1ead-6000-4000-8000-${String(turn + 1).padStart(12, "0")}`
    const createdAt = STARTED - (turns - turn) * 120_000
    const text = `Turn ${turn + 1}: ${EARLIER_WORDS[turn % EARLIER_WORDS.length]}`
    requests.push({ id, createdAt, text, attachments: [], status: "completed" })
    blocks.push({ type: "user", text, requestId: id, at: createdAt })
    for (let tool = 0; tool < turn % 4; tool += 1)
      blocks.push({ type: "tool", id: `apex-earlier-${turn}-${tool}`, toolKind: "read", title: `Read src/web-client/part-${tool}.tsx`, input: `{"path":"src/web-client/part-${tool}.tsx"}`, output: "export function Part() {}", status: "completed" })
    const lines = 2 + ((turn * 7) % 18)
    blocks.push({ type: "text", text: [
      EARLIER_WORDS[(turn + 1) % EARLIER_WORDS.length]!.repeat(1 + (turn % 3)),
      ...EARLIER_WORDS.slice(0, 1 + (turn % 4)).map((words) => `- ${words}`),
      "```ts",
      ...Array.from({ length: lines }, (_, line) => `const step${line} = measure(${turn}, ${line})`),
      "```",
    ].join("\n\n") })
    // Every tenth turn: a real working day has a long run or a big edit now and then, not in every turn.
    if (heavy && turn % 10 === 0) blocks.push(...heavyBlocks(turn))
  }
  if (calls > 0) blocks.push(...longRun(calls))
  return { requests, blocks }
}

/**
 * One long autonomous run at the end of the earlier turns (`&calls=800`): a Fin working for an hour does hundreds of
 * calls in a single turn, a line of its words every few calls, and the transcript windows turns, not what's in one.
 */
function longRun(calls: number): Entry[] {
  const blocks: Entry[] = []
  for (let call = 0; call < calls; call += 1) {
    if (call % 6 === 0) blocks.push({ type: "text", text: `Step ${call / 6 + 1}: ${EARLIER_WORDS[call % EARLIER_WORDS.length]}` })
    const kind = call % 3 === 0 ? "execute" : call % 3 === 1 ? "read" : "edit"
    const path = `src/run/part-${call % 40}.ts`
    blocks.push(kind === "execute"
      ? { type: "tool", id: `apex-run-${call}`, toolKind: "execute", title: `npm test -- part-${call % 40}`, input: `{"command":"npm test -- part-${call % 40}"}`, output: `PASS ${path} (${call % 17 + 2} ms)\nTests: ${call % 9 + 1} passed`, status: "completed" }
      : kind === "read"
        ? { type: "tool", id: `apex-run-${call}`, toolKind: "read", title: `Read ${path}`, input: `{"path":"${path}"}`, output: "export function part() {}", status: "completed" }
        : { type: "tool", id: `apex-run-${call}`, toolKind: "edit", title: `Edit ${path}`, input: `{"path":"${path}"}`, output: "", status: "completed", details: [{ type: "diff", path, oldText: `export const step = ${call}`, newText: `export const step = ${call + 1}` }] })
  }
  blocks.push({ type: "text", text: "All parts pass now; the run is done." })
  return blocks
}

/**
 * What a working turn adds beyond prose (`&heavy=1`, for the transcript's bench): thinking, a command whose output runs
 * to thousands of lines, an edit's diff of a long file, a table and a longer fence in another language.
 */
/** How many lines a heavy turn's command printed: `&lines=60000` for a log of a few megabytes. */
const OUTPUT_LINES = Number(new URLSearchParams(globalThis.location?.search).get("lines") ?? 3_000)

function heavyBlocks(turn: number): Entry[] {
  const file = Array.from({ length: 1_200 }, (_, line) => `export const row${line} = render(${line}, { turn: ${turn}, kept: ${line % 3 === 0} })`)
  const edited = file.map((line, index) => (index % 40 === 7 ? `${line} // changed in turn ${turn}` : line))
  const output = Array.from({ length: OUTPUT_LINES }, (_, line) => `PASS src/part-${line % 97}/case-${line}.test.ts (${(line % 13) + 1} ms) ${"·".repeat(line % 30)}`).join("\n")
  return [
    { type: "thinking", text: `Turn ${turn + 1} needs the suite run again. ${EARLIER_WORDS[turn % EARLIER_WORDS.length]} `.repeat(6) },
    { type: "tool", id: `apex-heavy-run-${turn}`, toolKind: "execute", title: "npm test", input: "{\"command\":\"npm test\"}", output, status: "completed" },
    {
      type: "tool", id: `apex-heavy-edit-${turn}`, toolKind: "edit", title: `Edit src/rows/row-${turn % 50}.ts`,
      input: `{"path":"src/rows/row-${turn % 50}.ts"}`, status: "completed", output: "",
      details: [{ type: "diff", path: `src/rows/row-${turn % 50}.ts`, oldText: file.join("\n"), newText: edited.join("\n") }],
    },
    { type: "text", text: [
      "| File | Lines | What changed |",
      "| --- | --- | --- |",
      ...Array.from({ length: 16 }, (_, row) => `| src/rows/row-${row}.ts | ${row * 17 + 4} | The reader keeps its place while rows above settle |`),
      "",
      "```python",
      ...Array.from({ length: 60 }, (_, line) => `def step_${line}(value: int) -> int:\n    return value * ${line} + ${turn}`),
      "```",
    ].join("\n") },
  ]
}

/**
 * A real conversation's blocks and requests ahead of the Apex's own (`?mock&app=apex&journal=/path.json`), for
 * measuring the transcript on one: `{ blocks, requests }` as a journal holds them, served by the dev server. Read
 * synchronously, as the mock bridge builds its scene before the window draws.
 */
function journalTurns(url: string): EarlierTurns {
  const request = new XMLHttpRequest()
  request.open("GET", url, false)
  request.send()
  // SAFETY: a file a bench wrote from a journal's `blocks` and `requests` rows, each row's value as written.
  return JSON.parse(request.responseText) as EarlierTurns
}

/**
 * The Apex's own conversation: the person's first ask, a message it passed on to Sheet motion, one the person wrote
 * straight to Dictation, its turn running, its roster the twelve.
 */
export function apexSnapshot(): LiveSnapshot {
  const search = new URLSearchParams(globalThis.location?.search)
  const earlier = search.has("journal") ? journalTurns(search.get("journal")!) : earlierTurns(Number(search.get("turns") ?? 0), search.get("heavy") === "1", Number(search.get("calls") ?? 0))
  // Where a bench's cold open starts: the scene is built, the window not yet drawn.
  performance.mark("mock-apex-scene")
  // `&apex=quiet`: the person hasn't written since the wake, so the transcript ends on what its Fins reported.
  const endsOnWake = QUIET_APEX
  // `idle=1`: its turn over, as between the person's messages.
  const idle = search.get("idle") === "1" || endsOnWake
  const first = { id: "1ead1ead-7000-4000-8000-000000000001", createdAt: STARTED, text: "Split the phone polish list into Threads and see them through. Ask me only for what you can't decide.", attachments: [], status: "completed" as const }
  const routed = { id: "1ead1ead-7000-4000-8000-000000000002", createdAt: ROUTED_AT, text: ROUTED_WORDS, attachments: [], status: "completed" as const }
  // `&apex=quiet`: the wake is Mako's, never the person's, so it doesn't make the Apex worked in.
  const wake = { id: "1ead1ead-7000-4000-8000-000000000004", createdAt: WAKE_AT, text: WAKE_TEXT, attachments: [], status: "completed" as const, ...(QUIET_APEX && { actor: { kind: "service" as const, name: "apex" as const } }) }
  const request = { id: "1ead1ead-7000-4000-8000-000000000003", createdAt: Date.now() - 60_000, text: "How are the queued ones doing?", attachments: [], status: idle ? ("completed" as const) : ("dispatching" as const) }
  const sent = { to: "sheet-motion", forward: true, clientKey: "sheet-keyboard" }
  const landed = { child: childThread(SHEET_MOTION), name: "sheet-motion", request: ROUTED_REQUEST, delivery: "steer" }
  return {
    session: {
      id: APEX_CONVERSATION,
      harness: "claude",
      nativeId: "apex-native",
      cwd: APEX_CWD,
      title: APEX_TITLE,
      connection: "connected",
      status: idle ? "ready" : "running",
      modes: [
        { id: "acceptEdits", name: "Accept edits", access: "ask" },
        { id: "bypassPermissions", name: "Full access", access: "full" },
      ],
      currentMode: "acceptEdits",
      configOptions: [],
    },
    revision: 1,
    createdAt: STARTED,
    threadPath: "/mock/apex.jsonl",
    threadId: APEX_THREAD,
    sessionId: APEX_SESSION,
    base: null,
    permissions: [],
    requests: [...earlier.requests, first, routed, wake, ...(endsOnWake ? [] : [request])],
    blocks: [
      ...earlier.blocks,
      { type: "user", text: first.text, requestId: first.id },
      { type: "text", text: "Twelve pieces, each its own Thread. I'll start them as the tree allows and read their reports as they come." },
      { type: "tool", id: "apex-start", toolKind: "other", title: "agents_start ×12", input: "{}", output: "started 10, queued 2", status: "completed" },
      { type: "user", text: routed.text, requestId: routed.id },
      { type: "tool", id: "apex-send", name: "mcp__mako__agents_send", toolKind: "other", title: "mako: agents send", input: JSON.stringify(sent), output: JSON.stringify(landed, null, 2), status: "completed" },
      { type: "text", text: "That's Sheet motion's: it's measuring the container in split view now, so it takes this at its next step." },
      { type: "event", label: `You wrote to ${CHILDREN[DICTATION]!.name} directly`, body: DIRECT_WORDS, direct: { to: CHILDREN[DICTATION]!.name, fin: childThread(DICTATION), request: DIRECT_REQUEST, received: DIRECT_RECEIVED, delivery: "steer", at: DIRECT_AT } },
      { type: "user", text: wake.text, requestId: wake.id },
      { type: "text", text: "Push wording's tone is yours to pick; Thread list swipe finished with its PR." },
      ...(LIMIT_SCENE ? [{ type: "event" as const, label: LIMIT_RAN, detail: LIMIT_DID }, ...(LIMIT_WAITS ? [] : APEX_MOVES)] : []),
      ...(endsOnWake ? [] : [{ type: "user" as const, text: request.text, requestId: request.id }, { type: "text" as const, text: "Reading the digest." }]),
    ],
    control: {
      activeBindingId: APEX_CONVERSATION,
      bindings: [],
      merges: [],
      transfers: [],
      actions: [],
    },
    nativeAgents: { agents: apexFins(), limited: false },
  }
}

/**
 * The Apex's conversation as a browser holds it while its Mac is off (`copySnapshot`, `WebConversations`): read from
 * the copy its Mac keeps in the account, from `at`, with nothing at work, no approval and no roster, since nothing runs
 * or answers there until the Mac is back. Its Fins are what the account lists on its row.
 */
export function apexCopySnapshot(where: string, at: number): LiveSnapshot {
  const live = apexSnapshot()
  delete live.nativeAgents
  delete live.turnWait
  return {
    ...live,
    session: { ...live.session, status: "ready", connection: "hibernated" },
    epoch: `copy-${at}`,
    copy: { at },
    elsewhere: where,
    permissions: [],
    // Its history's prompts, every one settled: a copy holds no turn under way.
    requests: live.requests.map((request) => (request.status === "completed" ? request : { ...request, status: "completed" as const })),
  }
}

/** A started Fin's own conversation: its brief from the Apex, its work, and for one an approval waiting. */
export function finSnapshot(index: number): LiveSnapshot {
  const fixture = CHILDREN[index]!
  const createdAt = Date.now() - AGO - fixture.minutes * 60_000
  const request = { id: `1ead1ead-8000-4000-8000-${String(index + 1).padStart(12, "0")}`, createdAt, text: brief(fixture), attachments: [], status: fixture.state.kind === "working" || fixture.state.kind === "blocked" ? ("dispatching" as const) : ("completed" as const) }
  const waits = fixture.state.kind === "blocked" && fixture.state.on === "approval"
  return {
    session: {
      id: childConversation(index),
      harness: fixture.harness,
      nativeId: `apex-fin-${index}`,
      cwd: `${APEX_CWD}/.mako/worktrees/${fixture.name}`,
      title: fixture.title,
      connection: "connected",
      status: request.status === "dispatching" ? "running" : "ready",
      modes: [{ id: "default", name: "Ask", access: "ask" }],
      currentMode: "default",
      configOptions: [],
    },
    revision: 1,
    createdAt,
    threadPath: `/mock/apex-fin-${index}.jsonl`,
    threadId: childThread(index),
    sessionId: childSession(index),
    parent: { thread: APEX_THREAD, session: APEX_SESSION },
    base: null,
    permissions: waits
      ? [{ id: `apex-approval-${index}`, sessionId: childConversation(index), title: "npm ci", kind: "execute", options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }, { optionId: "always", name: "Allow for this Thread", kind: "allow_always" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] }]
      : [],
    requests: [request],
    blocks: [
      { type: "user", text: request.text, requestId: request.id },
      { type: "text", text: fixture.said ?? `Starting on it: ${fixture.objective.charAt(0).toLowerCase()}${fixture.objective.slice(1)}` },
      { type: "tool", id: `apex-fin-read-${index}`, toolKind: "read", title: "Read src/web-client/sheet.tsx", input: "{\"path\":\"src/web-client/sheet.tsx\"}", output: "export function Sheet() {}", status: "completed" },
      ...(fixture.name === "deep-links" ? [{ type: "text" as const, text: "Each link needs a destination. Map links to settings pages first, starting with notifications and privacy. Keep existing links working during the move." + (LONG_STEP ? " Also test the old links after the move." : "") }] : []),
      ...(index === SHEET_MOTION
        ? [
          { type: "user" as const, text: `${passedOn(YOUR_LEAD)}\n${ROUTED_WORDS}\n\n${PASSED_ON_NOTE}\nIt shows on the 11-inch iPad in landscape, after your last change.`, steeringFor: request.id, at: ROUTED_AT },
          { type: "text" as const, text: "The keyboard's inset moves the container too, so I'll measure after the inset settles, then rerun the iPad case." },
        ]
        : []),
      ...(index === DICTATION
        ? [
          { type: "user" as const, text: DIRECT_WORDS, steeringFor: request.id, requestId: DIRECT_RECEIVED, at: DIRECT_AT },
          { type: "text" as const, text: "Understood: the keyboard's mic takes over quietly when the recognizer isn't there." },
        ]
        : []),
      ...(waits ? [{ type: "tool" as const, id: `apex-fin-ci-${index}`, toolKind: "execute" as const, title: "npm ci", input: "{\"command\":\"npm ci\"}", status: "pending" as const }] : []),
      ...(fixture.state.kind === "ended" && fixture.state.reason ? [{ type: "text" as const, text: fixture.state.reason }] : []),
    ],
    control: {
      activeBindingId: childConversation(index),
      bindings: [],
      merges: [],
      transfers: [],
      actions: [],
    },
  }
}

/** Every conversation of the scene, the Apex's last: the one a window opens on. */
export function apexSnapshots(): LiveSnapshot[] {
  return [...CHILDREN.flatMap((fixture, index) => (started(fixture) ? [finSnapshot(index)] : [])), apexSnapshot()]
}

/** As the desktop's host lists them at boot: each Fin with its edge, as `placement` gives it. */
export function apexSummaries(): LiveSummary[] {
  return apexSnapshots().map(({ session, revision, createdAt, threadPath, threadId, sessionId, parent, nativeAgents }) => {
    const children = rollup(rosterChildren(nativeAgents))
    return { session, revision, createdAt, threadPath, threadId, sessionId, ...(parent && { parent }), ...(children.total && { children }) }
  })
}

/** The catalog's rows: the Apex's, and each started Fin's under it (`parent`), which the rail never lists. */
export function apexRefs(): ThreadRef[] {
  const apex: ThreadRef = { harness: "claude", nativeId: "apex-native", path: "/mock/apex.jsonl", cwd: APEX_CWD, title: APEX_TITLE, updatedAt: new Date().toISOString(), startedAt: new Date(STARTED).toISOString(), threadId: APEX_THREAD, sessionId: APEX_SESSION, bytes: 20_000 }
  const children = CHILDREN.flatMap((fixture, index): ThreadRef[] =>
    started(fixture)
      ? [{ harness: fixture.harness, nativeId: `apex-fin-${index}`, path: `/mock/apex-fin-${index}.jsonl`, cwd: `${APEX_CWD}/.mako/worktrees/${fixture.name}`, title: fixture.title, updatedAt: new Date().toISOString(), threadId: childThread(index), sessionId: childSession(index), parent: { thread: APEX_THREAD, session: APEX_SESSION } }]
      : [])
  return [apex, ...children, ...(QUIET_APEX ? [MOCK_ELSEWHERE_REF] : [])]
}

/**
 * `&apex=quiet`'s other Thread: a Claude Code session a terminal runs in the Apex's folder, which the person worked in
 * two hours ago and the router places under the Apex. A Thread of its own until it's filed there.
 */
export const MOCK_ELSEWHERE_THREAD = "1ead1ead-6000-4000-8000-0000000e15e1"
export const MOCK_ELSEWHERE_TITLE = "Phone sheets and chips, the follow-up"
export const MOCK_ELSEWHERE_PATH = "/mock/terminal-sheets.jsonl"
const MOCK_ELSEWHERE_REF: ThreadRef = {
  harness: "claude",
  nativeId: "terminal-sheets",
  path: MOCK_ELSEWHERE_PATH,
  cwd: APEX_CWD,
  workspace: APEX_CWD,
  title: MOCK_ELSEWHERE_TITLE,
  startedAt: new Date(Date.now() - 6 * 24 * 60 * 60_000).toISOString(),
  updatedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
  threadId: MOCK_ELSEWHERE_THREAD,
  sessionId: "1ead1ead-6100-4000-8000-0000000e15e1",
  bytes: 40_000,
}
