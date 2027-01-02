/**
 * The Inbox's one count: the page's "N need you" and the rail's Inbox count are `inboxCount`, which takes the Inbox's
 * asks and the Apex plan lines waiting on the person, the two lists the page shows under Needs you. A plan's to-do
 * once went uncounted in the rail while the page listed it, so the page said 6 and the rail 4.
 */
import assert from "node:assert/strict"
import type { ApexEntry } from "@mako/host/contracts/apexes"
import { planAsksOf } from "@/state/apexes"
import { inboxCount, inboxModel, type InboxAsk, type InboxModel } from "@/state/inbox"
import { personAsks, shownFinAsks } from "@/state/fin-asks"
import { rollup } from "@mako/host/contracts/children"
import { buildRows } from "@/lib/shiver-rows"
import { webFinAsks, webInboxCount } from "@/web-client/inbox"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { byCause } from "@/components/inbox/inbox-causes"
import { finDefaultsStore } from "@/state/fin-defaults"
import { threadsStore } from "@/state/thread-store"
import { applyThreadTitles } from "@/state/thread-titles"
import { setupStore } from "@/state/setup"
import { acpStore } from "@/state/acp"
import type { AcpState, LiveAcpConversation } from "@/state/acp-state"
import type { LiveRequest, ThreadRef } from "@/lib/types"
import type { ThreadsState } from "@/state/thread-state"
import type { DeviceGrantAskView } from "@mako/host/contracts/device-trust"
import { ConversationControlSchema } from "@mako/host/contracts/conversation-control"

const apex: ApexEntry = { thread: "0b9c7f1e-4a3d-4c55-9a51-7d2f3e8c1a20", name: "Mobile polish", handle: "mobile-polish", createdAt: 0, from: "new", by: "person" }
// Nine questions from one Fin, two each from twelve others, one each from the remaining 27.
{
  const question = (id: string) => ({
    question: "Include archived items?", done: true as const,
    ask: { id, kind: "report" as const, subject: `#${id}`, options: [{ label: "Include" }, { label: "Skip" }] },
  })
  const roster = (after: boolean): NativeAgent[] => Array.from({ length: 40 }, (_, i) => ({
    nativeId: `fin-${i}`, title: "Review", provider: "codex", observedAt: i, bindingId: "mako:children",
    state: { kind: "completed" },
    child: {
      thread: `worker-${i}`, origin: "started",
      state: after
        ? { kind: "ended", outcome: "done" }
        : { kind: "ended", outcome: "done", decision: { question: "Include archived items?", on: "person", ask: question(String(i + 1)).ask } },
      questions: Array.from({ length: i === 0 ? 8 : i <= 12 ? 1 : 0 }, (_, n) => question(String(i === 0 ? n + 41 : 48 + i))),
    },
  }))
  for (const after of [false, true]) {
    const agents = roster(after)
    assert.equal(rollup(agents).needs, after ? 13 : 40)
    // SAFETY: the isolated live parent supplies the session and roster read by both Inbox selectors.
    const parent = { kind: "live", threadId: apex.thread, key: "review", harness: "codex", title: apex.name, session: { connection: "connected" }, nativeAgents: { agents, limited: false } } as LiveAcpConversation
    const acp = { ...acpStore.get(), conversations: { review: parent } }
    const desk = inboxModel(acp, threadsStore.get(), setupStore.get(), [])
    const phone = webFinAsks(acp)
    const composer = personAsks(agents)
    const ids = Array.from({ length: after ? 20 : 60 }, (_, i) => String(i + (after ? 41 : 1))).sort()
    assert.equal(inboxCount(desk, []), ids.length)
    assert.equal(webInboxCount([], phone, [], [], {}, 1_000), ids.length)
    const latest = { ...parent, key: "latest", order: 2, elsewhere: "Studio", hydrated: true }
    const both = { ...acp, conversations: { review: parent, latest } }
    assert.equal(inboxModel(both).asks.find(row => row.kind === "fin")?.apex.conversation, "latest")
    assert.equal(webFinAsks(both)[0]?.apex.conversation, "latest")
    const offline = { ...acp, conversations: { review: parent, latest: { ...latest, copy: { at: 1 } } } }
    assert.equal(inboxModel(offline).asks.some(row => row.kind === "fin"), false)
    assert.equal(webFinAsks(offline).length, 0)
    assert.deepEqual(desk.asks.flatMap(row => row.kind === "fin" ? [row.ask.ask.id] : []).sort(), ids)
    assert.deepEqual(phone.map(row => row.ask.ask.id).sort(), ids)
    assert.deepEqual(composer.map(row => row.ask.id).sort(), ids)
    assert.deepEqual(buildRows(agents, false).flatMap(row => row.kind === "child" ? row.questions?.map(question => question.ask?.id) ?? [] : []).sort(), ids)
    assert.equal(shownFinAsks(composer, agents, "worker-0", false).asks.length, after ? 8 : 9)
  }
}

const plan = `# Mobile polish

## Now

- [ ] fin:sheet sheet motion on iPad

## Waiting on you

- [ ] Merge the phone case once it's green
- [x] Pick the icon
- [ ] Which group gets the 0.9 build? [Internal | Beta testers]

## Blocked
`

const waiting = (key: string): InboxAsk => ({ kind: "waiting", key, title: key, harness: "codex", question: "Waiting for you", since: 0, open: { kind: "conversation", key } })
const model: InboxModel = { asks: [waiting("a"), waiting("b"), waiting("c"), waiting("d")], toRead: [] }

const plans = planAsksOf([apex], { [apex.thread]: plan })
assert.deepEqual(
  plans.map((ask) => ask.text),
  ["Merge the phone case once it's green", "Which group gets the 0.9 build? [Internal | Beta testers]"],
  "the plan's open lines under Waiting on you, its done line left out"
)
assert.equal(inboxCount(model, plans), 6, "four asks and two plan lines need the person, on the page and in the rail")
assert.equal(inboxCount(model, []), 4, "an Apex whose plan isn't read yet adds nothing")
assert.equal(inboxCount({ asks: [], toRead: [] }, plans), 2, "plan lines alone still count")
assert.equal(planAsksOf([apex], {}).length, 0, "no plan, no lines")

// A Thread of its own held by its plan's limit, under Ask me: the host raises no notice for one with no Fins, so the
// Inbox says it; under Wait for the reset it waits quietly; a short throttle never needs the person.
{
  const until = Date.now() + 3_600_000
  const held = (limit: "plan" | "throttle"): LiveRequest => ({ id: "11111111-1111-4111-8111-111111111111", text: "Keep going.", attachments: [], status: "held", retry: { at: until, until, attempt: 1, since: 0, cause: "rate-limited", reason: "usage limit", limit } })
  // SAFETY: a window's state reduced to the one conversation the Inbox reads here.
  const state = (limit: "plan" | "throttle"): AcpState => ({ ...acpStore.get(), activeKey: null, conversations: { solo: { kind: "live", key: "solo", harness: "claude", title: "Solo", updatedAt: 0, session: { connection: "connected", status: "ready" }, requests: [held(limit)] } as LiveAcpConversation } })
  const read = (limit: "plan" | "throttle") => inboxModel(state(limit), threadsStore.get(), setupStore.get()).asks.filter((ask) => ask.key === "limit:solo")
  assert.equal(read("plan").length, 1, "under Ask me, the held Thread needs the person")
  assert.match(read("plan")[0]!.question, /^Its account is out until .+: continue on another, or wait$/)
  assert.equal(read("throttle").length, 0, "a throttle clears by itself")
  // SAFETY: the reading reduced to the choice the Inbox reads.
  finDefaultsStore.set({ reading: { onRunOut: "wait" } as never })
  assert.equal(read("plan").length, 0, "under Wait for the reset it waits quietly")
}

// Three Threads of a project asking for the same values are one row, answered once; a Thread's own variable and other
// names stay rows of their own.
{
  const want = (names: string[], scope: "project" | "thread" = "project") => ({ kind: "variables" as const, names, why: "Checkout tests", scope, cwd: "/Users/you/shop", ...(scope === "thread" && { thread: "t-1" }) })
  const asking = (key: string, names: string[], scope?: "project" | "thread"): LiveAcpConversation => ({
    kind: "live",
    key,
    draftKey: key,
    harness: "codex",
    cwd: "/Users/you/shop",
    title: key,
    blocks: [],
    queued: [],
    hiddenUserPrompt: null,
    createdAt: 0,
    updatedAt: 0,
    revision: 1,
    session: { connection: "connected", id: key, harness: "codex", cwd: "/Users/you/shop", status: "ready", modes: [], currentMode: null, configOptions: [] },
    permission: null,
    sending: false,
    canceling: false,
    control: ConversationControlSchema.parse({ activeBindingId: crypto.randomUUID(), bindings: [], transfers: [], asks: [{ id: `ask-${key}`, at: key.charCodeAt(0), want: want(names, scope) }] }),
  })
  const conversations = { a: asking("a", ["STRIPE_KEY"]), b: asking("b", ["STRIPE_KEY"]), c: asking("c", ["STRIPE_KEY"]), d: asking("d", ["SENTRY_DSN"]), e: asking("e", ["STRIPE_KEY"], "thread") }
  const asks = inboxModel({ ...acpStore.get(), activeKey: null, conversations }, threadsStore.get(), setupStore.get()).asks
  const rows = byCause(asks)
  assert.equal(byCause(asks), rows, "the same asks are the same rows")
  const cause = rows.find((ask) => ask.kind === "cause")
  assert.ok(cause?.kind === "cause", "one row for the cause")
  assert.equal(cause.title, "STRIPE_KEY")
  assert.deepEqual(cause.members.map((member) => member.key), ["agent-ask:a:ask-a", "agent-ask:b:ask-b", "agent-ask:c:ask-c"])
  assert.match(cause.question, /^3 Threads wait on it: a, b and c$/)
  assert.deepEqual(rows.filter((ask) => ask.kind === "agent-ask").map((ask) => ask.key).sort(), ["agent-ask:d:ask-d", "agent-ask:e:ask-e"], "another name, and a Thread's own variable, are their own rows")
  assert.equal(inboxCount({ asks, toRead: [] }, []), 5, "the count still says each Thread that waits")
}

// What an agent asked through Mako's tools is listed once, in its line; a Fin's own ask goes to its Apex first, as its
// harness's approvals do, and isn't the person's until its Apex's roster leaves it to them.
{
  // SAFETY: a live conversation with an agent's ask in its control; the Inbox reads its key, parent and asks.
  const conversation = (key: string, parent?: string): LiveAcpConversation => ({
    kind: "live",
    key,
    draftKey: key,
    harness: "codex",
    cwd: "/Users/you/mako",
    title: key,
    blocks: [],
    queued: [],
    hiddenUserPrompt: null,
    createdAt: 0,
    updatedAt: 0,
    revision: 1,
    session: { connection: "connected", id: key, harness: "codex", cwd: "/Users/you/mako", status: "ready", modes: [], currentMode: null, configOptions: [] },
    permission: null,
    sending: false,
    canceling: false,
    ...(parent && { parent: { thread: parent } }),
    control: ConversationControlSchema.parse({ activeBindingId: crypto.randomUUID(), bindings: [], transfers: [], asks: [{ id: `ask-${key}`, at: 1, want: { kind: "move", move: `m-${key}`, handsOff: false } }] }),
  }) as LiveAcpConversation
  const asks = inboxModel({ ...acpStore.get(), activeKey: null, conversations: { apex: conversation("apex"), fin: conversation("fin", apex.thread) } }, threadsStore.get(), setupStore.get()).asks
  assert.deepEqual(asks.map((ask) => [ask.kind, ask.key, ask.question]), [["agent-ask", "agent-ask:apex:ask-apex", "Wants to move this Thread to the cloud"]], "the ask is listed once; a Fin's own isn't the person's until its Apex leaves it")
  assert.equal(inboxCount({ asks, toRead: [] }, []), 1, "and counted")
}

// A Thread this window hasn't read in says what its agent asked on its listing line (`askedListing`): one item that
// opens it, and once it's read in, its ask whole in that item's place.
{
  const line = "Wants to change the rules for this folder"
  // SAFETY: a listed live conversation; the Inbox reads its key, whether it's read in, its line and its asks.
  const listed = (hydrated: boolean): LiveAcpConversation => ({
    kind: "live",
    key: "solo",
    draftKey: "solo",
    harness: "claude",
    cwd: "/Users/you/mako",
    title: "Start the dev server",
    blocks: [],
    queued: [],
    hiddenUserPrompt: null,
    createdAt: 0,
    updatedAt: 0,
    revision: 1,
    session: { connection: "connected", id: "solo", harness: "claude", cwd: "/Users/you/mako", status: "ready", modes: [], currentMode: null, configOptions: [] },
    permission: null,
    sending: false,
    canceling: false,
    hydrated,
    waitingOn: line,
    waitingFor: "needs-you",
    ...(hydrated && { control: ConversationControlSchema.parse({ activeBindingId: crypto.randomUUID(), bindings: [], transfers: [], asks: [{ id: "ask-solo", at: 1, want: { kind: "proposal", proposal: "p1", of: "rule", change: "update", target: "folder", name: "for this folder" } }] }) }),
  }) as LiveAcpConversation
  const read = (hydrated: boolean) => inboxModel({ ...acpStore.get(), activeKey: null, conversations: { solo: listed(hydrated) } }, threadsStore.get(), setupStore.get()).asks
  const unread = read(false)
  assert.deepEqual(unread.map((ask) => [ask.kind, ask.key, ask.question]), [["waiting", "asked:solo", line]], "listed before its Thread is opened")
  assert.deepEqual(unread[0]?.kind === "waiting" ? unread[0].open : null, { kind: "conversation", key: "solo" }, "and it opens the Thread")
  assert.deepEqual(read(true).map((ask) => [ask.kind, ask.key]), [["agent-ask", "agent-ask:solo:ask-solo"]], "read in, the ask itself takes its place")
}

// One ask is one in the count, wherever the window hears it from (the device-approval pull request's mock once counted
// one Thread's ask twice): a Thread's record waiting on the person, the same ask held by its live conversation too, and
// a call from elsewhere waiting on this device each count once; a Thread's first-use grant isn't the Inbox's.
{
  const ref: ThreadRef = { harness: "codex", nativeId: "victim", path: "/Users/you/.codex/sessions/victim.jsonl", cwd: "/Users/you/shop", title: "Retry the webhooks" }
  const threads = (attention: ThreadsState["attention"]): ThreadsState => ({ ...threadsStore.get(), threads: [ref], attention, working: {}, externalActivity: {} })
  const empty: AcpState = { ...acpStore.get(), activeKey: null, conversations: {} }
  const read = (state: ThreadsState, acp: AcpState = empty, devices: DeviceGrantAskView[] = []) => inboxModel(acp, state, setupStore.get(), devices)

  // A finished turn's answer is to read, and needs nobody.
  const answered = read(threads({ [ref.path]: { kind: "review", at: 1, unread: true } }))
  assert.deepEqual(answered.toRead.map((item) => item.key), [`read:${ref.path}`], "the unread answer is To read")
  assert.equal(inboxCount(answered, []), 0, "an answer to read isn't counted")

  // It asks: one item under Needs you, and the count says one.
  const asking = threads({ [ref.path]: { kind: "needs-permission", since: 2, detail: "Run npm test?" } })
  const needs = read(asking)
  assert.deepEqual(needs.asks.map((ask) => ask.key), [`waiting:${ref.path}`], "the ask leads the Inbox")
  assert.equal(needs.asks[0]?.question, "Run npm test?")
  assert.equal(inboxCount(needs, []), 1, "the Inbox row counts the ask once")

  // The same ask held by the Thread's live conversation as its approval is still one.
  // SAFETY: a live conversation reduced to what the Inbox reads.
  const live = {
    kind: "live", key: "c-victim", draftKey: "c-victim", harness: "codex", cwd: ref.cwd, title: ref.title, threadPath: ref.path, blocks: [], queued: [], hiddenUserPrompt: null, createdAt: 0, updatedAt: 2, revision: 1,
    session: { connection: "connected", id: "c-victim", harness: "codex", cwd: ref.cwd, status: "running", modes: [], currentMode: null, configOptions: [] },
    permission: { id: "perm-1", sessionId: "c-victim", title: "Run npm test?", options: [] }, sending: false, canceling: false,
  } as LiveAcpConversation
  const held = read(asking, { ...empty, conversations: { [live.key]: live } })
  assert.deepEqual(held.asks.map((ask) => ask.kind), ["approval"], "the approval says it, and the Thread's record isn't a second ask")
  assert.equal(inboxCount(held, []), 1, "one ask, counted once")

  const fin = { ...live, threadId: "review-fin", parent: { thread: "review-parent", session: "original" } }
  const pending = { ...empty, conversations: { [fin.key]: fin } }
  const devices: DeviceGrantAskView[] = []
  const approval = () => read(asking, pending, devices).asks[0]
  applyThreadTitles([{ thread: "review-fin", title: "Own label" }, { thread: "review-parent", title: "Old name" }])
  assert.equal(approval()?.title, "Own label")
  applyThreadTitles([{ thread: "review-parent", title: "New name" }])
  const updated = approval()
  assert.ok(updated?.kind === "approval")
  assert.equal(updated.apex?.title, "New name", "an approval follows its Apex rename without a new permission")
  assert.equal(updated.title, "Own label")
  applyThreadTitles([{ thread: "review-fin", title: null }, { thread: "review-parent", title: null }])

  // A call from a Thread elsewhere waiting on this device is one more, once; a first-use grant ask isn't counted here.
  const call: DeviceGrantAskView = { id: "ask-call", label: "Fix the build", from: "cloud", place: "Cloud", needs: "act", verified: true, at: 3, call: { action: "run", what: "npm test", cwd: "/Users/you/shop", reason: "Check the fix" } }
  const grant: DeviceGrantAskView = { id: "ask-grant", label: "Fix the build", from: "cloud", place: "Cloud", needs: "act", verified: true, at: 4 }
  const both = read(asking, { ...empty, conversations: { [live.key]: live } }, [call, grant])
  assert.deepEqual(both.asks.map((ask) => ask.kind), ["approval", "device"], "the call's ask beside the Thread's")
  assert.equal(both.asks.find((ask) => ask.kind === "device")?.key, "device:ask-call", "the call is one item")
  assert.equal(inboxCount(both, []), 2, "the Thread's ask and the call's, each once")

  // Answered, nothing waits: no item and no count.
  assert.equal(inboxCount(read(threads({})), []), 0, "the ask answered, the Inbox counts nothing")
}

console.log("PASS: the Inbox's count is its asks and the Apex plan lines waiting on the person, a Thread held by its limit under Ask me, and an ask on a Thread not read in")
