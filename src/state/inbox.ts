import { useEffect, useRef, useSyncExternalStore } from "react"
import { usageLimitWait } from "@/state/usage-limit-wait"
import { finDefaultsStore } from "@/state/fin-defaults"
import { resetWords } from "@mako/host/contracts/account-usage"
import type { RunOut } from "@mako/host/contracts/fin-tuning"
import { threadName } from "@mako/host/contracts/thread-names"
import { finsWord } from "@mako/host/contracts/agents"
import { askWords } from "@mako/host/contracts/children"
import { agentAskLine, type AgentAsk } from "@mako/host/contracts/agent-asks"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import type { LivePermissionRequest, ThreadRef } from "@/lib/types"
import { harnessLabel } from "@/lib/harness-label"
import { acp } from "@/state/acp"
import { selectAcpPresence } from "@/state/acp-presence"
import { acpStore, agentAccess, rosterConversation, type AcpConversation, type AcpState, type LiveAcpConversation } from "@/state/acp-state"
import { openFinInApex, threadChildren } from "@/state/apex-fins"
import { answerLiveApproval } from "@/state/live-approvals"
import { hydrateLive } from "@/state/live-recovery"
import { threads } from "@/state/threads"
import { openConversation } from "@/state/window-open"
import { windowRoutesStore } from "@/state/window-routes"
import { personAsks, type PersonAsk } from "@/state/fin-asks"
import { inboxView } from "@/state/inbox-view"
import { useApexPlanAsks, type PlanAsk } from "@/state/apexes"
import type { ThreadsState } from "@/state/thread-state"
import { threadStatus } from "@/state/thread-status"
import { refsByPath, threadsStore } from "@/state/thread-store"
import { prefsStore, type Prefs } from "@/state/prefs"
import { threadTitle, threadTitlesStore, type ThreadTitlesState } from "@/state/thread-titles"
import { allAsks, setupAskWords, setupStore } from "@/state/setup"
import { deviceAskLine, deviceTrust, deviceTrustStore } from "@/state/device-trust"
import type { DeviceCallAskView, DeviceGrantAskView } from "@mako/host/contracts/device-trust"
import { openProjectSettings } from "@/state/project-settings"
import type { SetupAsk } from "@mako/host/contracts/setup"

export { inboxView, inboxViewStore, useInboxView } from "@/state/inbox-view"

/**
 * The Inbox: everything waiting on the person, across every Thread and Fin,
 * read from the records the marks read (a live conversation's approval, a Fin
 * blocked on the person in its Apex's roster, a Thread's attention), never a
 * list of its own. Answering an item is the same call the Agents panel, the
 * dock and the Thread make, so the answer leaves every surface at once.
 *
 * Built for the hot path: each conversation's and each roster's items are
 * kept by the identity of the record they come from, so a token streaming in
 * one Thread recomputes in a few lookups and hands back the same items, and a
 * reader comparing them repaints nothing.
 */

/** Where an Apex's Fin sits, for the crumb "Mobile polish › Sheet motion on iPad". */
export interface InboxApex {
  thread: string
  title: string
  /** The Apex's conversation in this window, whose host hears its Fins' answers. */
  conversation: string
}

/** A Fin asking the person, from its Apex's roster (`personAsks`). */
export interface FinInboxItem {
  kind: "fin"
  key: string
  title: string
  harness: string
  question: string
  since: number
  apex: InboxApex
  ask: PersonAsk
  agent: NativeAgent
}

/** A Thread's own approval or question, held by its live conversation here. */
export interface ApprovalInboxItem {
  kind: "approval"
  key: string
  title: string
  harness: string
  question: string
  since: number
  conversation: string
  permission: LivePermissionRequest
  /** Answerable from a button: not a question form, a sign-in, or an ask whose process has gone. */
  answerable: boolean
  apex?: Omit<InboxApex, "conversation">
}

/** Something waits on the person that only its Thread can answer: another device's, another app's, a sign-out. */
export interface WaitingInboxItem {
  kind: "waiting"
  key: string
  title: string
  harness: string
  question: string
  since: number
  open: InboxTarget
}

/** What a Thread's agent asked through Mako's tools (`AgentAsk`), kept in its conversation and answered as its card is. */
export interface AgentAskInboxItem {
  kind: "agent-ask"
  key: string
  title: string
  harness: string
  question: string
  since: number
  conversation: string
  ask: AgentAsk
}

/** An agent's ask for something its place lacks, from the project's Setup (`setup.ts`), answered the same as there. */
export interface SetupInboxItem {
  kind: "setup"
  key: string
  title: string
  harness: string
  question: string
  since: number
  folder: string
  ask: SetupAsk
  /** Its page was built away from its Mac (`SetupView.away`): only a no can be said here. */
  away: boolean
}

/** A call from a Thread elsewhere, below full access, waiting for the person to allow it on this device (`DeviceTrustHost.approve`). */
export interface DeviceInboxItem {
  kind: "device"
  key: string
  title: string
  harness: string
  question: string
  since: number
  ask: DeviceGrantAskView & { call: DeviceCallAskView }
}

export type InboxAsk = FinInboxItem | ApprovalInboxItem | AgentAskInboxItem | WaitingInboxItem | SetupInboxItem | DeviceInboxItem

/** An answer not yet read, or a failure: opening its Thread is reading it. */
export interface ReadInboxItem {
  kind: "review" | "failed"
  key: string
  title: string
  harness: string
  detail?: string
  at: number
  open: InboxTarget
}

export type InboxTarget = { kind: "conversation"; key: string } | { kind: "ref"; ref: ThreadRef }

export interface InboxModel {
  asks: readonly InboxAsk[]
  toRead: readonly ReadInboxItem[]
}

/** "To read" is news, not an archive: the newest this many. */
export const TO_READ_LIMIT = 40

const NONE: readonly never[] = []

/** Settings › Models' choice when a plan runs out; unread, the default, Ask me. */
function runOutChoice(): RunOut {
  return finDefaultsStore.get().reading?.onRunOut ?? "ask"
}

function liveTitle(conversation: AcpConversation): string {
  return threadName(threadTitle(conversation.threadId, conversation.threadPath) ?? conversation.threadTitle, { harness: conversation.harness, title: conversation.title ?? (conversation.kind === "live" ? conversation.session.title : undefined) }, harnessLabel)
}

function refTitle(ref: ThreadRef): string {
  return threadName(threadTitle(ref.threadId, ref.path), ref, harnessLabel)
}

const approvals = new WeakMap<LivePermissionRequest, ApprovalInboxItem>()

/** An agent's ask's row in the Inbox, so its Thread's card can open the Inbox on it. */
export function agentAskInboxKey(conversation: string, ask: string): string {
  return `agent-ask:${conversation}:${ask}`
}

const agentAskItems = new WeakMap<AgentAsk, AgentAskInboxItem>()

function agentAskItem(conversation: LiveAcpConversation, ask: AgentAsk): AgentAskInboxItem {
  const held = agentAskItems.get(ask)
  const title = liveTitle(conversation)
  if (held?.title === title) return held
  const item: AgentAskInboxItem = { kind: "agent-ask", key: agentAskInboxKey(conversation.key, ask.id), title, harness: conversation.harness, question: agentAskLine(ask.want), since: ask.at, conversation: conversation.key, ask }
  agentAskItems.set(ask, item)
  return item
}

function approvalOf(conversation: LiveAcpConversation, permission: LivePermissionRequest, apex: ApprovalInboxItem["apex"]): ApprovalInboxItem {
  const held = approvals.get(permission)
  const title = liveTitle(conversation)
  if (held && held.title === title && held.apex?.thread === apex?.thread && held.apex?.title === apex?.title) return held
  const item: ApprovalInboxItem = {
    kind: "approval",
    key: `approval:${conversation.key}:${permission.id}`,
    title,
    harness: conversation.harness,
    question: permission.title,
    since: conversation.updatedAt,
    conversation: conversation.key,
    permission,
    answerable: !permission.questions && !permission.gone && permission.kind !== "authentication" && permission.options.length > 0,
    ...(apex && { apex }),
  }
  approvals.set(permission, item)
  return item
}

const finItems = new WeakMap<readonly NativeAgent[], { apex: InboxApex; items: readonly FinInboxItem[] }>()

function finItemsOf(children: readonly NativeAgent[], apex: InboxApex): readonly FinInboxItem[] {
  const held = finItems.get(children)
  if (held && held.apex.conversation === apex.conversation && held.apex.title === apex.title) return held.items
  const byFin = new Map(children.map((agent) => [agent.child?.thread, agent]))
  const items = personAsks(children).map((ask): FinInboxItem => {
    const agent = byFin.get(ask.fin)!
    return {
      kind: "fin",
      key: `fin:${ask.fin}:${ask.ask.id}`,
      title: ask.title,
      harness: ask.harness,
      question: askWords(ask),
      since: agent.observedAt ?? agent.startedAt ?? 0,
      apex,
      ask,
      agent,
    }
  })
  finItems.set(children, { apex, items })
  return items
}

type Inputs = [AcpState["conversations"], ThreadRef[], ThreadsState["attention"], ThreadsState["externalActivity"], ThreadsState["working"], SetupStateOf["byFolder"], DeviceAsks, ThreadTitlesState["byThread"], Prefs["titleOverrides"]]
type SetupStateOf = ReturnType<typeof setupStore.get>
type DeviceAsks = readonly DeviceGrantAskView[] | undefined
let last: { inputs: Inputs; model: InboxModel } | null = null

/** What waits on the person and what's to read, the same object while none of what it reads has changed. */
export function inboxModel(acp: AcpState = acpStore.get(), threads: ThreadsState = threadsStore.get(), setup: SetupStateOf = setupStore.get(), devices: DeviceAsks = deviceTrustStore.get().view?.asks): InboxModel {
  const inputs: Inputs = [acp.conversations, threads.threads, threads.attention, threads.externalActivity, threads.working, setup.byFolder, devices, threadTitlesStore.get().byThread, prefsStore.get().titleOverrides]
  if (last && last.inputs.every((input, index) => input === inputs[index])) return last.model
  const model = buildModel(acp, threads, setup, devices)
  const previous = last?.model
  // Unchanged items keep the last model, so a reader comparing it by identity never repaints for a token.
  const kept = previous && sameItems(previous.asks, model.asks) && sameItems(previous.toRead, model.toRead) ? previous : model
  last = { inputs, model: kept }
  return kept
}

function buildModel(acp: AcpState, threads: ThreadsState, setup: SetupStateOf, devices: DeviceAsks): InboxModel {
  const conversations = Object.values(acp.conversations)
  const asks: InboxAsk[] = []
  // Threads whose asks are said here already: an Apex's by its Fins, a conversation's by its approval.
  const coveredPaths = new Set<string>()
  const askingFins = new Set<string>()
  // Apexes said by their count alone, their own approval or wait said by that item too.
  const unread = new Set<string>()
  for (const conversation of conversations) {
    if (conversation.kind !== "live" || !conversation.threadId || rosterConversation(acp, conversation.threadId) !== conversation) continue
    const children = threadChildren(acp, conversation.threadId)
    if (!children.length) {
      // An Apex whose roster this window doesn't hold yet says only how many of its Fins need the person; the roster
      // is being read (`useInboxRosters`), and its asks take this item's place when it lands.
      const needs = conversation.children?.needs ?? 0
      if (!needs) continue
      unread.add(conversation.key)
      asks.push({ kind: "waiting", key: `apex:${conversation.key}`, title: liveTitle(conversation), harness: conversation.harness, question: `${finsWord(needs)} ${needs === 1 ? "needs" : "need"} you`, since: conversation.updatedAt, open: { kind: "conversation", key: conversation.key } })
      if (conversation.threadPath) coveredPaths.add(conversation.threadPath)
      continue
    }
    if (agentAccess(conversation) === "read-only") continue
    const items = finItemsOf(children, { thread: conversation.threadId, title: liveTitle(conversation), conversation: conversation.key })
    for (const item of items) askingFins.add(item.ask.fin)
    asks.push(...items)
    if (items.length && conversation.threadPath) coveredPaths.add(conversation.threadPath)
  }
  // What an agent asked is its conversation's own, beside its Fins' asks and whatever else it waits on. A Fin's goes
  // through its Apex first, as its harness's approvals do, and is listed from the Apex's roster once it's the person's.
  for (const conversation of conversations) {
    if (conversation.kind !== "live" || conversation.parent || conversation.session.connection !== "connected") continue
    for (const ask of conversation.control?.asks ?? []) asks.push(agentAskItem(conversation, ask))
    if (conversation.control?.asks?.length && conversation.threadPath) coveredPaths.add(conversation.threadPath)
    // Not read into this window yet, its listing line says what it asked (`askedListing`): opening it shows the ask whole.
    if (!conversation.hydrated && conversation.elsewhere === undefined && conversation.waitingOn) {
      asks.push({ kind: "waiting", key: `asked:${conversation.key}`, title: liveTitle(conversation), harness: conversation.harness, question: conversation.waitingOn, since: conversation.updatedAt, open: { kind: "conversation", key: conversation.key } })
      if (conversation.threadPath) coveredPaths.add(conversation.threadPath)
    }
  }
  const apexTitle = (thread: string) => {
    const apex = conversations.find((conversation) => conversation.threadId === thread && conversation.kind === "live")
    return apex ? liveTitle(apex) : threadTitle(thread) ?? "Thread"
  }
  for (const conversation of conversations) {
    if (conversation.kind !== "live" || unread.has(conversation.key)) continue
    if (conversation.threadId && askingFins.has(conversation.threadId)) {
      if (conversation.threadPath) coveredPaths.add(conversation.threadPath)
      continue
    }
    const apex = conversation.parent ? { thread: conversation.parent.thread, title: apexTitle(conversation.parent.thread) } : undefined
    if (conversation.session.connection === "connected" && conversation.permission) {
      asks.push(approvalOf(conversation, conversation.permission, apex))
      if (conversation.threadPath) coveredPaths.add(conversation.threadPath)
    } else if (conversation.session.connection !== "connected" && conversation.waitingOn) {
      asks.push({ kind: "waiting", key: `waiting:${conversation.key}`, title: liveTitle(conversation), harness: conversation.harness, question: conversation.waitingOn, since: conversation.updatedAt, open: { kind: "conversation", key: conversation.key } })
      if (conversation.threadPath) coveredPaths.add(conversation.threadPath)
    } else {
      // A Thread of its own held by its plan's limit, under Ask me: the host raises no notice for one with no Fins, so
      // the Inbox says it, and its line above the composer has the click (`docs/multiple-accounts.md`).
      const wait = conversation.parent || conversation.copy || runOutChoice() === "wait" ? undefined : usageLimitWait(conversation.requests ?? [])
      if (wait && !wait.throttle) {
        asks.push({ kind: "waiting", key: `limit:${conversation.key}`, title: liveTitle(conversation), harness: conversation.harness, question: wait.until !== undefined ? `Its account is out until ${resetWords(wait.until, Date.now())}: continue on another, or wait` : "Its account is out of usage: continue on another, or wait", since: wait.request.createdAt ?? conversation.updatedAt, open: { kind: "conversation", key: conversation.key } })
        if (conversation.threadPath) coveredPaths.add(conversation.threadPath)
      }
    }
  }
  // What a Thread's record says waits on the person, when no live conversation here holds the ask itself.
  const index = refsByPath(threads.threads)
  const waitingPaths = new Set<string>()
  for (const [path, attention] of Object.entries(threads.attention)) if (attention.kind === "needs-permission") waitingPaths.add(path)
  for (const [path, external] of Object.entries(threads.externalActivity)) if (external.status === "needs-input") waitingPaths.add(path)
  for (const path of waitingPaths) {
    const ref = index.get(path)
    if (!ref || ref.parent || coveredPaths.has(path)) continue
    const status = threadStatus(ref, threads)
    if (status.kind !== "needs-permission") continue
    asks.push({ kind: "waiting", key: `waiting:${path}`, title: refTitle(ref), harness: ref.harness, question: status.detail ?? "Waiting for you", since: status.since, open: { kind: "ref", ref } })
  }
  for (const { folder, ask } of allAsks(setup))
    asks.push({ kind: "setup", key: `setup:${ask.id}`, title: ask.by.title, harness: ask.by.harness ?? "", question: setupAskWords(ask), since: ask.at, folder, ask, away: Boolean(setup.byFolder[folder]?.away) })
  // A call from elsewhere that waits on this device's person; a Thread's first-use grant stays Settings' and the prompt's.
  for (const ask of devices ?? [])
    if (ask.call) asks.push({ kind: "device", key: `device:${ask.id}`, title: ask.label, harness: "", question: deviceAskLine(ask.call), since: ask.at, ask: { ...ask, call: ask.call } })
  asks.sort((left, right) => left.since - right.since)

  const toRead: ReadInboxItem[] = []
  for (const [path, attention] of Object.entries(threads.attention)) {
    if (attention.kind === "needs-permission" || (attention.kind === "review" && !attention.unread)) continue
    const ref = index.get(path)
    if (!ref || ref.parent) continue
    const status = threadStatus(ref, threads)
    if (status.kind !== attention.kind) continue
    toRead.push({ kind: attention.kind, key: `read:${path}`, title: refTitle(ref), harness: ref.harness, at: attention.at, ...(attention.kind === "failed" && attention.detail && { detail: attention.detail }), open: { kind: "ref", ref } })
  }
  toRead.sort((left, right) => right.at - left.at)
  return { asks: asks.length ? asks : NONE, toRead: toRead.length ? toRead.slice(0, TO_READ_LIMIT) : NONE }
}

function sameItem(left: InboxAsk | ReadInboxItem, right: InboxAsk | ReadInboxItem): boolean {
  if (left === right) return true
  if (left.key !== right.key || left.kind !== right.kind || left.title !== right.title) return false
  if (left.kind === "fin") return right.kind === "fin" && left.ask === right.ask && left.since === right.since && left.apex.conversation === right.apex.conversation && left.apex.title === right.apex.title
  if (left.kind === "approval") return right.kind === "approval" && left.permission === right.permission &&
    left.apex?.thread === right.apex?.thread && left.apex?.title === right.apex?.title
  if (left.kind === "agent-ask") return right.kind === "agent-ask" && left.ask === right.ask
  if (left.kind === "waiting") return right.kind === "waiting" && left.question === right.question && left.since === right.since
  if (left.kind === "setup") return right.kind === "setup" && left.ask === right.ask
  if (left.kind === "device") return right.kind === "device" && left.ask.id === right.ask.id
  return (right.kind === "review" || right.kind === "failed") && left.at === right.at && left.detail === right.detail
}

export function sameItems<Item extends InboxAsk | ReadInboxItem>(left: readonly Item[], right: readonly Item[]): boolean {
  return left === right || (left.length === right.length && left.every((item, index) => sameItem(item, right[index]!)))
}

/**
 * How many things wait on the person: the Inbox's asks and the lines of an Apex's plan waiting on them, both listed
 * under Needs you. The page's "N need you" and the rail's Inbox count are this one number, so they never disagree.
 */
export function inboxCount(model: InboxModel, plans: readonly PlanAsk[]): number {
  return model.asks.length + plans.length
}

/** Whether the calls waiting on this device were read once: after that, the host's word that they changed reads them. */
let devicesRead = false

function subscribe(listener: () => void): () => void {
  if (!devicesRead) {
    devicesRead = true
    deviceTrust.load()
  }
  const offAcp = acpStore.subscribe(listener)
  const offThreads = threadsStore.subscribe(listener)
  const offTitles = threadTitlesStore.subscribe(listener)
  const offPrefs = prefsStore.subscribe(listener)
  const offSetup = setupStore.subscribe(listener)
  const offDevices = deviceTrustStore.subscribe(listener)
  return () => {
    offAcp()
    offThreads()
    offTitles()
    offPrefs()
    offSetup()
    offDevices()
  }
}

/**
 * A slice of the Inbox, re-read on every change of the two stores it comes
 * from and handed back the same while `isEqual` says it's unchanged: the
 * Inbox row's count is a number, so a token never repaints the row.
 */
export function useInbox<S>(select: (model: InboxModel) => S, isEqual: (left: S, right: S) => boolean = Object.is): S {
  const held = useRef<{ model: InboxModel; value: S } | null>(null)
  const read = () => {
    const model = inboxModel()
    const current = held.current
    if (current?.model === model) return current.value
    const value = select(model)
    if (current && isEqual(current.value, value)) {
      current.model = model
      return current.value
    }
    held.current = { model, value }
    return value
  }
  return useSyncExternalStore(subscribe, read, read)
}

/** The Inbox's count (`inboxCount`), reading every Apex's plan so its lines waiting on the person count before the page opens. */
export function useInboxCount(): number {
  // The model keeps its identity until an item changes, so a token doesn't repaint the reader.
  const model = useInbox(identity)
  const plans = useApexPlanAsks()
  return inboxCount(model, plans)
}

function identity(model: InboxModel): InboxModel {
  return model
}

const rostersAsked = new Set<string>()

/** The conversations of the Apexes the Inbox knows only by their count, one line each, the same string while they are. */
function unreadRosters(model: InboxModel): string {
  return model.asks.flatMap((item) => (item.kind === "waiting" && item.key.startsWith("apex:") && item.open.kind === "conversation" ? [item.open.key] : [])).join("\n")
}

/**
 * Reads the roster of every Apex whose Fins need the person but whose roster this window doesn't hold, once each, so
 * the Inbox shows and answers their asks without the Apex being opened first. Mounted with the Inbox's row.
 */
export function useInboxRosters(): void {
  const pending = useInbox(unreadRosters)
  useEffect(() => {
    for (const key of pending ? pending.split("\n") : []) {
      if (rostersAsked.has(key)) continue
      rostersAsked.add(key)
      void hydrateLive(key, true, false, false, "inbox")
    }
  }, [pending])
}

/** Opens an item's Thread, or the Fin inside its Apex, and leaves the Inbox for it. */
export function openInboxItem(item: InboxAsk | ReadInboxItem): void {
  // A call waiting on this device is answered on its row: it has no Thread here to open.
  if (item.kind === "device") return
  const by = inboxView.beginOpen()
  const { routes } = windowRoutesStore.get()
  const conversation = (key: string) => {
    const presence = routes ? selectAcpPresence(acpStore.get()).find((entry) => entry.key === key) : undefined
    if (presence) openConversation(by, presence)
    else acp.open(by, key)
  }
  if (item.kind === "setup") {
    openProjectSettings(setupStore.get().byFolder[item.folder]?.root ?? item.folder, "setup")
    return
  }
  if (item.kind === "fin") {
    if (routes) conversation(item.apex.conversation)
    else openFinInApex(item.apex.thread, item.apex.title, item.agent)
    return
  }
  const target = item.kind === "approval" || item.kind === "agent-ask" ? ({ kind: "conversation", key: item.conversation } as const) : item.open
  if (target.kind === "conversation") conversation(target.key)
  else void threads.view(by, target.ref)
}

/** Answers a Thread's approval with one of its options, as its own card would; false when it didn't land. */
export function answerApproval(item: ApprovalInboxItem, optionId: string): Promise<boolean> {
  return answerLiveApproval(item.conversation, item.permission.id, { kind: "choice", optionId })
}

/** A question form's answers, given from the Inbox as its Thread's card gives them; false when they didn't land. */
export function answerQuestions(item: ApprovalInboxItem, answers: Record<string, string[]>): Promise<boolean> {
  return answerLiveApproval(item.conversation, item.permission.id, { kind: "answers", answers })
}
