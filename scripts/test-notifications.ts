import { applyThreadMarks, loadThreadMarks, threadMarksStore } from "../src/state/thread-marks.ts"
import { inboxViewStore } from "../src/state/inbox-view.ts"
import { TIDY_REASONS } from "@mako/host/contracts/tidy"
import { inTidyInbox } from "../src/lib/tidy-selection.ts"
import assert from "node:assert/strict"
import {
  excerpt,
  notificationHeadline,
  plainText,
} from "../src/lib/notification-text.ts"
import { TidyNoticeGroup } from "../src/state/tidy-notices.ts"
import { automationsStore } from "../src/state/automations.ts"
import { asks, attentionSummary } from "@mako/host/contracts/notifications"
import {
  announceAutomationInbox,
  BURST_SETTLE_MS,
  BURST_SUMMARY_FROM,
  FIN_ASKS_COALESCE_MS,
  openFinAskRuns,
  SUMMARY_SUBJECT,
  markSeen,
  decideDelivery,
  flushNotificationBursts,
  installNotificationEnvironment,
  markAllSeen,
  noteOutcome,
  noticeId,
  notificationsStore,
  reconcileVisible,
  retireNotice,
  retargetNotice,
  openItem,
  openSubjectId,
  retireSubject,
  subjectId,
  unseenItems,
  unseenSubjects,
  type NotificationEnvironment,
  type NotificationItem,
  type NotificationSubject,
} from "../src/state/notifications.ts"
import { applyThreadTitles, loadThreadTitles, threadTitle } from "../src/state/thread-titles.ts"
import { notificationTitle } from "../src/state/notification-title.ts"
import { threadSubject } from "../src/state/thread-status.ts"
import { lastReplyText, liveSubject, noteListedOutcome, syncThreadStatus } from "../src/state/acp-live.ts"
import type { LiveAcpConversation } from "../src/state/acp-state.ts"
import { prefsStore, setPref } from "../src/state/prefs.ts"
import { applyThreadActivity, threadsStore } from "../src/state/threads.ts"
import { harnessDescriptors } from "../src/dev/harness-descriptors.ts"
import {
  DELIVERY_GRACE_MS,
  badgeLabel,
  bundleIdFromPlist,
  createDesktopNotifier,
  notificationSettingsLink,
  type NativeNotificationHandle,
} from "../electron/desktop-notifications.ts"
import { parseAuthorizationReadout } from "../electron/notification-authorization.ts"
import { noticeRouteWords } from "../src/lib/notice-route-words.ts"

/* ------------------------------------------------------------------ */
/* Copy                                                                 */
/* ------------------------------------------------------------------ */

assert.equal(
  plainText("## Done\n\n- **Fixed** the `parser` in [reconcile](x.ts)\n> quoted"),
  "Done\n\nFixed the parser in reconcile\nquoted"
)
assert.equal(
  excerpt("```ts\nconst a = 1\n```\n\nSecond paragraph"),
  "const a = 1",
  "the first paragraph keeps code contents and drops the fence"
)
assert.equal(excerpt("   \n\nOnly   spaced\ttext here\n\nmore"), "Only spaced text here")
const long = `${"word ".repeat(60)}end`
const cut = excerpt(long)
assert.ok(cut.length <= 201 && cut.endsWith("…") && !cut.includes("  "))
assert.equal(excerpt(""), "")
assert.deepEqual(
  attentionSummary([
    { kind: "finished", title: "a" },
    { kind: "finished", title: "b" },
    { kind: "finished", title: "c" },
    { kind: "finished", title: "d" },
    { kind: "finished", title: "e" },
  ]),
  { title: "5 Threads finished", body: "a, b, c, d and 1 more" }
)
assert.equal(
  attentionSummary([
    { kind: "approval", title: "a" },
    { kind: "finished", title: "b" },
  ]).title,
  "2 Threads need you"
)

/* ------------------------------------------------------------------ */
/* Policy                                                               */
/* ------------------------------------------------------------------ */

const allOn = { notifyDesktop: true, notifyReady: true, notifyAsk: true, notifyFailed: true }
assert.deepEqual(
  decideDelivery({ kind: "finished", visible: true, focused: true, quiet: false, prefs: allOn }),
  { seen: true, channels: ["cue"] },
  "watching the thread: seen, one cue"
)
assert.deepEqual(
  decideDelivery({ kind: "finished", visible: false, focused: true, quiet: false, prefs: allOn }),
  { seen: false, channels: ["toast", "cue"] },
  "another thread on screen: a toast, never a banner"
)
assert.deepEqual(
  decideDelivery({ kind: "finished", visible: true, focused: false, quiet: false, prefs: allOn }),
  { seen: false, channels: ["desktop"] },
  "the thread is on screen but the window is not in front: a banner"
)
assert.deepEqual(
  decideDelivery({ kind: "approval", visible: false, focused: false, quiet: false, prefs: allOn }),
  { seen: false, channels: ["desktop"] }
)
assert.deepEqual(
  decideDelivery({
    kind: "finished",
    visible: false,
    focused: false,
    quiet: false,
    prefs: { ...allOn, notifyDesktop: false },
  }),
  { seen: false, channels: ["toast"] },
  "banners off: the toast waits for your return"
)
assert.deepEqual(
  decideDelivery({ kind: "failed", visible: false, focused: true, quiet: false, prefs: allOn }),
  { seen: false, channels: [] },
  "a failure is never toasted here; the run's own error toast already spoke"
)
assert.deepEqual(
  decideDelivery({ kind: "finished", visible: false, focused: false, quiet: true, prefs: allOn }),
  { seen: false, channels: [] },
  "a hydration replay is recorded, never announced"
)
assert.deepEqual(
  decideDelivery({
    kind: "approval",
    visible: false,
    focused: false,
    quiet: false,
    prefs: { ...allOn, notifyAsk: false },
  }),
  { seen: false, channels: [] },
  "a muted kind still counts, silently"
)

/* ------------------------------------------------------------------ */
/* The centre, against a fake platform                                  */
/* ------------------------------------------------------------------ */

interface FakeDesktop {
  id: string
  subject: string
  title: string
  subtitle: string
  body: string
}

interface FakeLog {
  cues: number
  toasts: NotificationItem[]
  dismissedToasts: string[]
  desktop: FakeDesktop[]
  dismissedDesktop: string[]
  badges: number[]
  opened: NotificationSubject[]
}

function fakeEnvironment() {
  const visible = new Set<string>()
  let focused = true
  let now = 1_000
  const log: FakeLog = {
    cues: 0,
    toasts: [],
    dismissedToasts: [],
    desktop: [],
    dismissedDesktop: [],
    badges: [],
    opened: [],
  }
  let deliver = true
  const timers: Array<{ at: number; run: () => void; cancelled: boolean }> = []
  const env: NotificationEnvironment = {
    visibleSubjects: () => visible,
    focused: () => focused,
    now: () => now,
    cue: () => {
      log.cues += 1
    },
    toast: (item) => {
      log.toasts.push(item)
    },
    dismissToast: (id) => {
      log.dismissedToasts.push(id)
    },
    desktop: async (notification) => {
      log.desktop.push(notification)
      return deliver
    },
    dismissDesktop: (subject) => {
      log.dismissedDesktop.push(subject)
    },
    badge: (count) => {
      log.badges.push(count)
    },
    schedule: (run, ms) => {
      const timer = { at: now + ms, run, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
    open: (subject) => {
      log.opened.push(subject)
    },
    announces: () => true,
  }
  return {
    env,
    log,
    visible,
    setFocused: (next: boolean) => {
      focused = next
    },
    setDeliver: (next: boolean) => {
      deliver = next
    },
    advance: async (ms: number) => {
      now += ms
      for (const timer of timers.splice(0)) if (!timer.cancelled && timer.at <= now) timer.run()
      await new Promise((resolve) => setImmediate(resolve))
    },
  }
}

function subjectFor(path: string, title = path): NotificationSubject {
  return {
    id: subjectId({ kind: "thread", path }),
    target: { kind: "thread", path },
    title,
    agent: "Claude Code",
    workspace: "mako",
  }
}

function reset() {
  notificationsStore.set({ items: [], permission: "default", focused: true })
}

// Agents are named as the rail names them: from the harness definitions the host lists.
threadsStore.set({ descriptors: harnessDescriptors.map((descriptor) => ({ ...descriptor, live: true })) })

{
  reset()
  const fake = fakeEnvironment()
  const uninstall = installNotificationEnvironment(fake.env)
  assert.deepEqual(fake.log.badges, [0], "binding paints the badge once, at zero")

  // Watching the thread: seen at once, one cue, no badge.
  fake.visible.add("thread:/a")
  noteOutcome({ kind: "finished", subject: subjectFor("/a"), marker: "t1", detail: "**Done.**\n\nMore" })
  assert.equal(fake.log.cues, 1)
  assert.equal(unseenSubjects(notificationsStore.get().items).length, 0)
  assert.equal(notificationsStore.get().items[0]?.body, "Done.")
  assert.deepEqual(fake.log.badges, [0])

  // Same fact twice is one item.
  noteOutcome({ kind: "finished", subject: subjectFor("/a"), marker: "t1" })
  assert.equal(notificationsStore.get().items.length, 1)

  // Another thread while Mako is in front: a toast, and the badge counts it.
  noteOutcome({ kind: "finished", subject: subjectFor("/b", "Rail ranks"), marker: "t1" })
  assert.equal(fake.log.toasts.length, 1)
  assert.equal(fake.log.cues, 2)
  assert.deepEqual(fake.log.badges, [0, 1])
  assert.deepEqual(unseenSubjects(notificationsStore.get().items), ["thread:/b"], "one thread is unseen")

  // Away from the window: a banner, after the burst settles.
  fake.setFocused(false)
  noteOutcome({ kind: "approval", subject: subjectFor("/c", "Migrate schema"), marker: "perm-1", detail: "Run npm test?" })
  assert.equal(fake.log.desktop.length, 0, "banners wait for the burst window")
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.length, 1)
  assert.deepEqual(fake.log.desktop[0], {
    id: "thread:/c:approval:perm-1",
    subject: "thread:/c",
    title: "Migrate schema",
    subtitle: "Claude Code needs your approval · mako",
    body: "Run npm test?",
  })
  assert.deepEqual(unseenSubjects(notificationsStore.get().items), ["thread:/c", "thread:/b"], "the ask joins the unseen answer")
  assert.deepEqual(fake.log.badges, [0, 1, 2])
  assert.equal(unseenItems(notificationsStore.get().items)[0]?.subject.id, "thread:/c", "asks come first")

  // A burst of many becomes one banner naming them.
  for (let index = 0; index < BURST_SUMMARY_FROM; index += 1)
    noteOutcome({ kind: "finished", subject: subjectFor(`/burst-${index}`, `Burst ${index}`), marker: "t1" })
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.length, 2)
  assert.equal(fake.log.desktop[1]?.subject, SUMMARY_SUBJECT)
  assert.equal(fake.log.desktop[1]?.title, `${BURST_SUMMARY_FROM} Threads finished`, "in the words the account's notices use")
  assert.equal(unseenSubjects(notificationsStore.get().items).length, 2 + BURST_SUMMARY_FROM)

  // Coming back to the thread with the ask on screen clears it, and its banner.
  fake.visible.clear()
  fake.visible.add("thread:/c")
  fake.setFocused(true)
  reconcileVisible()
  assert.equal(notificationsStore.get().items.find((item) => item.subject.id === "thread:/c")?.seen, true)
  assert.ok(fake.log.dismissedDesktop.includes("thread:/c"))
  assert.ok(fake.log.dismissedToasts.includes("thread:/c"))

  // A thread that starts again retires what it had waiting.
  retireSubject("thread:/b")
  assert.equal(notificationsStore.get().items.some((item) => item.subject.id === "thread:/b"), false)
  assert.ok(fake.log.dismissedToasts.includes("thread:/b"))

  // Opening from the list marks it seen and jumps.
  const next = unseenItems(notificationsStore.get().items)[0]!
  assert.equal(next.kind, "finished")
  markAllSeen()
  assert.equal(unseenSubjects(notificationsStore.get().items).length, 0)
  assert.equal(fake.log.badges.at(-1), 0)
  assert.ok(fake.log.dismissedDesktop.includes(SUMMARY_SUBJECT))

  // The badge preference turns the count off without losing the items.
  noteOutcome({ kind: "finished", subject: subjectFor("/d"), marker: "t1" })
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.badges.at(-1), 1)
  setPref("badgeCount", false)
  assert.equal(fake.log.badges.at(-1), 0)
  setPref("badgeCount", true)
  assert.equal(fake.log.badges.at(-1), 1)

  // A banner the platform refuses falls back to a toast.
  fake.setDeliver(false)
  const toastsBefore = fake.log.toasts.length
  noteOutcome({ kind: "finished", subject: subjectFor("/e"), marker: "t1" })
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.toasts.length, toastsBefore + 1)
  fake.setDeliver(true)

  // An ask is taken back by its own notice, leaving the thread's other items alone; a thread starting again takes back
  // what's past and leaves an ask, which waits on its own answer.
  noteOutcome({ kind: "approval", subject: subjectFor("/f"), marker: "perm-9" })
  noteOutcome({ kind: "finished", subject: subjectFor("/f"), marker: "t9" })
  const dismissedBefore = fake.log.dismissedDesktop.length
  retireNotice(noticeId(subjectFor("/f"), "approval", "perm-9"))
  const remaining = notificationsStore.get().items.filter((item) => item.subject.id === "thread:/f")
  assert.deepEqual(remaining.map((item) => item.kind), ["finished"])
  assert.equal(fake.log.dismissedDesktop.length, dismissedBefore, "a partial retire keeps the banner")
  noteOutcome({ kind: "question", subject: subjectFor("/f"), marker: "q-1" })
  noteOutcome({ kind: "question", subject: subjectFor("/f"), marker: "q-2" })
  retireSubject("thread:/f")
  assert.deepEqual(notificationsStore.get().items.filter((item) => item.subject.id === "thread:/f" && !item.seen).map((item) => item.id), [noticeId(subjectFor("/f"), "question", "q-2"), noticeId(subjectFor("/f"), "question", "q-1")], "two asks on one thread each stand, and a thread starting again leaves both")

  const beforeCohort = notificationsStore.get().items.length
  const cohort = noteOutcome({ kind: "needs-you", subject: subjectFor("/g"), marker: "one-login" })
  assert.ok(cohort)
  retargetNotice(cohort.id, subjectFor("/h"))
  assert.equal(notificationsStore.get().items.length, beforeCohort + 1, "custody changes no announcement or disposition")
  openItem(cohort)
  assert.deepEqual(fake.log.opened.at(-1)?.target, subjectFor("/h").target, "a callback holding the original notice opens the current waiting member")
  assert.equal(notificationsStore.get().items.filter(item => item.subject.id === "thread:/f" && !item.seen).length, 2, "the account notice settles no unrelated questions")

  flushNotificationBursts()
  uninstall()
}

/* ------------------------------------------------------------------ */
/* Live conversations: transitions, not states                          */
/* ------------------------------------------------------------------ */

function liveConversation(overrides: Partial<LiveAcpConversation> = {}): LiveAcpConversation {
  return {
    kind: "live",
    key: "live-1",
    draftKey: "live-1",
    harness: "claude",
    cwd: "/Users/dev/mako",
    title: "Notifications",
    threadPath: "/sessions/live-1.jsonl",
    blocks: [],
    queued: [],
    hiddenUserPrompt: null,
    createdAt: 1,
    updatedAt: 2,
    revision: 7,
    session: {
      connection: "connected",
      id: "live-1",
      harness: "claude",
      cwd: "/Users/dev/mako",
      status: "ready",
      modes: [],
      currentMode: null,
      configOptions: [],
    },
    permission: null,
    sending: false,
    canceling: false,
    ...overrides,
  }
}

// A Session can still report its original title after the person named the Thread.
for (const { provider } of harnessDescriptors) {
  reset()
  const fake = fakeEnvironment()
  const uninstall = installNotificationEnvironment(fake.env)
  const thread = "renamed"
  const ready = liveConversation({ harness: provider, session: { ...liveConversation().session, harness: provider }, threadId: thread, threadTitle: "Older listing" })
  applyThreadTitles([{ thread, title: "Release review" }])
  syncThreadStatus(ready, "running")
  const card = fake.log.toasts[0]!
  assert.equal(card.subject.title, "Release review", provider)
  fake.setFocused(false)
  const next = { ...ready, revision: 8 }
  syncThreadStatus(next, "running")
  applyThreadTitles([{ thread, title: "Ship it" }])
  syncThreadStatus(next, "running")
  await fake.advance(BURST_SETTLE_MS)
  assert.deepEqual(fake.log.desktop.map((banner) => banner.title), ["Ship it"], "a rename during the burst and a repeated completion")
  applyThreadTitles([{ thread, title: "Published" }])
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.length, 1, "a rename alone never rings again")
  assert.equal(notificationTitle(card.subject, card.thread), "Published", "a mounted card can reread its name")
  openItem(notificationsStore.get().items[0]!)
  assert.deepEqual(fake.log.opened[0]?.target, { kind: "thread", path: ready.threadPath })
  applyThreadTitles([{ thread, title: null }])
  uninstall()
}

{
  reset()
  const fake = fakeEnvironment()
  fake.setFocused(false)
  const uninstall = installNotificationEnvironment(fake.env)
  const first = liveConversation({ key: "first", threadId: "one", threadPath: undefined, title: "Shared" })
  const second = liveConversation({ key: "second", threadId: "two", threadPath: undefined, title: "Shared" })
  syncThreadStatus(first, "running")
  syncThreadStatus(second, "running")
  applyThreadTitles([{ thread: "two", title: "Fin review" }])
  await fake.advance(BURST_SETTLE_MS)
  assert.deepEqual(fake.log.desktop.map(({ subject, title }) => [subject, title]), [["live:first", "Shared"], ["live:second", "Fin review"]])
  const ref = { path: "/native", title: "Native", threadId: "two", harness: first.harness, nativeId: "native" }
  noteOutcome({ kind: "finished", subject: threadSubject(ref.path, ref.harness, ref), marker: "native" })
  applyThreadTitles([{ thread: "two", title: null }])
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.at(-1)?.title, "Native", "removing a name also takes effect during a burst")
  noteOutcome({ kind: "finished", subject: liveSubject({ ...first, threadTitle: "Owner's name" }), marker: "listed" })
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.at(-1)?.title, "Owner's name")
  assert.equal(liveSubject({ ...first, title: " " }).title, "Claude Code session")
  const overrides = prefsStore.get().titleOverrides
  setPref("titleOverrides", { ...overrides, [ref.path]: "Window name" })
  assert.equal(liveSubject({ ...first, threadPath: ref.path, threadId: undefined }).title, "Window name")
  setPref("titleOverrides", overrides)
  uninstall()
}

{
  reset()
  const fake = fakeEnvironment()
  fake.setFocused(false)
  const uninstall = installNotificationEnvironment(fake.env)
  for (let index = 0; index < BURST_SUMMARY_FROM; index++) {
    const key = `burst-${index}`
    syncThreadStatus(liveConversation({ key, threadId: key, threadPath: undefined }), "running")
  }
  applyThreadTitles([{ thread: "burst-1", title: "Before delivery" }])
  fake.env.desktop = async (banner) => {
    assert.match(banner.body, /Before delivery/)
    applyThreadTitles([{ thread: "burst-1", title: "While refused" }])
    return false
  }
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.toasts[1]?.subject.title, "While refused", "the fallback toast reads again after the platform answers")
  uninstall()
}

{
  reset()
  const fake = fakeEnvironment()
  fake.setFocused(false)
  const uninstall = installNotificationEnvironment(fake.env)
  const thread = "loading"
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: {
    threadTitles: async () => [{ thread, title: "Original" }],
  } } })
  const loading = loadThreadTitles()
  Reflect.deleteProperty(globalThis, "window")
  applyThreadTitles([{ thread, title: "Intermediate" }])
  applyThreadTitles([{ thread, title: "Original" }])
  await loading
  syncThreadStatus(liveConversation({ threadId: thread }), "running")
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop[0]?.title, "Original", "a reload replays renames in order even if the last restores the first name")
  const boot = Promise.withResolvers<{ thread: string; title: string }[]>()
  let first = true
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: {
    threadTitles: () => first ? boot.promise : Promise.resolve([{ thread, title: "Reconnected" }]),
  } } })
  const stale = loadThreadTitles()
  first = false
  const reconnect = loadThreadTitles()
  Reflect.deleteProperty(globalThis, "window")
  applyThreadTitles([{ thread, title: "Live rename" }])
  await reconnect
  boot.resolve([{ thread, title: "Old name" }])
  await stale
  assert.equal(threadTitle(thread), "Live rename", "a late boot list cannot undo a rename received during reconnect")
  applyThreadTitles([{ thread, title: null }])
  uninstall()
}

assert.equal(
  lastReplyText([
    { type: "user", text: "first" },
    { type: "text", text: "old" },
    { type: "user", text: "second" },
    { type: "thinking", text: "hmm" },
    { type: "text", text: "Part one." },
    { type: "tool", id: "t", title: "bash", status: "completed" },
    { type: "text", text: "Part two." },
  ]),
  "Part one.\n\nPart two.",
  "the reply is every text block since the last prompt"
)

{
  reset()
  const fake = fakeEnvironment()
  fake.setFocused(false)
  const uninstall = installNotificationEnvironment(fake.env)

  // running → ready with a reply: one "ready" for the bound thread.
  syncThreadStatus(
    liveConversation({ blocks: [{ type: "user", text: "go" }, { type: "text", text: "All green." }] }),
    "running"
  )
  const ready = notificationsStore.get().items
  assert.equal(ready.length, 1)
  assert.equal(ready[0]?.kind, "finished")
  assert.equal(ready[0]?.subject.id, "thread:/sessions/live-1.jsonl")
  assert.equal(ready[0]?.subject.agent, "Claude Code")
  assert.equal(ready[0]?.body, "All green.")

  // A stopped turn is not an answer.
  syncThreadStatus(
    liveConversation({ revision: 8, session: { ...liveConversation().session, lastStop: "cancelled" } }),
    "running"
  )
  assert.equal(notificationsStore.get().items.length, 1)

  // A new turn retires the unread answer; a permission mid-turn asks once.
  const running = liveConversation({
    revision: 9,
    session: { ...liveConversation().session, status: "running" },
  })
  syncThreadStatus(running, "ready")
  assert.equal(unseenSubjects(notificationsStore.get().items).length, 0)
  const asking = liveConversation({
    revision: 10,
    session: { ...liveConversation().session, status: "running" },
    permission: { id: "perm-1", sessionId: "live-1", title: "Run npm test", options: [] },
  })
  syncThreadStatus(asking, "running")
  syncThreadStatus(asking, "running")
  const asked = notificationsStore.get().items.filter((item) => asks(item.kind))
  assert.equal(asked.length, 1)
  assert.equal(asked[0]?.body, "Approve: Run npm test", "worded as every surface words it")

  // Answering it retires the ask without touching anything else.
  syncThreadStatus(liveConversation({ revision: 11, session: { ...liveConversation().session, status: "running" } }), "running")
  assert.equal(notificationsStore.get().items.some((item) => asks(item.kind) && !item.seen), false)

  // Hydration replays record without announcing.
  const before = fake.log.desktop.length
  syncThreadStatus(
    liveConversation({
      key: "live-2",
      threadPath: undefined,
      revision: 12,
      session: { ...liveConversation().session, id: "live-2", status: "running" },
      permission: { id: "perm-2", sessionId: "live-2", title: "Edit files?", options: [] },
    }),
    "starting",
    undefined,
    "hydrate"
  )
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.length, before, "no banner for a replay")
  const replayed = notificationsStore.get().items.find((item) => item.subject.id === "live:live-2")
  assert.equal(replayed?.kind, "approval")
  assert.equal(replayed?.seen, false, "but it still counts")

  // A failure while away is a banner.
  syncThreadStatus(
    liveConversation({ revision: 13, session: { ...liveConversation().session, status: "failed", error: "Provider exited" } }),
    "running"
  )
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.at(-1)?.subtitle, "Claude Code failed · mako")
  assert.equal(fake.log.desktop.at(-1)?.body, "Provider exited")

  // A dropped connection the host is about to continue itself is not an
  // outcome: no banner, no failed mark, and the row keeps working.
  const banners = fake.log.desktop.length
  const continuing = liveConversation({
    key: "live-3",
    threadPath: "/sessions/live-3.jsonl",
    revision: 14,
    session: {
      ...liveConversation().session,
      id: "live-3",
      status: "failed",
      lastStop: "connection-lost",
      error: "RetriableError: [canceled] http/2 stream closed with error code CANCEL (0x8)",
    },
    requests: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        text: "first",
        attachments: [],
        status: "interrupted",
        failure: "network",
        interruption: { reason: "connection-lost", at: 5, autoContinue: { at: 7 } },
      },
    ],
  })
  syncThreadStatus(continuing, "running")
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.length, banners, "no banner for a drop Mako continues itself")
  assert.equal(notificationsStore.get().items.some((item) => item.subject.id === "live:live-3"), false)
  assert.equal(threadsStore.get().attention["/sessions/live-3.jsonl"], undefined, "no failed mark either")
  assert.equal(threadsStore.get().working["/sessions/live-3.jsonl"]?.kind, "working", "the row stays a working one")

  // A question asked as a permission (Claude Code's) is a question, in the words the phone's notice uses.
  syncThreadStatus(
    liveConversation({
      key: "live-4",
      threadPath: "/sessions/live-4.jsonl",
      revision: 15,
      session: { ...liveConversation().session, id: "live-4", status: "running" },
      permission: { id: "perm-4", sessionId: "live-4", title: "AskUserQuestion", options: [], questions: [{ id: "q1", header: "Branch", question: "Which branch?", isSecret: false, allowOther: true, options: [] }] },
    }),
    "running"
  )
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.at(-1)?.subtitle, "Claude Code has a question · mako")
  assert.equal(fake.log.desktop.at(-1)?.body, "A question: Which branch?")

  flushNotificationBursts()
  uninstall()
}

{
  // Another device's Session, listed here unopened: the host reads its change by the account's rule, and this Mac
  // tells the person what their phone would, under the same key; answered anywhere, the ask goes.
  reset()
  const fake = fakeEnvironment()
  fake.setFocused(false)
  const uninstall = installNotificationEnvironment(fake.env)
  const listed = (overrides: Partial<LiveAcpConversation>) => liveConversation({ key: "remote-1", threadPath: undefined, elsewhere: "Studio", ...overrides })
  const idle = listed({})
  const waiting = listed({ session: { ...idle.session, id: "remote-1", status: "running" }, waitingOn: "Approve: npm test" })
  noteListedOutcome(idle, waiting, { kind: "approval", key: "1:waiting:a:approval:Approve: npm test" })
  noteListedOutcome(idle, waiting, { kind: "approval", key: "1:waiting:a:approval:Approve: npm test" })
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.length, 1, "one banner for one fact, however often it's listed")
  assert.deepEqual([fake.log.desktop[0]?.subtitle, fake.log.desktop[0]?.body], ["Claude Code needs your approval · mako", "Approve: npm test"])
  const working = listed({ session: { ...idle.session, id: "remote-1", status: "running" } })
  noteListedOutcome(waiting, working, undefined)
  assert.equal(notificationsStore.get().items.some((item) => asks(item.kind) && !item.seen), false, "answered on another device: the ask goes here too")
  assert.ok(fake.log.dismissedDesktop.includes("live:remote-1"), "and its banner with it")
  noteListedOutcome(working, idle, { kind: "finished", key: "1:idle:b::" })
  await fake.advance(BURST_SETTLE_MS)
  assert.deepEqual([fake.log.desktop.at(-1)?.subtitle, fake.log.desktop.at(-1)?.body], ["Claude Code finished · mako", "Finished its turn"])
  flushNotificationBursts()
  uninstall()
}

/* ------------------------------------------------------------------ */
/* Activity in another app is an outcome too                            */
/* ------------------------------------------------------------------ */

{
  reset()
  const fake = fakeEnvironment()
  fake.setFocused(false)
  const uninstall = installNotificationEnvironment(fake.env)
  threadsStore.set({
    threads: [{ harness: "claude", nativeId: "n1", path: "/ext/a.jsonl", title: "Terminal run", cwd: "/repo" }],
    externalActivity: {},
  })
  applyThreadActivity("/ext/a.jsonl", { provider: "claude", since: 10, status: "active" })
  assert.equal(notificationsStore.get().items.length, 0, "starting says nothing")
  applyThreadActivity("/ext/a.jsonl", {
    provider: "claude",
    since: 20,
    status: "needs-input",
    detail: "Allow Bash(npm test)?",
  })
  applyThreadActivity("/ext/a.jsonl", { provider: "claude", since: 20, status: "needs-input", detail: "Allow Bash(npm test)?" })
  const asked = notificationsStore.get().items.filter((item) => asks(item.kind))
  assert.equal(asked.length, 1, "one ask per registry transition")
  assert.equal(asked[0]?.subject.title, "Terminal run")
  assert.equal(asked[0]?.subject.agent, "Claude Code")
  assert.equal(asked[0]?.body, "Allow Bash(npm test)?")
  applyThreadActivity("/ext/a.jsonl", { provider: "claude", since: 30, status: "active" })
  assert.equal(
    notificationsStore.get().items.some((item) => asks(item.kind) && !item.seen),
    false,
    "answering in the terminal retires the ask"
  )
  applyThreadActivity("/ext/a.jsonl", { provider: "claude", since: 40, status: "open" })
  const ready = notificationsStore.get().items.filter((item) => item.kind === "finished")
  assert.equal(ready.length, 1, "working then open is a finished turn")
  assert.equal(ready[0]?.body, "Finished its turn")
  applyThreadActivity("/ext/a.jsonl", { provider: "claude", since: 50, status: "active" })
  applyThreadActivity("/ext/a.jsonl", null)
  assert.equal(
    notificationsStore.get().items.filter((item) => item.kind === "finished").length,
    0,
    "a process that vanished mid-turn is not an answer, and the new turn retired the old one"
  )
  flushNotificationBursts()
  uninstall()
  threadsStore.set({ threads: [], externalActivity: {} })
}

/* ------------------------------------------------------------------ */
/* The platform side: one banner per thread, retained until it reports  */
/* ------------------------------------------------------------------ */

assert.equal(badgeLabel(0), "")
assert.equal(badgeLabel(3), "3")
assert.equal(badgeLabel(140), "99+")
assert.equal(badgeLabel(-2), "")

assert.equal(parseAuthorizationReadout('{"authorization":"authorized","alert":"enabled","alertStyle":"banner"}'), "granted")
assert.equal(
  parseAuthorizationReadout('{"authorization":"authorized","alert":"enabled","alertStyle":"none"}'),
  "denied",
  "authorized with no alert style shows nothing"
)
assert.equal(parseAuthorizationReadout('{"authorization":"denied","alert":"disabled"}'), "denied")
assert.equal(parseAuthorizationReadout('{"authorization":"not-determined","alert":"not-supported","alertStyle":"banner"}'), "default")
assert.equal(parseAuthorizationReadout('{"authorization":"timeout","alert":"unknown"}'), null)
assert.equal(parseAuthorizationReadout('{"authorization":"weird","alert":"enabled"}'), null)
assert.equal(parseAuthorizationReadout("not json"), null)

// Settings says where an ask goes and why, with the one action that changes it when a setting is the reason.
{
  const on = { authorization: "authorized", alert: "enabled", alertStyle: "banner", focus: "off" } as const
  const here = noticeRouteWords({ to: "mac", why: "touched", idleSeconds: 4, banners: on })
  assert.match(here.line, /^To this Mac while you use it/)
  assert.equal(here.action, undefined)
  const off = noticeRouteWords({ to: "phone", why: "banners-off", idleSeconds: 4, banners: { ...on, authorization: "denied", alert: "disabled" } })
  assert.match(off.line, /^To your phone and the web app, even while you use this Mac: Mako's banners are off in System Settings/)
  assert.equal(off.action, "settings")
  assert.equal(noticeRouteWords({ to: "phone", why: "banners-off", banners: { ...on, alertStyle: "none" } }).action, "settings")
  assert.match(noticeRouteWords({ to: "phone", why: "banners-off", banners: { ...on, alertStyle: "none" } }).line, /alert style is None/)
  assert.equal(noticeRouteWords({ to: "phone", why: "banners-off", banners: { ...on, authorization: "not-determined" } }).action, "allow")
  assert.match(noticeRouteWords({ to: "phone", why: "focus", banners: { ...on, focus: "on" } }).line, /a Focus is on/)
  assert.match(noticeRouteWords({ to: "phone", why: "away", idleSeconds: 600 }).line, /hasn't been used for 10 minutes/)
  assert.match(noticeRouteWords({ to: "phone", why: "away", idleSeconds: 3 * 3600 }).line, /for 3 hours/)
  assert.equal(noticeRouteWords({ to: "mac-only", why: "signed-out" }).action, "sign-in")
}

{
  interface FakeHandle extends NativeNotificationHandle {
    title: string
    body: string
    closed: boolean
    fire(event: "click" | "close" | "failed" | "show"): void
  }
  const handles: FakeHandle[] = []
  const badges: Array<[number, string]> = []
  const activations: Array<{ windowId: number; id: string; subject: string }> = []
  const timers: Array<{ ms: number; run: () => void; cancelled: boolean }> = []
  let supported = true
  let signed = true
  let readout: "granted" | "denied" | "default" | null = null
  const notifier = createDesktopNotifier({
    platform: "linux",
    get signed() {
      return signed
    },
    supported: () => supported,
    create: (options) => {
      const listeners = new Map<string, () => void>()
      const handle: FakeHandle = {
        title: options.title,
        body: options.body,
        closed: false,
        show: () => {},
        close: () => {
          handle.closed = true
        },
        on: (event, listener) => {
          listeners.set(event, listener)
        },
        fire: (event) => listeners.get(event)?.(),
      }
      handles.push(handle)
      return handle
    },
    activate: (windowId, activation) => {
      activations.push({ windowId, ...activation })
    },
    setBadge: (count, label) => {
      badges.push([count, label])
    },
    authorization: async () => readout,
    schedule: (run, ms) => {
      const timer = { ms, run, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
  })
  const fireGrace = () => {
    for (const timer of timers.splice(0)) if (!timer.cancelled) timer.run()
  }

  const first = notifier.notify(7, {
    id: "n1",
    subject: "thread:/a",
    title: "Rail",
    subtitle: "Claude Code finished · mako",
    body: "Done.",
    silent: true,
  })
  assert.equal(handles[0]?.body, "Claude Code finished · mako\nDone.", "off macOS the subtitle folds into the body")
  handles[0]!.fire("show")
  assert.deepEqual(await first, { delivered: true }, "shown means delivered")

  const second = notifier.notify(7, { id: "n2", subject: "thread:/a", title: "Rail", body: "Question?", silent: true })
  assert.equal(handles[0]?.closed, true, "a new banner for the same thread replaces the old one")
  assert.equal(handles.length, 2)
  assert.equal(timers.length, 2, "an unanswered show waits on the grace timer")
  fireGrace()
  assert.deepEqual(await second, { delivered: true }, "a platform that says nothing within the grace is believed")

  handles[1]!.fire("click")
  assert.deepEqual(activations, [{ windowId: 7, id: "n2", subject: "thread:/a" }])
  notifier.dismiss("thread:/a")
  assert.equal(handles[1]?.closed, false, "a clicked banner is already released; dismiss finds nothing")

  const third = notifier.notify(7, { id: "n3", subject: "thread:/b", title: "B", body: "x", silent: false })
  notifier.dismiss("thread:/b")
  assert.equal(handles[2]?.closed, true)
  handles[2]!.fire("close")
  await third

  const refused = notifier.notify(7, { id: "n4", subject: "thread:/c", title: "C", body: "x", silent: false })
  handles[3]!.fire("failed")
  assert.deepEqual(await refused, { delivered: false, reason: "denied" }, "macOS refuses after show(); the answer waits for it")
  assert.equal(await notifier.permission(), "denied", "without a readout, the last delivery is the evidence")
  const shown = notifier.notify(7, { id: "n5", subject: "thread:/c", title: "C", body: "x", silent: false })
  handles[4]!.fire("show")
  await shown
  assert.equal(await notifier.permission(), "granted")
  readout = "default"
  assert.equal(await notifier.permission(), "default", "the helper's readout outranks delivery evidence")
  readout = null

  notifier.setBadgeCount(2)
  notifier.setBadgeCount(2)
  notifier.setBadgeCount(0)
  notifier.setBadgeCount(250)
  assert.deepEqual(badges, [[2, "2"], [0, ""], [250, "99+"]], "badge writes are deduplicated and capped")

  supported = false
  assert.deepEqual(
    await notifier.notify(7, { id: "n6", subject: "thread:/d", title: "D", body: "x", silent: false }),
    { delivered: false, reason: "unsupported" }
  )
  assert.equal(await notifier.permission(), "unsupported")
  supported = true

  notifier.dispose()
  assert.equal(handles[4]?.closed, true, "dispose closes what is still showing")
  assert.deepEqual(badges.at(-1), [0, ""])

  signed = false
  const mac = createDesktopNotifier({
    platform: "darwin",
    signed: false,
    supported: () => true,
    create: () => {
      throw new Error("must not be reached")
    },
    activate: () => {},
    setBadge: () => {},
    authorization: async () => null,
    schedule: () => () => {},
  })
  assert.deepEqual(
    await mac.notify(1, { id: "n7", subject: "thread:/e", title: "E", body: "x", silent: true }),
    { delivered: false, reason: "unsigned" },
    "an unsigned macOS checkout never reaches the platform"
  )
  assert.equal(await mac.permission(), "unsigned")
  assert.ok(timers.every((timer) => timer.cancelled), "every settled banner released its grace timer")
  assert.ok(DELIVERY_GRACE_MS > 0)
}

/* ------------------------------------------------------------------ */
/* A Thread with several Sessions                                       */
/* ------------------------------------------------------------------ */

assert.equal(notificationHeadline("finished", "Codex", ["Claude Code"]), "Codex finished · Claude Code still working")
assert.equal(notificationHeadline("failed", "Codex", ["Codex"]), "Codex failed · another Codex session still working")
assert.equal(notificationHeadline("finished", "Codex", ["Claude Code", "Claude Code"]), "Codex finished · 2 Claude Code sessions still working")
assert.equal(notificationHeadline("approval", "Codex", ["Claude Code", "Grok", "Devin"]), "Codex needs your approval · Claude Code, Grok and Devin still working")
assert.equal(notificationHeadline("finished", "Codex", []), "Codex finished")
{
  reset()
  const fake = fakeEnvironment()
  const working = new Map([["/codex", ["Claude Code"]], ["/claude", []]])
  fake.env.siblings = (target) =>
    target.kind === "thread" && working.has(target.path) ? { thread: "t1", working: working.get(target.path) ?? [] } : undefined
  const uninstall = installNotificationEnvironment(fake.env)
  fake.setFocused(false)
  noteOutcome({ kind: "finished", subject: { ...subjectFor("/codex", "Fold"), agent: "Codex" }, marker: "t1" })
  await fake.advance(BURST_SETTLE_MS)
  const first = notificationsStore.get().items[0]
  assert.equal(first?.thread, "t1")
  assert.deepEqual(first?.alongside, ["Claude Code"], "the item names the Session still working")
  assert.equal(fake.log.desktop.at(-1)?.subtitle, "Codex finished · Claude Code still working · mako")
  noteOutcome({ kind: "finished", subject: subjectFor("/claude", "Fold"), marker: "t1" })
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(notificationsStore.get().items[0]?.alongside, undefined, "the last Session to finish has nothing beside it")
  assert.equal(fake.log.desktop.at(-1)?.subtitle, "Claude Code finished · mako")
  assert.equal(unseenItems(notificationsStore.get().items).length, 2, "each Session's answer opens on its own")
  assert.deepEqual(unseenSubjects(notificationsStore.get().items), ["mako-thread:t1"], "two Sessions of one Thread count once")
  noteOutcome({ kind: "finished", subject: subjectFor("/solo"), marker: "t1" })
  assert.deepEqual(unseenSubjects(notificationsStore.get().items), ["thread:/solo", "mako-thread:t1"])
  markAllSeen()
  uninstall()
}

{
  // A wake turn that said nothing to the person (its Apex read the digest and wrote no words) is no banner; one that
  // answered in words is, as is any turn the person started.
  reset()
  const fake = fakeEnvironment()
  fake.setFocused(false)
  const uninstall = installNotificationEnvironment(fake.env)
  const wake = { id: "wake-1", createdAt: 1, text: "From your Fins", attachments: [], status: "completed" as const, digest: { notices: [] } }
  const asked = { id: "ask-1", createdAt: 1, text: "go", attachments: [], status: "completed" as const }
  syncThreadStatus(liveConversation({ revision: 20, requests: [wake], blocks: [{ type: "user", text: "From your Fins", requestId: "wake-1" }, { type: "tool", id: "w", title: "wait", status: "completed" }] }), "running")
  assert.equal(notificationsStore.get().items.length, 0, "a wake with nothing for the person says nothing")
  syncThreadStatus(liveConversation({ revision: 21, requests: [wake], blocks: [{ type: "user", text: "From your Fins", requestId: "wake-1" }, { type: "text", text: "Swipe landed; merge it?" }] }), "running")
  assert.equal(notificationsStore.get().items[0]?.body, "Swipe landed; merge it?", "a wake its Apex answered in words is said")
  syncThreadStatus(liveConversation({ revision: 22, requests: [asked], blocks: [{ type: "user", text: "go", requestId: "ask-1" }] }), "running")
  assert.ok(notificationsStore.get().items[0]?.id.endsWith(":finished:turn:22"), "the person's own turn finishing is said, words or none")
  markAllSeen()
  uninstall()
}

{
  // The rail's unread dot says what the banner says: a turn that ended with an answer for the person. An old Apex wore
  // "Answer ready to review" for days after the person stopped its turn from another device, so this window, not
  // showing it, read the stop as an answer; a wake its Apex answered with no words marked it the same way.
  reset()
  const fake = fakeEnvironment()
  fake.setFocused(false)
  const uninstall = installNotificationEnvironment(fake.env)
  const path = "/sessions/dot.jsonl"
  const dot = () => threadsStore.get().attention[path]
  const resting = (overrides: Partial<LiveAcpConversation>) => liveConversation({ key: "dot", threadPath: path, ...overrides, session: { ...liveConversation().session, id: "dot", ...overrides.session } })
  for (const lastStop of ["interrupted", "cancelled", "aborted"]) {
    syncThreadStatus(resting({ revision: 40, session: { ...liveConversation().session, lastStop } }), "running")
    assert.equal(dot(), undefined, `a turn that ended ${lastStop} is no answer to read`)
  }
  const wake = { id: "wake-dot", createdAt: 1, text: "From your Fins", attachments: [], status: "completed" as const, digest: { notices: [] } }
  syncThreadStatus(resting({ revision: 41, requests: [wake], blocks: [{ type: "user", text: "From your Fins", requestId: "wake-dot" }, { type: "tool", id: "w", title: "wait", status: "completed" }] }), "running")
  assert.equal(dot(), undefined, "a wake that said nothing to the person leaves no dot")
  syncThreadStatus(resting({ revision: 42, session: { ...liveConversation().session, lastStop: "interrupted" } }), "running", undefined, "hydrate")
  assert.equal(dot(), undefined, "nor does a stopped turn read again after a reconnect")
  assert.equal(notificationsStore.get().items.length, 0, "and none of them was said")
  syncThreadStatus(resting({ revision: 43, blocks: [{ type: "user", text: "go" }, { type: "text", text: "Merged." }] }), "running")
  const answered = dot()
  assert.equal(answered?.kind === "review" && answered.unread, true, "a turn that answered is one to read")
  assert.equal(notificationsStore.get().items.length, 1, "said once, with its dot")
  markAllSeen()
  uninstall()
}

{
  // Fins' asks on one Apex within ten seconds of each other are one announcement, each still an item of its own.
  reset()
  const fake = fakeEnvironment()
  const uninstall = installNotificationEnvironment(fake.env)
  fake.setFocused(false)
  const apex = liveSubject(liveConversation({ threadId: "mobile", threadPath: "/apex" }))
  const other = subjectFor("/other", "Billing")
  const ask = (subject: NotificationSubject, fin: string) =>
    noteOutcome({ kind: "question", subject, marker: `fin:${fin}`, detail: `${fin}: which one?`, fin })
  ask(apex, "Sheet motion")
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.at(-1)?.body, "Sheet motion: which one?", "one Fin's ask says itself")
  await fake.advance(2_000)
  ask(apex, "Push wording")
  applyThreadTitles([{ thread: "mobile", title: "Mobile polish" }])
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.at(-1)?.title, "Mobile polish")
  assert.equal(fake.log.desktop.at(-1)?.body, "2 Fins need you: Sheet motion and Push wording", "a second within the window joins the first")
  assert.ok(fake.log.dismissedDesktop.includes(apex.id), "in the place of the banner before it")
  ask(other, "Webhooks")
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.at(-1)?.body, "Webhooks: which one?", "another Apex's Fin isn't joined to it")
  await fake.advance(5_000)
  ask(apex, "Thread list swipe")
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.at(-1)?.body, "3 Fins need you: Sheet motion, Push wording and Thread list swipe")
  const items = notificationsStore.get().items.filter((item) => item.subject.id === apex.id && !item.seen)
  assert.equal(items.length, 3, "each ask is still an item, retired when it's answered")
  assert.equal(unseenSubjects(notificationsStore.get().items).length, 2, "and the badge counts Threads")
  assert.equal(openFinAskRuns(), 2, "a run is held per Apex while it's open")
  await fake.advance(FIN_ASKS_COALESCE_MS)
  ask(apex, "Haptics")
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.at(-1)?.body, "Haptics: which one?", "past the window an ask is said alone")
  assert.equal(openFinAskRuns(), 1, "the next write let the other Apex's ended run go")
  // Seen asks end a run: the next ask is news of its own.
  markSeen([apex.id])
  ask(apex, "Share sheet")
  await fake.advance(BURST_SETTLE_MS)
  assert.equal(fake.log.desktop.at(-1)?.body, "Share sheet: which one?", "after the person looked, an ask is said alone")
  // In front, the in-app toast joins them the same way, under the Apex's one toast.
  fake.setFocused(true)
  await fake.advance(1_000)
  ask(apex, "Deep links")
  assert.equal(fake.log.toasts.at(-1)?.body, "2 Fins need you: Share sheet and Deep links")
  assert.equal(fake.log.toasts.at(-1)?.subject.id, apex.id, "one toast per Apex, so it replaces the one before")
  markAllSeen()
  uninstall()
}

// Blocked banners are allowed in System Settings: at the running app's own entry, or the pane when its id isn't known.
assert.equal(bundleIdFromPlist("<dict>\n\t<key>CFBundleIdentifier</key>\n\t<string>dev.mako.app</string>\n</dict>"), "dev.mako.app")
assert.equal(bundleIdFromPlist("<dict></dict>"), null)
assert.equal(notificationSettingsLink("darwin", "dev.mako.app"), "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=dev.mako.app")
assert.equal(notificationSettingsLink("darwin", null), "x-apple.systempreferences:com.apple.Notifications-Settings.extension")
assert.equal(notificationSettingsLink("darwin", "a&b=c"), "x-apple.systempreferences:com.apple.Notifications-Settings.extension", "an id it can't trust isn't put in the link")
assert.equal(notificationSettingsLink("win32", null), "ms-settings:notifications")
assert.equal(notificationSettingsLink("linux", null), null)

reset()
prefsStore.set({ badgeCount: true })
console.log(
  "Notifications: excerpts, policy by thread visibility, burst summaries, retire on restart, hydration replays, live and external transitions, the authorization readout, where asks go, the settings link, honest delivery, one banner per thread, and Sessions of one Thread verified"
)

{
  const fake = fakeEnvironment()
  const uninstall = installNotificationEnvironment(fake.env)
  const prefs = prefsStore.get()
  prefsStore.set(allOn)
  announceAutomationInbox("finished", "foreground")
  fake.setFocused(false)
  announceAutomationInbox("finished", "foreground")
  prefsStore.set({ notifyDesktop: false })
  announceAutomationInbox("failed", "disabled")
  prefsStore.set({ notifyDesktop: true, notifyFailed: false, notifyReady: false })
  announceAutomationInbox("failed", "failure off")
  announceAutomationInbox("finished", "findings off")
  assert.equal(fake.log.desktop.length, 0)
  prefsStore.set(allOn)
  announceAutomationInbox("failed", "private marker")
  announceAutomationInbox("failed", "private marker")
  assert.equal(fake.log.desktop.length, 1)
  assert.equal(fake.log.desktop[0]?.subject, "mako:automation-inbox")
  assert.doesNotMatch(JSON.stringify(fake.log.desktop), /private marker/)
  prefsStore.set(prefs)
  uninstall()
}

{
  reset()
  const fake = fakeEnvironment()
  const uninstall = installNotificationEnvironment(fake.env)
  const byConversation = automationsStore.get().byConversation
  automationsStore.set({ byConversation: { ...byConversation, scheduled: {
    notificationDelivery: "inbox", status: "fired", at: 1, project: "user:", automation: "review",
    cause: { kind: "schedule", at: 1 }, occurrence: "one", clientKey: "automation:review:one",
    thread: { conversation: "scheduled", request: "run" },
  } } })
  const turn = liveConversation({ key: "scheduled", threadPath: "/sessions/scheduled", blocks: [{ type: "user", text: "Review", requestId: "run" }] })
  syncThreadStatus(turn, "running")
  syncThreadStatus({ ...turn, session: { ...turn.session, status: "failed", error: "Private failure" } }, "running")
  assert.equal(notificationsStore.get().items.length, 0, "no duplicate Thread notification")
  assert.equal(threadsStore.get().attention["/sessions/scheduled"], undefined)
  syncThreadStatus({ ...turn, blocks: [{ type: "user", text: "Follow up", requestId: "person" }] }, "running")
  assert.equal(notificationsStore.get().items.length, 1, "the person's later message still gets its answer")
  automationsStore.set({ byConversation })
  uninstall()
}

{
  const marked = (thread: string, id: string, notificationDelivery: "desktop" | "inbox" | "silent" = "desktop") => ({
    thread, status: null, unreadAt: null, tidy: { id, notificationDelivery },
  })
  const clear = (thread: string) => ({ thread, status: null, unreadAt: null })
  const group = new TidyNoticeGroup()
  assert.equal(group.update([marked("a", "old")]), undefined, "do not announce before hydration")
  group.hydrate([marked("a", "old")])
  assert.equal(group.update([marked("a", "old")]), undefined, "replayed mark")
  assert.equal(group.update([clear("a"), marked("b", "quiet", "silent"), marked("c", "inbox", "inbox")]), undefined)
  assert.equal(group.update([marked("a", "one"), marked("d", "two")]), "one")
  assert.equal(group.update([marked("e", "three")]), undefined, "one banner across separate updates in one pending group")
  assert.equal(group.update([clear("a"), clear("d"), clear("e")]), undefined)
  assert.equal(group.update([marked("a", "next")]), "next")
}

{
  const fake = fakeEnvironment()
  const uninstall = installNotificationEnvironment(fake.env)
  const prefs = prefsStore.get()
  prefsStore.set(allOn)
  fake.setFocused(false)
  const clear = (thread: string) => ({ thread, status: null, statusAt: null, by: null, unreadAt: null })
  const proposal = (thread: string, notificationDelivery: "desktop" | "inbox" | "silent" = "desktop") => ({
    ...clear(thread),
    tidy: { thread, id: crypto.randomUUID(), activity: 100, createdAt: 200, reason: TIDY_REASONS[0], notificationDelivery },
  })
  const quiet = proposal("a", "silent")
  const inbox = proposal("b", "inbox")
  const fresh = proposal("c")
  let snapshot = [quiet, inbox]
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: { threadMarks: async () => snapshot } } })
  const startup = loadThreadMarks()
  applyThreadMarks([quiet, inbox, fresh])
  await startup
  assert.equal(fake.log.desktop.length, 1, "a new owner report during the initial snapshot still announces")
  assert.deepEqual(Object.values(threadMarksStore.get().byThread).flatMap(mark => mark.tidy && inTidyInbox(mark.tidy) ? [mark.thread] : []), ["b", "c"])
  openSubjectId(fake.log.desktop[0]!.subject)
  assert.equal(inboxViewStore.get().open, true)
  snapshot = [fresh]
  const reconnect = loadThreadMarks()
  applyThreadMarks([fresh, proposal("d")])
  await reconnect
  assert.equal(fake.log.desktop.length, 1, "an open group survives reconnect")
  applyThreadMarks([clear("c"), clear("d"), quiet, inbox])
  assert.equal(fake.log.desktop.length, 1)
  snapshot = [quiet, inbox]
  const reading = loadThreadMarks()
  applyThreadMarks([proposal("c")])
  await reading
  assert.equal(fake.log.desktop.length, 2, "fresh activity after dismissal during reconnect")
  snapshot = [proposal("e")]
  const refresh = loadThreadMarks()
  applyThreadMarks([clear("e")])
  applyThreadMarks([proposal("e")])
  await refresh
  assert.equal(fake.log.desktop.length, 3, "the last dismissal closes the group even during a read")
  Reflect.deleteProperty(globalThis, "window")
  prefsStore.set(prefs)
  uninstall()
}
