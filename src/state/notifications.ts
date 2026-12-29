import { inboxView } from "@/state/inbox-view"
import { toast } from "sonner"
import { getMako, hasBridge } from "@/lib/bridge"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import type { NotificationDelivery, NotificationPermission } from "@/lib/types"
import { excerpt, notificationHeadline, type NotificationKind } from "@/lib/notification-text"
import { ATTENTION_SUMMARY_FROM, asks, attentionLine, attentionSummary } from "@mako/host/contracts/notifications"
import type { NoticeRoute } from "@mako/host/contracts/notice-route"
import { workspaceName } from "@/lib/format"
import { finsWord } from "@mako/host/contracts/agents"
import { notificationTitle, type NotificationName } from "@/state/notification-title"
import { playFeedback } from "@/state/feedback"
import { prefsStore, type Prefs } from "@/state/prefs"
import { createHook, createStore } from "@/state/store"

/**
 * The attention centre: what happened while you were not looking.
 *
 * Every provider's outcomes arrive here as one of the kinds every surface
 * shares (`@mako/host/contracts/notifications`): it needs you, asks a
 * question, waits for an approval, failed, or finished — keyed by the thread
 * they are about, and worded as the web app's notices are. The centre decides, per outcome, whether you already saw it and
 * which channel reaches you: a cue when the thread is in front of you, an
 * in-app card when Mako is in front but the thread is not, a desktop banner
 * when Mako is not. The unseen items are the badge on the app icon and the
 * "2 threads need you" pill in the titlebar; opening the thread clears them.
 *
 * Rules that keep this quiet:
 *
 * - Outcomes are transitions, never states. A permission carries its id, a
 *   turn its end; the same fact twice is one item.
 * - A thread that starts working again retires its unseen items: the reply
 *   you did not read is the one you just answered.
 * - Hydration replays are recorded, never announced. A reconnect must not
 *   re-ring every banner you already lived through.
 * - Banners in a burst are one banner. Four threads finishing together are
 *   one fact with four names.
 * - Everything counts threads, not events.
 */
export type NotificationTarget =
  | { kind: "thread"; path: string }
  | { kind: "live"; key: string }
  | { kind: "tab"; id: string }

export interface NotificationSubject {
  /** `thread:<path>`, `live:<key>`, or `tab:<id>`. */
  id: string
  target: NotificationTarget
  title: string
  name?: NotificationName
  /** The provider's display name. */
  agent: string
  workspace?: string
}

export interface AttentionOutcome {
  kind: NotificationKind
  subject: NotificationSubject
  /** What makes this outcome distinct from the last: a permission id, a turn end. */
  marker: string
  /** The reply, the question, or the error, in markdown; excerpted here. */
  detail?: string
  /** Record without announcing: a replay of state the user already lived through. */
  quiet?: boolean
  /** A Fin's ask, said on its Apex: the Fin's name. Asks of one Apex's Fins close together are announced as one. */
  fin?: string
}

export interface NotificationItem {
  id: string
  kind: NotificationKind
  subject: NotificationSubject
  body: string
  at: number
  seen: boolean
  /** The Mako Thread the subject's Session belongs to; its Sessions count once. */
  thread?: string
  /** The Thread's other Sessions still working when this landed, by agent name. */
  alongside?: readonly string[]
}

/** A subject's place in a Mako Thread, read when its outcome lands. */
export interface NotificationSiblings {
  thread: string
  working: readonly string[]
}

export interface NotificationsState {
  /** Newest first, bounded. */
  items: NotificationItem[]
  permission: NotificationPermission
  /** Where an ask goes from this Mac now, and why (`mako:notice-route`); null where the host never says. */
  route: NoticeRoute | null
  /** This window has keyboard focus and is visible. */
  focused: boolean
}

export type NotificationChannel = "cue" | "toast" | "desktop"

export interface DeliveryDecision {
  seen: boolean
  channels: NotificationChannel[]
}

export const NOTIFICATION_LIMIT = 200
/** How long a burst of desktop banners waits to become one. */
export const BURST_SETTLE_MS = 600
/** From this many banners in a burst they collapse into a summary, as the account's notices do. */
export const BURST_SUMMARY_FROM = ATTENTION_SUMMARY_FROM
export const SUMMARY_SUBJECT = "mako:summary"
/** Fins' asks on one Apex within this long of the last are one announcement: "Mobile polish · 3 Fins need you". */
export const FIN_ASKS_COALESCE_MS = 10_000

export function subjectId(target: NotificationTarget): string {
  switch (target.kind) {
    case "thread":
      return `thread:${target.path}`
    case "live":
      return `live:${target.key}`
    case "tab":
      return `tab:${target.id}`
  }
}

export const notificationsStore = createStore<NotificationsState>({
  items: [],
  permission: "default",
  route: null,
  focused: true,
})
export const useNotifications = createHook(notificationsStore)

/**
 * Distinct threads with something unseen — what the badge counts. Two
 * Sessions of one Mako Thread finishing are one Thread with news.
 */
export function unseenSubjects(items: readonly NotificationItem[]): string[] {
  const subjects: string[] = []
  for (const item of items) {
    const id = item.thread ? `mako-thread:${item.thread}` : item.subject.id
    if (!item.seen && !subjects.includes(id)) subjects.push(id)
  }
  return subjects
}

/** Newest unseen item per thread, most urgent first: asks, failures, answers. */
export function unseenItems(items: readonly NotificationItem[]): NotificationItem[] {
  const latest = new Map<string, NotificationItem>()
  for (const item of items)
    if (!item.seen && !latest.has(item.subject.id)) latest.set(item.subject.id, item)
  const rank = { approval: 0, question: 0, "needs-you": 0, failed: 1, finished: 2 } satisfies Record<NotificationKind, number>
  return [...latest.values()].sort(
    (left, right) => rank[left.kind] - rank[right.kind] || right.at - left.at
  )
}

type NotifyPrefs = Pick<Prefs, "notifyDesktop" | "notifyReady" | "notifyAsk" | "notifyFailed">

function kindEnabled(prefs: NotifyPrefs, kind: NotificationKind): boolean {
  if (asks(kind)) return prefs.notifyAsk
  return kind === "finished" ? prefs.notifyReady : prefs.notifyFailed
}

/**
 * The policy, as a pure function. `visible` is the thread on screen; `focused`
 * is the window in front. Both true means you watched it happen. A failure is
 * never toasted here: the run's own error toast already says what broke.
 */
export function decideDelivery(input: {
  kind: NotificationKind
  visible: boolean
  focused: boolean
  quiet: boolean
  prefs: NotifyPrefs
}): DeliveryDecision {
  const watched = input.visible && input.focused
  if (input.quiet) return { seen: watched, channels: [] }
  if (!kindEnabled(input.prefs, input.kind)) {
    return { seen: watched, channels: watched && input.kind !== "failed" ? ["cue"] : [] }
  }
  if (watched) return { seen: true, channels: input.kind === "failed" ? [] : ["cue"] }
  if (input.focused) {
    return { seen: false, channels: input.kind === "failed" ? [] : ["toast", "cue"] }
  }
  if (input.prefs.notifyDesktop) return { seen: false, channels: ["desktop"] }
  return { seen: false, channels: input.kind === "failed" ? [] : ["toast"] }
}

/* ------------------------------------------------------------------ */
/* Environment: what is on screen, and what the platform offers         */
/* ------------------------------------------------------------------ */

export interface NotificationEnvironment {
  /** Subject ids the user can see right now, on the conversation stage. */
  visibleSubjects(): ReadonlySet<string>
  focused(): boolean
  now(): number
  cue(): void
  toast(item: NotificationItem, open: () => void): void
  dismissToast(subjectId: string): void
  desktop(notification: {
    id: string
    subject: string
    title: string
    subtitle: string
    body: string
  }): Promise<boolean>
  dismissDesktop(subject: string): void
  badge(count: number): void
  schedule(run: () => void, ms: number): () => void
  open(subject: NotificationSubject): void
  /** Previews and side windows observe; only the desk announces. */
  announces(): boolean
  /** The subject's Mako Thread and its other Sessions still working. */
  siblings?(target: NotificationTarget): NotificationSiblings | undefined
}

let environment: NotificationEnvironment | null = null

/** Bind a platform; tests bind a fake one. Returns the unbind. */
export function installNotificationEnvironment(next: NotificationEnvironment): () => void {
  environment = next
  syncBadge()
  return () => {
    if (environment === next) environment = null
  }
}

/* ------------------------------------------------------------------ */
/* Outcomes in                                                          */
/* ------------------------------------------------------------------ */

interface PendingBanner {
  item: NotificationItem
}
let burst: PendingBanner[] = []
let cancelBurst: (() => void) | null = null
/** Each Apex's run of Fins' asks announced, by subject: when the last came and the Fins it named. */
const finAskRuns = new Map<string, { at: number; fins: string[] }>()

/** How many Apexes' runs of Fins' asks are held: only those still open, for tests. */
export function openFinAskRuns(): number {
  return finAskRuns.size
}

/** "3 Fins need you: Sheet motion, Push wording and Thread list swipe": what one announcement of a run says. */
export function finAsksLine(fins: readonly string[]): string {
  const names = fins.length > 1 ? `${fins.slice(0, -1).join(", ")} and ${fins.at(-1)}` : (fins[0] ?? "")
  return `${finsWord(fins.length)} need you: ${names}`
}

/**
 * What a Fin's ask announces: alone, itself; within `FIN_ASKS_COALESCE_MS` of an earlier one of its Apex's that's
 * still unseen, the run so far, under the Apex's name, in the place of the one before (a toast and a banner are the
 * Apex's, by its subject). The asks stay items of their own, each retired when it's answered.
 */
function finAskAnnouncement(item: NotificationItem, fin: string, now: number, state: NotificationsState): NotificationItem {
  const run = finAskRuns.get(item.subject.id)
  const open = run && now - run.at < FIN_ASKS_COALESCE_MS && state.items.some((each) => !each.seen && each.subject.id === item.subject.id && asks(each.kind))
  const fins = open ? [...run.fins.filter((name) => name !== fin), fin] : [fin]
  // A run past its window can't be joined again, so each write lets the ended ones go: the map holds only runs open now.
  for (const [subject, each] of finAskRuns) if (now - each.at >= FIN_ASKS_COALESCE_MS) finAskRuns.delete(subject)
  finAskRuns.set(item.subject.id, { at: now, fins })
  if (fins.length < 2) return item
  return { ...item, kind: "needs-you", body: finAsksLine(fins), alongside: undefined }
}

/** The id of the notice an outcome makes: by it an ask's notice is taken back (`retireNotice`). */
export function noticeId(subject: Pick<NotificationSubject, "id">, kind: NotificationKind, marker: string): string {
  return `${subject.id}:${kind}:${marker}`
}

export function noteOutcome(outcome: AttentionOutcome): NotificationItem | null {
  const env = environment
  const id = noticeId(outcome.subject, outcome.kind, outcome.marker)
  const state = notificationsStore.get()
  if (state.items.some((item) => item.id === id)) return null
  const prefs = prefsStore.get()
  const decision = decideDelivery({
    kind: outcome.kind,
    visible: env?.visibleSubjects().has(outcome.subject.id) ?? false,
    focused: env?.focused() ?? state.focused,
    quiet: outcome.quiet === true || !env?.announces(),
    prefs,
  })
  const body = attentionLine(outcome.kind, outcome.detail ? excerpt(outcome.detail) : undefined)
  const siblings = env?.siblings?.(outcome.subject.target)
  const item = namedItem({
    id,
    kind: outcome.kind,
    subject: outcome.subject,
    body,
    at: env?.now() ?? Date.now(),
    seen: decision.seen,
    ...(siblings && { thread: siblings.thread }),
  })
  if (siblings?.working.length) item.alongside = siblings.working
  // One item per thread and kind on the unseen list; an older unseen item of
  // the same kind is superseded, not stacked. Not an ask: each one open is its
  // own until it's answered (`retireNotice`), however many wait on one thread.
  const kept = state.items.filter(
    (existing) =>
      existing.seen || existing.subject.id !== item.subject.id || existing.kind !== item.kind || asks(item.kind)
  )
  notificationsStore.set({ items: [item, ...kept].slice(0, NOTIFICATION_LIMIT) })
  if (!env) return item
  const announces = decision.channels.some((channel) => channel !== "cue")
  const said = outcome.fin && announces ? finAskAnnouncement(item, outcome.fin, item.at, state) : item
  for (const channel of decision.channels) {
    if (channel === "cue") env.cue()
    else if (channel === "toast") env.toast(said, () => openItem(item))
    else {
      if (said !== item) env.dismissDesktop(item.subject.id)
      queueBanner(said)
    }
  }
  return item
}

function queueBanner(item: NotificationItem) {
  const env = environment
  if (!env) return
  burst = [...burst.filter((pending) => pending.item.subject.id !== item.subject.id), { item }]
  cancelBurst?.()
  cancelBurst = env.schedule(flushBanners, BURST_SETTLE_MS)
}

function namedItem(item: NotificationItem): NotificationItem {
  const title = notificationTitle(item.subject, item.thread)
  return title === item.subject.title ? item : { ...item, subject: { ...item.subject, title } }
}

function flushBanners() {
  const env = environment
  cancelBurst = null
  const pending = burst.map(({ item }) => ({ item: namedItem(item) }))
  burst = []
  if (!env || pending.length === 0) return
  if (pending.length >= BURST_SUMMARY_FROM) {
    const summary = attentionSummary(
      pending.map(({ item }) => ({ kind: item.kind, title: item.subject.title }))
    )
    void env
      .desktop({
        id: `${SUMMARY_SUBJECT}:${pending[0]!.item.at}`,
        subject: SUMMARY_SUBJECT,
        title: summary.title,
        subtitle: "Mako",
        body: summary.body,
      })
      .then((delivered) => {
        if (!delivered) for (const { item } of pending) env.toast(namedItem(item), () => openItem(item))
      })
    return
  }
  for (const { item } of pending) {
    void env
      .desktop({
        id: item.id,
        subject: item.subject.id,
        title: item.subject.title,
        subtitle: [headline(item), item.subject.workspace]
          .filter(Boolean)
          .join(" · "),
        body: item.body,
      })
      .then((delivered) => {
        if (!delivered && item.kind !== "failed") env.toast(namedItem(item), () => openItem(item))
      })
  }
}

/** Flush a pending burst now; tests and shutdown use it. */
export function flushNotificationBursts(): void {
  cancelBurst?.()
  flushBanners()
}

/**
 * A thread started working again, or closed: what it said that's past (a turn finished, a failure) is stale, and its
 * banners go with it. An ask stays: it's taken back by its own id once it's answered (`retireNotice`), since a thread at
 * work can still wait on the person, and several asks of one thread (its own, its Fins') each wait on their own answer.
 */
export function retireSubject(id: string): void {
  const env = environment
  const state = notificationsStore.get()
  const stale = (item: NotificationItem) => item.subject.id === id && !item.seen && !asks(item.kind)
  if (!state.items.some(stale)) return
  notificationsStore.set({ items: state.items.filter((item) => !stale(item)) })
  burst = burst.filter((pending) => !stale(pending.item))
  if (state.items.some((item) => item.subject.id === id && !item.seen && !stale(item))) return
  env?.dismissToast(id)
  env?.dismissDesktop(id)
}

/**
 * One notification taken back by its own id (`noteOutcome` makes it from its subject, kind and marker), unseen only:
 * what else waits on its subject stays. Its toast and desktop notice go when nothing unseen is left there.
 */
export function retireNotice(id: string): void {
  const env = environment
  const state = notificationsStore.get()
  const retired = state.items.find((item) => item.id === id && !item.seen)
  if (!retired) return
  notificationsStore.set({ items: state.items.filter((item) => item !== retired) })
  burst = burst.filter((pending) => pending.item.id !== id)
  if (state.items.some((item) => item !== retired && item.subject.id === retired.subject.id && !item.seen)) return
  env?.dismissToast(retired.subject.id)
  env?.dismissDesktop(retired.subject.id)
}

/** The same outstanding notice, now opened on a member that still waits. No new announcement or disposition. */
export function retargetNotice(id: string, subject: NotificationSubject): void {
  const siblings = environment?.siblings?.(subject.target)
  notificationsStore.set({ items: notificationsStore.get().items.map(item => {
    if (item.id !== id) return item
    const kept = { ...item }
    delete kept.thread
    delete kept.alongside
    return { ...kept, subject, ...(siblings && { thread: siblings.thread, alongside: siblings.working }) }
  }) })
}

/* ------------------------------------------------------------------ */
/* Seen                                                                 */
/* ------------------------------------------------------------------ */

export function markSeen(ids: Iterable<string>): void {
  const env = environment
  const wanted = new Set(ids)
  if (wanted.size === 0) return
  const state = notificationsStore.get()
  if (!state.items.some((item) => !item.seen && wanted.has(item.subject.id))) return
  notificationsStore.set({
    items: state.items.map((item) =>
      !item.seen && wanted.has(item.subject.id) ? { ...item, seen: true } : item
    ),
  })
  burst = burst.filter((pending) => !wanted.has(pending.item.subject.id))
  for (const id of wanted) {
    env?.dismissToast(id)
    env?.dismissDesktop(id)
  }
}

export function markAllSeen(): void {
  markSeen(notificationsStore.get().items.map((item) => item.subject.id))
  environment?.dismissDesktop(SUMMARY_SUBJECT)
}

/** What is on screen while the window is in front has been seen. */
export function reconcileVisible(): void {
  const env = environment
  if (!env || !env.focused()) return
  markSeen(env.visibleSubjects())
}

export function openItem(item: NotificationItem): void {
  const current = notificationsStore.get().items.find(entry => entry.id === item.id) ?? item
  markSeen([current.subject.id])
  environment?.open(current.subject)
}

/**
 * A notification's subject, opened as its card is: from a desktop banner's click or a `mako:` link. A link can name a
 * conversation this window holds no notice of, which opens all the same (once it's listed).
 */
export function openSubjectId(id: string): void {
  if (id === AUTOMATION_INBOX) return inboxView.open()
  const item = notificationsStore.get().items.find((entry) => entry.subject.id === id)
  if (item) openItem(item)
  else if (id.startsWith("live:")) environment?.open({ id, target: { kind: "live", key: id.slice("live:".length) }, title: "", agent: "" })
}

/* ------------------------------------------------------------------ */
/* Badge                                                                */
/* ------------------------------------------------------------------ */

let lastBadge = -1

export function syncBadge(): void {
  const env = environment
  if (!env) return
  const count = prefsStore.get().badgeCount
    ? unseenSubjects(notificationsStore.get().items).length
    : 0
  if (count === lastBadge) return
  lastBadge = count
  env.badge(count)
}

notificationsStore.subscribe(syncBadge)
prefsStore.subscribe(syncBadge)

/* ------------------------------------------------------------------ */
/* The desk environment                                                 */
/* ------------------------------------------------------------------ */

/** The subjects of a live conversation: its key, and its thread once bound. */
export function liveSubjectIds(key: string, threadPath?: string): string[] {
  const ids = [subjectId({ kind: "live", key })]
  if (threadPath) ids.push(subjectId({ kind: "thread", path: threadPath }))
  return ids
}

function deskVisibleSubjects(): ReadonlySet<string> {
  const ids = new Set<string>()
  const acp = acpStateReader?.()
  if (acp?.activeKey) {
    const conversation = acp.conversations[acp.activeKey]
    for (const id of liveSubjectIds(acp.activeKey, conversation?.threadPath)) ids.add(id)
  }
  const viewing = threadsReader?.()
  if (viewing) ids.add(subjectId({ kind: "thread", path: viewing }))
  if (ids.size === 0) {
    const tab = tabsReader?.()
    if (tab) ids.add(subjectId({ kind: "tab", id: tab }))
  }
  return ids
}

type AcpReader = () => { activeKey: string | null; conversations: Record<string, { threadPath?: string }> }
let acpStateReader: AcpReader | null = null
let threadsReader: (() => string | null) | null = null
let tabsReader: (() => string | null) | null = null
let siblingsReader: ((target: NotificationTarget) => NotificationSiblings | undefined) | null = null

/**
 * Tell the centre how to read what is on screen. Kept as readers rather than
 * imports: the stores that own the stage import this module, and a cycle
 * through `session.ts` is the kind that loads in one order and fails in
 * another.
 */
export function bindStageReaders(readers: {
  acp: AcpReader
  viewingPath: () => string | null
  activeTab: () => string | null
  siblings?: (target: NotificationTarget) => NotificationSiblings | undefined
}): void {
  acpStateReader = readers.acp
  threadsReader = readers.viewingPath
  tabsReader = readers.activeTab
  siblingsReader = readers.siblings ?? null
}

function headline(item: NotificationItem): string {
  return notificationHeadline(item.kind, item.subject.agent, item.alongside)
}

/**
 * The renderer's environment: sonner for toasts, the audio cue, and the
 * client's bridge for banners and the badge. Preview windows record but
 * never announce: one desk, one set of banners.
 */
export function deskNotificationEnvironment(options: {
  announces: boolean
  open: (subject: NotificationSubject) => void
  /**
   * The in-app card, supplied by the component layer because this module is
   * React-free. Without one (node, tests) the announcement is sonner's plain
   * text toast with the same identity, so `dismissToast` still finds it.
   */
  toast?: (item: NotificationItem, open: () => void) => void
}): NotificationEnvironment {
  return {
    visibleSubjects: deskVisibleSubjects,
    focused: () => {
      // Absent under node, where the state tests run this environment.
      const page: Document | undefined = globalThis.document
      return page ? page.visibilityState === "visible" && page.hasFocus() : true
    },
    now: () => Date.now(),
    cue: () => playFeedback("complete"),
    toast:
      options.toast ??
      ((item, open) => {
        toast(item.subject.title, {
          id: item.subject.id,
          description: `${headline(item)} · ${item.body}`,
          duration: ACTION_TOAST_MS,
          action: { label: "Open", onClick: open },
        })
      }),
    dismissToast: (id) => toast.dismiss(id),
    desktop: async (notification) => {
      if (!hasBridge()) return false
      try {
        const result = await getMako().notify({
          ...notification,
          silent: !prefsStore.get().soundEnabled,
        })
        if (!result.delivered && (result.reason === "denied" || result.reason === "unsigned"))
          notificationsStore.set({ permission: result.reason })
        return result.delivered
      } catch {
        return false
      }
    },
    dismissDesktop: (subject) => {
      if (hasBridge()) void getMako().dismissNotification(subject).catch(() => {})
    },
    badge: (count) => {
      if (hasBridge()) void getMako().setBadgeCount(count).catch(() => {})
    },
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    },
    open: options.open,
    announces: () => options.announces,
    siblings: (target) => siblingsReader?.(target),
  }
}

/** Refresh the platform's permission readout; Settings shows it. */
export async function refreshNotificationPermission(): Promise<NotificationPermission> {
  if (!hasBridge()) {
    notificationsStore.set({ permission: "unsupported" })
    return "unsupported"
  }
  const permission = await getMako()
    .notificationPermission()
    .catch((): NotificationPermission => "unsupported")
  notificationsStore.set({ permission })
  return permission
}

/** Re-read where an ask goes from this Mac; a host that can't say (a fixture desk, a browser's) leaves it unsaid. */
export async function refreshNoticeRoute(): Promise<NoticeRoute | null> {
  const route = hasBridge() ? await getMako().noticeRoute().catch(() => null) : null
  notificationsStore.set({ route })
  return route
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!hasBridge()) return "unsupported"
  const permission = await getMako()
    .requestNotificationPermission()
    .catch((): NotificationPermission => "unsupported")
  notificationsStore.set({ permission })
  return permission
}

const AUTOMATION_INBOX = "mako:automation-inbox"
const announcedAutomations = new Set<string>()

/** Run details stay on the desk. A banner can only open Inbox, even after the window reloads. */
export function announceAutomationInbox(kind: "failed" | "finished", marker: string): void {
  const env = environment
  if (!env?.announces() || announcedAutomations.has(marker)) return
  announcedAutomations.add(marker)
  if (announcedAutomations.size > NOTIFICATION_LIMIT) announcedAutomations.delete(announcedAutomations.values().next().value!)
  const decision = decideDelivery({ kind, visible: false, focused: env.focused(), quiet: false, prefs: prefsStore.get() })
  if (!decision.channels.includes("desktop")) return
  void env.desktop({
    id: crypto.randomUUID(),
    subject: AUTOMATION_INBOX,
    title: kind === "failed" ? "An automation failed" : "An automation needs review",
    subtitle: "",
    body: "Open Inbox to review it.",
  })
}

/** The subject a test banner goes under: nothing opens from it, and the next test replaces it. */
export const TEST_SUBJECT = "mako:test"

/**
 * A banner now, whatever is in front, so the person sees what one looks like and that it arrives. One the system
 * refused says so where Settings reads it (the permission), with the way to allow it beside.
 */
export async function sendTestBanner(): Promise<NotificationDelivery> {
  if (!hasBridge()) return { delivered: false, reason: "unsupported" }
  const result = await getMako()
    .notify({ id: `${TEST_SUBJECT}:${Date.now()}`, subject: TEST_SUBJECT, title: "Mako", body: "Banners from Mako look like this.", silent: !prefsStore.get().soundEnabled })
    .catch((): NotificationDelivery => ({ delivered: false, reason: "failed" }))
  if (result.delivered) {
    if (notificationsStore.get().permission === "denied") notificationsStore.set({ permission: "granted" })
  } else if (result.reason === "denied" || result.reason === "unsigned") notificationsStore.set({ permission: result.reason })
  return result
}

/** System Settings at Mako's notifications; false where there is none to open (a browser's page). */
export async function openNotificationSettings(): Promise<boolean> {
  if (!hasBridge()) return false
  return getMako().openNotificationSettings().catch(() => false)
}

/** Label a subject's workspace the way the rail does. */
export function subjectWorkspace(cwd?: string): string | undefined {
  return cwd ? workspaceName(cwd) : undefined
}
