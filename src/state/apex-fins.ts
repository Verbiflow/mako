import { windowRoutesStore } from "@/state/window-routes"
import { childGroup, childStateOf } from "@mako/host/contracts/children"
import { FIN_SESSION_UNAVAILABLE } from "@mako/host/contracts/host-connection"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { FIN_WORD, type AgentsDirected, type AgentsRedirected, type AgentsRedirectInput, type ThreadParentChange } from "@mako/host/contracts/agents"
import type { ThreadRef } from "@/lib/types"
import type { PromptAttachment } from "@mako/host/contracts/providers-acp"
import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { getMako, hasBridge } from "@/lib/bridge"
import { personAsks, type PersonAsk } from "@/state/fin-asks"
import { acp, acpStore, useAcp, type AcpState } from "@/state/acp"
import { listLive } from "@/state/live-recovery"
import { useRailAcp, finSources, railDerived, remoteFinParent, rosterConversation, threadChildren, updateAcpConversation, type AcpConversation } from "@/state/acp-state"
import { threadAsking, threadRollup } from "@/state/fin-rollup"
import { createHook, createStore } from "@/state/store"
import { currentOnScreen } from "@/state/thread-sessions"
import { threads } from "@/state/threads"
import { threadsStore, useThreads } from "@/state/thread-store"
import { threadGroupsStore } from "@/state/thread-groups"
import { inboxView } from "@/state/inbox-view"
import { type Origin, personNow } from "@/state/screen-origin"

export { threadAsking, threadChildren, threadRollup }

/** A Fin on its parent's host can open through that parent even when only the roster is listed here. */
type LiveFinOpening = { kind: "conversation"; key: string } | { kind: "remote"; parent: string }
type FinOpening = LiveFinOpening | { kind: "saved"; ref: ThreadRef } | { kind: "native"; ref: ThreadRef }

// Openable rows fall back to the same first saved Session. A catalog replacement retires the lookup.
const savedByCatalog = new WeakMap<readonly ThreadRef[], Map<string, ThreadRef>>()

function savedFin(refs: readonly ThreadRef[], thread: string): ThreadRef | undefined {
  let index = savedByCatalog.get(refs)
  if (!index) {
    index = new Map()
    for (const ref of refs) if (ref.threadId && !index.has(ref.threadId)) index.set(ref.threadId, ref)
    savedByCatalog.set(refs, index)
  }
  return index.get(thread)
}

/** Only a local Fin without a live conversation can fall back to the catalog. */
function finRoute(state: AcpState, target: NonNullable<NativeAgent["child"]>): LiveFinOpening | "local" | undefined {
  const thread = target.thread
  // The owner's current Session wins over a conversation held from a previous visit to the same Fin.
  const parent = remoteFinParent(state, thread)
  const named = target.conversation ? state.conversations[target.conversation] : undefined
  const matches = (held: AcpConversation) => held.threadId === thread &&
    (!target.conversation || target.conversation === held.key) && (!target.session || target.session === held.sessionId)
  if (named && matches(named) && (!parent || named.accountListed))
    return { kind: "conversation", key: named.key }
  const source = finSources(state).get(thread)
  const conversation = source?.kind === "device" ? source.listed : childConversation(state, thread)
  if (conversation) {
    // A Fin placed on this device by an Apex elsewhere runs here: its own conversation opens, never a read through
    // that Apex's device. One opened through its Apex is held as elsewhere's, and a copy runs nowhere.
    const independent = source?.kind === "device" || (conversation.elsewhere === undefined && (target.place !== undefined || !conversation.copy))
    if (!parent || (independent && matches(conversation))) return { kind: "conversation", key: conversation.key }
  }
  // A path from another host is never a path on this computer.
  if (parent) return target.place || target.state?.kind === "queued" ? undefined : { kind: "remote", parent }
  return "local"
}

export function finOpening(state: AcpState, child: NativeAgent): FinOpening | undefined {
  const target = child.child
  if (!target) return undefined
  const route = finRoute(state, target)
  if (route !== "local") return route
  const saved = savedFin(threadsStore.get().threads, target.thread)
  if (saved) return { kind: "saved", ref: saved }
  if (target.path && target.nativeId) return { kind: "native", ref: { harness: child.provider, nativeId: target.nativeId, path: target.path, title: child.title, threadId: target.thread } }
  return undefined
}

/** Whether a Fin's row opens anything here (`finOpening`), for the row to draw itself by. */
export function useFinOpenable(child: NativeAgent): boolean {
  const target = child.child
  const live = useRailAcp(state => {
    const route = target && finRoute(state, target)
    return route === "local" ? "local" : route !== undefined
  })
  // A saved Session can arrive or leave without a roster update.
  return useThreads(state => {
    if (live !== "local" || !target) return live === true
    return Boolean(target.path && target.nativeId) || savedFin(state.threads, target.thread) !== undefined
  })
}

export function useThreadChildren(thread: string | undefined): readonly NativeAgent[] {
  return useRailAcp((state) => threadChildren(state, thread))
}

/** What a Thread's Fins ask the person (`personAsks`), the same array while its roster is unchanged. */
export function useThreadAsks(thread: string | undefined): readonly PersonAsk[] {
  return useRailAcp(state => personAsks(threadChildren(state, thread)), sameAsks)
}

function sameAsks(left: readonly PersonAsk[], right: readonly PersonAsk[]): boolean {
  return left === right || (left.length === right.length && left.every((ask, index) => {
    const other = right[index]!
    return ask.fin === other.fin && ask.title === other.title && ask.harness === other.harness &&
      ask.question === other.question && ask.ask === other.ask && ask.limit === other.limit && ask.done === other.done
  }))
}

/** A tab, breadcrumb or report follows its own Fin through the roster, including a move to another group. */
export function useThreadFin(thread: string | undefined, child: string | undefined): NativeAgent | undefined {
  return useRailAcp(state => child ? threadChildren(state, thread).find(entry => entry.child?.thread === child) : undefined)
}

const stoppableOf = new WeakMap<readonly NativeAgent[], StopCounts>()

/** How many of an Apex's Fins work, and how many its Stop all reaches: what the Apex's Stop asks about. */
interface StopCounts {
  working: number
  reached: number
}

export function stopCounts(children: readonly NativeAgent[]): StopCounts {
  const held = stoppableOf.get(children)
  if (held) return held
  const counts = { working: 0, reached: 0 }
  for (const child of children) {
    if (!child.stoppable) continue
    counts.reached++
    if (childGroup(childStateOf(child)) === "working") counts.working++
  }
  stoppableOf.set(children, counts)
  return counts
}

/**
 * The Apex's conversation the person talks to: the one on screen if it's the Apex's, else its newest Session with Fins,
 * the one that hears them move (`newestSaid`).
 */
export function apexConversation(state: AcpState, thread: string): AcpConversation | undefined {
  const active = state.activeKey ? state.conversations[state.activeKey] : undefined
  if (active?.threadId === thread) return active
  return rosterConversation(state, thread)
}

// Each roster row checks whether it opens. Keep just the first key per Thread so a streamed
// update can reuse the lookup while the active Session and the conversation itself stay current.
const firstByThread = railDerived((state) => {
  const keys = new Map<string, string>()
  for (const conversation of Object.values(state.conversations)) {
    const thread = conversation.threadId
    if (thread && !keys.has(thread)) keys.set(thread, conversation.key)
  }
  return keys
})

/** A Fin's own conversation in this window, when it has one: what opens when its tab is pressed. */
export function childConversation(state: AcpState, child: string): AcpConversation | undefined {
  const active = state.activeKey ? state.conversations[state.activeKey] : undefined
  if (active?.threadId === child) return active
  const key = firstByThread(state).get(child)
  return key ? state.conversations[key] : undefined
}

/**
 * A Fin opened inside its Apex's Thread: the Apex's strip stays, with the Fin's tab selected, and the Fin's own
 * transcript and composer are on screen. `shown` turns true once it is, and anything else on screen after that ends
 * it, as opening any other tab or row would.
 */
export interface FinInApex {
  apex: string
  /** The Apex's Thread name, for the breadcrumb and the "From …" card. */
  apexTitle: string
  child: string
  shown: boolean
  onBack?: (by: Origin) => void
}

interface ApexViewState {
  open: FinInApex | null
}

export const apexViewStore = createStore<ApexViewState>({ open: null })

export const useApexView = createHook(apexViewStore)

let pick = 0
let cancelPending: (() => void) | undefined

/** Open `child` in place, inside the Apex's Thread: its live conversation, else its saved transcript. */
export function openFinInApex(apex: string, apexTitle: string, child: NativeAgent, onBack?: FinInApex["onBack"]): void {
  cancelPending?.()
  // The person's open, from the moment they click: another device's Fin can take seconds to resolve, and an open the
  // window held for its listing mustn't take the screen meanwhile (`open-when-listed.ts`), nor one they made since.
  const by = inboxView.pendingOpen()
  const choice = ++pick
  const { routes } = windowRoutesStore.get()
  if (routes?.fin) {
    inboxView.close()
    return routes.fin(apex, child)
  }
  const target = child.child
  if (!target) return
  const thread = target.thread
  // What will open is found first: a row with nothing behind it opens nothing, and sets no view.
  const state = acpStore.get()
  const opening = finOpening(state, child)
  if (!opening) return
  if (opening.kind === "remote") {
    const parent = opening.parent
    const owner = state.conversations[parent]
    if (owner?.threadId !== apex || !hasBridge()) return
    const viewing = threadsStore.get().viewing
    const current = () => {
      const now = acpStore.get()
      const held = now.conversations[parent]
      if (choice !== pick || !by.mine() || now.activeKey !== state.activeKey || threadsStore.get().viewing !== viewing ||
          remoteFinParent(now, thread) !== parent || held?.threadId !== apex || held.sessionId !== owner.sessionId ||
          held.elsewhere !== owner.elsewhere || held.placedOn !== owner.placedOn) return false
      const latest = threadChildren(now, apex).find((entry) => entry.child?.thread === thread)?.child
      return latest && !latest.place && latest.state?.kind !== "queued" && latest.session === target.session && latest.conversation === target.conversation
    }
    if (!current()) return
    const resolve = () => getMako().remoteFin(parent, thread).then((summary) => {
      if (!current()) return
      if (!summary || !summary.sessionId || summary.threadId !== thread || summary.parent?.thread !== apex ||
          summary.parent.session !== owner.sessionId ||
          (target.conversation && target.conversation !== summary.session.id) || (target.session && target.session !== summary.sessionId))
        throw new Error("The owner hasn’t listed a conversation for this Fin yet.")
      const held = acpStore.get().conversations[summary.session.id]
      if (held && (held.threadId !== thread || held.sessionId !== summary.sessionId || !held.elsewhere ||
          held.harness !== summary.session.harness)) throw new Error("The conversation changed. Open the Thread again.")
      if (!held) listLive([summary])
      apexViewStore.set({ open: { apex, apexTitle, child: thread, shown: false, onBack } })
      // The host just rechecked the exact Session. A retained copy stays on screen until its owner returns.
      const quiet = acpStore.get().conversations[parent]?.quietSince
      const retained = quiet !== undefined && summary.quietSince === quiet && held?.hydrated && held.copy
      acp.open(by, summary.session.id, !retained)
    })
    const failed = (error: Error) => {
      if (!current()) return
      const description = error instanceof Error ? error.message : String(error)
      const offline = description.includes(FIN_SESSION_UNAVAILABLE)
      const notice = toast.error("Couldn’t open this Fin", {
        description,
        duration: ACTION_TOAST_MS,
        action: { label: "Try again", onClick: () => { if (current()) openFinInApex(apex, apexTitle, child, onBack) } },
      })
      if (!offline) return
      // Only the last selection may follow its parent's return. A refusal or uncertain answer never retries.
      let quiet = acpStore.get().conversations[parent]?.quietSince !== undefined
      const stop = getMako().onEvent((event) => {
        if (event.type !== "live-listed") return
        const restored = event.summaries.find((item) => item.session.id === parent)
        if (!restored) return
        if (restored.quietSince !== undefined) { quiet = true; return }
        if (!quiet && !event.ownerBack) return
        cancelPending?.()
        if (current()) void resolve().catch(failed)
      })
      const leave = () => { if (!current()) cancelPending?.() }
      const active = acpStore.subscribe(leave)
      const viewingChanged = threadsStore.subscribe(leave)
      cancelPending = () => {
        cancelPending = undefined
        active()
        viewingChanged()
        stop()
        toast.dismiss(notice)
      }
    }
    void resolve().catch(failed)
    return
  }
  apexViewStore.set({ open: { apex, apexTitle, child: thread, shown: false, onBack } })
  if (opening.kind === "conversation") acp.open(by, opening.key)
  else void threads.view(by, opening.ref, "native")
}

/** Back to the Apex: the Session last shown in it. */
export function backToApex(): void {
  cancelPending?.()
  ++pick
  const open = apexViewStore.get().open
  apexViewStore.set({ open: null })
  if (!open) return
  const last = threadGroupsStore.get().lastViewed[open.apex]
  const state = acpStore.get()
  const conversation =
    Object.values(state.conversations).find((candidate) => candidate.threadId === open.apex && candidate.sessionId === last) ??
    apexConversation(state, open.apex)
  if (conversation) {
    const by = personNow()
    open.onBack?.(by)
    acp.open(by, conversation.key)
  }
}

/** Keeps the Fin view honest: it ends once anything else is on screen, a saved conversation with no Thread of its own too. */
export function watchApexView(): () => void {
  const sync = () => {
    const open = apexViewStore.get().open
    if (!open) return
    const here = currentOnScreen().thread
    if (here === open.child) {
      if (!open.shown) apexViewStore.set({ open: { ...open, shown: true } })
    } else if (open.shown && (here !== undefined || threadsStore.get().viewing)) apexViewStore.set({ open: null })
  }
  const stops = [acpStore.subscribe(sync), threadsStore.subscribe(sync), apexViewStore.subscribe(sync)]
  return () => stops.forEach((stop) => stop())
}

/**
 * The name of the Apex a transcript's Thread answers to, for the "From …" card over its brief: the Apex it's open
 * in, else its edge's parent as this window lists it. Undefined when this window lists no Apex for it.
 */
export function useApexTitle(liveId: string | undefined, threadPath: string | undefined): string | undefined {
  const apex = useAcp((state) => (liveId ? state.conversations[liveId]?.parent?.thread : undefined))
  const savedApex = useThreads((state) => (threadPath && !apex ? state.threads.find((ref) => ref.path === threadPath)?.parent?.thread : undefined))
  const thread = apex ?? savedApex
  const opened = useApexView((state) => (thread && state.open?.apex === thread ? state.open.apexTitle : undefined))
  const listed = useThreads((state) => (thread ? state.threads.find((ref) => ref.threadId === thread)?.title : undefined))
  const live = useAcp((state) => (thread ? Object.values(state.conversations).find((conversation) => conversation.threadId === thread)?.title : undefined))
  return opened ?? listed ?? live
}

/** The harness the Apex of a Fin's Thread runs on, from what this window holds of it, for its avatar. */
export function useApexHarness(liveId: string | undefined, threadPath: string | undefined): string | undefined {
  const apex = useAcp((state) => (liveId ? state.conversations[liveId]?.parent?.thread : undefined))
  const savedApex = useThreads((state) => (threadPath && !apex ? state.threads.find((ref) => ref.path === threadPath)?.parent?.thread : undefined))
  const thread = apex ?? savedApex
  const live = useAcp((state) => (thread ? Object.values(state.conversations).find((conversation) => conversation.threadId === thread)?.harness : undefined))
  const listed = useThreads((state) => (thread && !live ? state.threads.find((ref) => ref.threadId === thread)?.harness : undefined))
  return live ?? listed
}

/**
 * Moves a message the Apex passed on to one of its Fins to another, as
 * the person's own words there (`mako:agents-redirect`). Undefined when it
 * couldn't, the person told why.
 */
export async function redirectRouted(apex: string, input: AgentsRedirectInput): Promise<AgentsRedirected | undefined> {
  if (!hasBridge()) return undefined
  try {
    const answer = await getMako().agentsRedirect(apex, input)
    if ("refused" in answer) {
      toast.error("Your message couldn't be moved", { description: answer.why })
      return undefined
    }
    return answer
  } catch (error) {
    toast.error("Your message couldn't be moved", { description: error instanceof Error ? error.message : String(error) })
    return undefined
  }
}

/** The Fin an Apex's composer writes to next, straight, with no turn of the Apex's: as `@` or a routing line's Reply chose it. */
export interface Addressee {
  /** The Fin's Thread. */
  fin: string
  name: string
  title: string
  provider: string
}

interface AddresseeState {
  /** By the Apex's conversation key; a message sent or taken back clears it, so the next one goes to the Apex again. */
  to: Readonly<Record<string, Addressee>>
}

export const addresseeStore = createStore<AddresseeState>({ to: {} })

export const useAddressee = createHook(addresseeStore)

/** A Fin as the composer names it, a stopped one too, which a message resumes; undefined for one from a host that can't take a message for it (no `child.name`). */
export function addresseeOf(agent: NativeAgent): Addressee | undefined {
  const child = agent.child
  if (!child?.name) return undefined
  return { fin: child.thread, name: child.name, title: agent.title, provider: agent.provider }
}

/** The Fins an Apex's composer can write to, in the roster's order. */
export function addressableFins(children: readonly NativeAgent[]): Addressee[] {
  return children.flatMap((agent) => {
    const addressee = addresseeOf(agent)
    return addressee ? [addressee] : []
  })
}

/** The `@` menu's words under a Fin's title: what it is, its name where that isn't its title, and that a pick writes to it. */
export function finMentionHint(fin: Pick<Addressee, "name" | "title">): string {
  return fin.name === fin.title ? `${FIN_WORD} · straight to it` : `${FIN_WORD} · ${fin.name} · straight to it`
}

/** What the `@` menu's row for a Fin hands its pick: never inserted, it addresses the message (`pickedFin`). */
export function finPick(fin: string): string {
  return `${FIN_PICK}${fin}`
}
const FIN_PICK = "@mako-fin:"

export function pickedFin(value: string): string | undefined {
  return value.startsWith(FIN_PICK) ? value.slice(FIN_PICK.length) : undefined
}

export function address(conversation: string, addressee: Addressee): void {
  addresseeStore.set((state) => ({ to: { ...state.to, [conversation]: addressee } }))
}

export function unaddress(conversation: string): void {
  if (!addresseeStore.get().to[conversation]) return
  addresseeStore.set((state) => ({ to: Object.fromEntries(Object.entries(state.to).filter(([key]) => key !== conversation)) }))
}

/**
 * A message addressed to an Apex: `send` takes it to the Apex's conversation as the person's, and once it's taken the
 * Apex opens. The send waits on the Apex's owner, seconds away on a slow link, so the open lands as `by`, taken as the
 * person sent: as theirs while they opened nothing since, else as the window's, so an ask made meanwhile (one held for
 * its listing) still stands and opens.
 */
export async function sendToApex(by: Origin, conversation: string, send: () => Promise<boolean>): Promise<boolean> {
  const sent = await send()
  if (sent) acp.open(by, conversation)
  return sent
}

/**
 * Sends the person's message from the Apex's conversation straight to one
 * of its Fins (`mako:agents-direct`): no turn of the Apex's runs, and its
 * transcript draws the routing line. `request` is the composer's id for the
 * message, so a retry delivers it once. Undefined when it couldn't, the
 * person told why.
 */
export async function sendDirect(conversation: string, addressee: Addressee, request: string, text: string, attachments: PromptAttachment[]): Promise<AgentsDirected | undefined> {
  if (!hasBridge()) return undefined
  try {
    const answer = await getMako().agentsDirect(conversation, { to: addressee.fin, request, text, ...(attachments.length && { attachments }) })
    if ("refused" in answer) {
      toast.error(`Your message didn't reach ${addressee.name}`, { description: answer.why })
      return undefined
    }
    unaddress(conversation)
    return answer
  } catch (error) {
    toast.error(`Your message didn't reach ${addressee.name}`, { description: error instanceof Error ? error.message : String(error) })
    return undefined
  }
}

/** A conversation's or a row's `parent` with this place: itself when it already says it. */
function placedAs<Value extends { parent?: { thread: string; session: string } }>(value: Value, parent: ThreadParentChange["parent"]): Value {
  if ((value.parent?.thread ?? null) === (parent?.thread ?? null) && (value.parent?.session ?? null) === (parent?.session ?? null)) return value
  if (parent) return { ...value, parent }
  const rest = { ...value }
  delete rest.parent
  return rest
}

/**
 * Threads came under an Apex or left one (`thread-parents`): where each shows now, at once. Its conversation and its
 * rows say their Apex, or none, so the list shows it inside the Apex or on its own again; and a Fin view of one that
 * left that Apex ends, so its way back to the Apex goes and the Thread stays open as one of its own. Nothing else tells
 * a window: a Fin's own conversation hears nothing of an edge that changed above it.
 */
export function applyThreadParents(changes: readonly ThreadParentChange[]): void {
  const byThread = new Map(changes.map((change) => [change.thread, change.parent]))
  for (const conversation of Object.values(acpStore.get().conversations)) {
    const parent = conversation.threadId === undefined ? undefined : byThread.get(conversation.threadId)
    if (parent === undefined || conversation.elsewhere !== undefined) continue
    updateAcpConversation(conversation.key, (current) => placedAs(current, parent))
  }
  threadsStore.set((state) => {
    let moved = false
    const rows = state.threads.map((ref) => {
      const parent = ref.threadId === undefined ? undefined : byThread.get(ref.threadId)
      const next = parent === undefined ? ref : placedAs(ref, parent)
      if (next !== ref) moved = true
      return next
    })
    return moved ? { ...state, threads: rows } : state
  })
  const open = apexViewStore.get().open
  const now = open ? byThread.get(open.child) : undefined
  if (open && now !== undefined && now?.thread !== open.apex) apexViewStore.set({ open: null })
}
