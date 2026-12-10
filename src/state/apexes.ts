import { toast } from "sonner"
import { useEffect, useMemo, useState } from "react"
import {
  apexDigest,
  newFins,
  parsePlan,
  type ApexChange,
  type ApexCreateInput,
  type ApexDigest,
  type ApexEntry,
  type ApexGathered,
  gatherNeedsConfirm,
  type ApexRulesReading,
  type PersonLayers,
  type Remembered,
  type RuleLayer,
} from "@mako/host/contracts/apexes"
import type { Memory } from "@mako/host/contracts/memory"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import type { BetweenRow } from "@mako/host/contracts/apexes"
import type { RouteAnswer } from "@mako/host/contracts/routing"
import { apexNamedBy } from "@mako/host/contracts/automations"
import { getMako, hasBridge } from "@/lib/bridge"
import { pressedAnchor, type PressedPlace } from "@/lib/pressed-anchor"
import { threadChildren } from "@/state/acp-state"
import { acpStore, useAcpConversation, useRailAcp } from "@/state/acp-state"
import { confirmAction } from "@/state/confirm"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { createHook, createStore } from "@/state/store"

/**
 * Deliberate Apexes as the host keeps them (`contracts/apexes.ts`): every one's profile, each one's plan as last read,
 * and which reader's rules the Overview previews. The host tells every window `apexes`, `apex-plan` and `apex-rules`
 * as they change; what's shown here is what it said last.
 */
export interface ApexesState {
  byThread: Readonly<Record<string, ApexEntry>>
  loaded: boolean
  plans: Readonly<Record<string, string>>
  /** Rules changed since a preview was read: it reads them again. */
  rulesAt: number
  /** Apexes this window shows as another device lists them (a browser's), by Thread: none in a Mac's own window. */
  elsewhere: Readonly<Record<string, ApexElsewhere>>
}

/**
 * An Apex another device keeps, as this window shows it from the account's list: its profile and rules are that
 * device's to change, and while it's quiet (`quietSince`) what's shown is the last it said, read-only.
 */
export interface ApexElsewhere {
  /** The device's name, as the account lists it. */
  device: string
  quietSince?: string
  /** The list carries only the start of its plan. */
  planCut?: true
}

export const apexesStore = createStore<ApexesState>({ byThread: {}, loaded: false, plans: {}, rulesAt: 0, elsewhere: {} })
export const useApexes = createHook(apexesStore)

function keyed(apexes: readonly ApexEntry[]): Record<string, ApexEntry> {
  return Object.fromEntries(apexes.map((apex) => [apex.thread, apex]))
}

export function applyApexes(apexes: readonly ApexEntry[]): void {
  apexesStore.set((state) => ({ ...state, byThread: keyed(apexes), loaded: true }))
}

export function applyApexPlan(thread: string, plan: string): void {
  apexesStore.set((state) => (state.plans[thread] === plan ? state : { ...state, plans: { ...state.plans, [thread]: plan } }))
}

export function applyApexRules(): void {
  apexesStore.set((state) => ({ ...state, rulesAt: state.rulesAt + 1 }))
}

export async function loadApexes(): Promise<void> {
  if (!hasBridge()) return
  applyApexes(await getMako().apexes())
}

/** Whether the person made this Thread an Apex: its profile alone. Leading Fins makes none (`useLeadsFins`). */
export function isMadeApex(thread: string | undefined): boolean {
  return thread !== undefined && apexesStore.get().byThread[thread] !== undefined
}

export function useIsMadeApex(thread: string | undefined): boolean {
  return useApexes((state) => thread !== undefined && state.byThread[thread] !== undefined)
}

/** A Thread's Apex profile, or undefined for a Thread the person hasn't made one. */
export function useApex(thread: string | undefined): ApexEntry | undefined {
  return useApexes((state) => (thread ? state.byThread[thread] : undefined))
}

/** Whose an Apex is when another device keeps it, and whether that device is quiet; undefined for one of this Mac's. */
export function useApexElsewhere(thread: string | undefined): ApexElsewhere | undefined {
  return useApexes((state) => (thread ? state.elsewhere[thread] : undefined))
}

/** Every deliberate Apex, by name. */
export function useApexList(): readonly ApexEntry[] {
  const byThread = useApexes((state) => state.byThread)
  return useMemo(() => Object.values(byThread).sort((a, b) => a.name.localeCompare(b.name)), [byThread])
}

export async function readPlan(thread: string): Promise<string> {
  const read = await getMako().apexPlan(thread)
  applyApexPlan(thread, read.text)
  return read.text
}

/** A plan saved whole: shown at once, put back with why if the host refuses it. */
export async function savePlan(thread: string, text: string): Promise<boolean> {
  const before = apexesStore.get().plans[thread]
  applyApexPlan(thread, text)
  const saved = await getMako().saveApexPlan(thread, text).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in saved) {
    if (before !== undefined) applyApexPlan(thread, before)
    toast.error("The plan wasn't saved", { description: saved.why })
    return false
  }
  applyApexPlan(thread, saved.text)
  return true
}

export async function checkPlan(thread: string, section: string, item: number, done: boolean): Promise<void> {
  const saved = await getMako().checkApexPlan(thread, section, item, done).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in saved) toast.error("The plan wasn't saved", { description: saved.why })
  else applyApexPlan(thread, saved.text)
}

export async function createApex(input: ApexCreateInput): Promise<{ thread: string; conversation: string } | undefined> {
  const created = await getMako().createApex(input).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in created) {
    toast.error(`${input.name} wasn't made`, { description: created.why })
    return undefined
  }
  return created
}

export async function promoteToApex(conversation: string, change: ApexChange): Promise<ApexEntry | undefined> {
  const made = await getMako().promoteApex(conversation, change).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in made) {
    toast.error("It's still a Thread", { description: made.why })
    return undefined
  }
  toast.success(`${made.apex.name} is an Apex`)
  return made.apex
}

export async function updateApex(thread: string, change: ApexChange): Promise<boolean> {
  const done = await getMako().updateApex(thread, change).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in done) {
    toast.error("Not saved", { description: done.why })
    return false
  }
  return true
}

export async function demoteApex(thread: string, name: string): Promise<void> {
  const done = await getMako().demoteApex(thread).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in done) toast.error(`${name} is still an Apex`, { description: done.why })
  else toast.success(`${name} is a Thread again`, { description: done.released.length ? `${done.released.length === 1 ? "1 Thread" : `${done.released.length} Threads`} moved in went back to the list.` : undefined })
}

/** Move into Apex. Refusals come back for the caller to say; one that only lowers access can be confirmed. */
export async function gatherIntoApex(apex: string, threads: readonly string[], confirm = false): Promise<ApexGathered | undefined> {
  const gathered = await getMako().gatherIntoApex(apex, [...threads], confirm).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in gathered) {
    toast.error("Nothing moved", { description: gathered.why })
    return undefined
  }
  return gathered
}

export function markSeen(thread: string): void {
  if (hasBridge()) void getMako().apexSeen(thread).catch(() => undefined)
}

export async function readRules(thread: string, as: "apex" | "fin"): Promise<ApexRulesReading | undefined> {
  const read = await getMako().apexRules(thread, as).catch(() => undefined)
  return read && !("refused" in read) ? read : undefined
}

export async function saveRule(layer: RuleLayer, text: string, at: { thread?: string; folder?: string }): Promise<boolean> {
  const saved = await getMako().saveRuleLayer(layer, text, at).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in saved) {
    toast.error("Your rules weren't saved", { description: saved.why })
    return false
  }
  applyApexRules()
  return true
}

export async function readPersonLayers(folder?: string): Promise<PersonLayers | undefined> {
  return getMako().ruleLayers(folder).catch(() => undefined)
}

export async function forgetMemory(id: string): Promise<void> {
  await getMako().forgetMemory(id).catch(() => undefined)
  applyApexRules()
}

/** Everything agents are told to remember on this device (Settings › Rules & skills); undefined when the host didn't answer. */
export async function readRemembered(): Promise<Remembered | undefined> {
  return getMako().remembered().catch(() => undefined)
}

/** A lesson the person edited, or one put back after Forget. */
export async function putMemory(memory: Memory): Promise<boolean> {
  const kept = await getMako().putMemory(memory).catch(() => false)
  if (!kept) toast.error("The lesson wasn't saved", { description: "Its topic is at most 80 characters and the lesson at most 600." })
  applyApexRules()
  return kept
}

/** An Apex's digest from its roster and plan, as the host builds its note: the same function, so they can't differ. */
export function useApexDigest(apex: ApexEntry | undefined, seenAt = apex?.seenAt): ApexDigest {
  const fins = useRailAcp((state) => (apex ? threadChildren(state, apex.thread) : NONE))
  const plan = useApexes((state) => (apex ? state.plans[apex.thread] : undefined))
  return useMemo(() => apexDigest(fins, plan, seenAt), [fins, plan, seenAt])
}

/**
 * What an Apex's Overview counts as new while it's open (`useSeenSince`), and the Fins that New shows: a Fin that
 * finished since the person last looked is drawn there alone, and joins Done or Failed once it's been read, so one Fin
 * is never two rows of the same Overview.
 */
export interface ApexNews {
  digest: ApexDigest
  /** The Fins New draws, by Thread (`newFins`). */
  fresh: ReadonlySet<string>
}

export function useApexNews(apex: ApexEntry | undefined): ApexNews {
  const since = useSeenSince(apex?.thread, apex?.seenAt, markSeen)
  const digest = useApexDigest(apex, since)
  const fresh = useMemo(() => newFins(digest), [digest])
  return { digest, fresh }
}

/** How long a digest is open before what's new in it counts as read. */
export const SEEN_AFTER_MS = 4_000

/**
 * What a digest on screen counts as new: what finished since the person last read it, as it stood when it opened, so
 * nothing leaves "New" under their eyes; once it has been open `SEEN_AFTER_MS`, it's read, for the next time.
 */
export function useSeenSince(thread: string | undefined, seenAt: number | undefined, seen: (thread: string) => void): number | undefined {
  const [since, setSince] = useState<{ thread?: string; at?: number }>({ thread, at: seenAt })
  if (since.thread !== thread) setSince({ thread, at: seenAt })
  useEffect(() => {
    if (!thread) return
    const timer = setTimeout(() => seen(thread), SEEN_AFTER_MS)
    return () => clearTimeout(timer)
  }, [thread, seen])
  return since.thread === thread ? since.at : seenAt
}

const NONE: readonly NativeAgent[] = []

/**
 * Which Apex a new Thread's draft belongs to, asked of the host's router (`mako:apex-route`), which asks the person's
 * utility model. Nothing to offer when the host can't say, as when no utility model is connected.
 */
export async function routeDraft(text: string, folder: string | undefined): Promise<RouteAnswer> {
  return getMako().routeToApex({ text, ...(folder && { folder }) }).catch((error: Error) => ({ level: "unsure" as const, why: error.message }))
}

/** A description drafted for a Thread being made an Apex, by the person's utility model; none when it can't. */
export async function draftApexDescription(conversation: string): Promise<string | undefined> {
  return (await getMako().draftApexDescription(conversation).catch(() => null)) ?? undefined
}

/** Drafts whose routed Apex the person took off: not offered again for that draft until it's sent or cleared. */
export const routeDismissedStore = createStore<{ drafts: Readonly<Record<string, string>> }>({ drafts: {} })
export const useRouteDismissed = createHook(routeDismissedStore)

/** The person took a routed Apex off this draft: keep it a new Thread. `routed` is the Thread it was routed to. */
export function dismissRoute(draft: string, routed: string): void {
  routeDismissedStore.set((state) => ({ drafts: { ...state.drafts, [draft]: routed } }))
}

/** A draft sent or cleared: what the person dismissed for it goes with it. */
export function forgetRoute(draft: string): void {
  if (routeDismissedStore.get().drafts[draft] === undefined) return
  routeDismissedStore.set((state) => ({ drafts: Object.fromEntries(Object.entries(state.drafts).filter(([key]) => key !== draft)) }))
}

/**
 * The New Apex form, Make this an Apex for one conversation, or Promote folder to Apex for a rail folder, while it's
 * open. `cluster`: made from a cluster of unowned work (`ClusterProposal`): its name, and its key for the drafted
 * description. `suggestion`: from an Inbox suggestion, whose key goes quiet once the Apex is made.
 */
export type ApexDialog =
  | { mode: "new"; folder?: string; cluster?: { key: string; name: string }; suggestion?: string; name?: string }
  | { mode: "promote"; conversation: string; name: string; suggestion?: string }
  | { mode: "promote-folder"; folder: { id: string; name: string; threads: readonly string[]; project?: string } }
  | null
/** `anchor`: the control pressed to open it (New Apex, a menu's row): the form opens there (`pressedAnchor`). */
export const apexDialogStore = createStore<{ open: ApexDialog; anchor: Element | PressedPlace | null }>({ open: null, anchor: null })
export const useApexDialog = createHook(apexDialogStore)

export function openNewApex(folder?: string, cluster?: { key: string; name: string }, from?: { suggestion: string; name: string }): void {
  apexDialogStore.set({ open: { mode: "new", ...(folder && { folder }), ...(cluster && { cluster }), ...(from && { suggestion: from.suggestion, name: from.name }) }, anchor: pressedAnchor() })
}

/**
 * How many Apex dialogs this window has mounted (`ApexDialogSlot`): the desk's and the laptop browser's. What opens the
 * dialog (Make this an Apex, Promote folder to Apex) is offered only where one is, so a phone's or an iPad's Overview,
 * which draws none, offers nothing that does nothing.
 */
const dialogHostsStore = createStore<{ count: number }>({ count: 0 })
const useDialogHosts = createHook(dialogHostsStore)

/** Mounts this window's Apex dialog for as long as the caller is: what opens it is offered meanwhile. */
export function useHostApexDialog(): void {
  useEffect(() => {
    dialogHostsStore.set({ count: dialogHostsStore.get().count + 1 })
    return () => dialogHostsStore.set({ count: dialogHostsStore.get().count - 1 })
  }, [])
}

/** Whether this window can open the Apex dialog: it has one mounted, and a host to make the Apex on. */
export function usePromoteOffered(): boolean {
  return useDialogHosts((state) => state.count > 0) && hasBridge()
}

export function openPromoteApex(conversation: string, name: string, suggestion?: string): void {
  apexDialogStore.set({ open: { mode: "promote", conversation, name, ...(suggestion && { suggestion }) }, anchor: pressedAnchor() })
}

/** Promote folder to Apex: a new Apex named for the folder, its Threads moved in as its Fins. */
export function openPromoteFolder(folder: { id: string; name: string; threads: readonly string[]; project?: string }): void {
  apexDialogStore.set({ open: { mode: "promote-folder", folder }, anchor: pressedAnchor() })
}

export function closeApexDialog(): void {
  apexDialogStore.set({ open: null })
}

/**
 * Move into Apex, from a menu or a drag onto its row: what moved is said in one line, what stayed out in Mako's words.
 * Only a move that changes who reads the Thread asks first (another project, `gatherNeedsConfirm`); one that only
 * lowers its access to the Apex's goes in at once, which its line says.
 */
export async function moveIntoApex(apex: { thread: string; name: string }, threads: readonly string[], confirm: (why: string) => Promise<boolean>): Promise<void> {
  const first = await gatherIntoApex(apex.thread, threads)
  if (!first) return
  let moved = first.moved
  const asks = first.stayed.filter(gatherNeedsConfirm)
  const lowered = first.stayed.filter((each) => each.confirmable && !gatherNeedsConfirm(each))
  const refused = first.stayed.filter((each) => !each.confirmable)
  const agreed = asks.length ? await confirm(asks.map((each) => each.why).join(" ")) : false
  const again = [...lowered, ...(agreed ? asks : [])]
  if (again.length) {
    const second = await gatherIntoApex(apex.thread, again.map((each) => each.thread), true)
    if (second) {
      moved = [...moved, ...second.moved]
      refused.push(...second.stayed)
    }
  }
  const lessAccess = lowered.filter((each) => moved.some((one) => one.thread === each.thread))
  if (moved.length)
    toast.success(moved.length === 1 ? `Moved into ${apex.name}` : `${moved.length} Threads moved into ${apex.name}`, {
      description: lessAccess.length ? lessAccess.map((each) => each.why).join(" ") : moved.length === 1 ? moved[0]!.title : undefined,
    })
  for (const each of refused) toast(`Stayed out of ${apex.name}`, { description: each.why })
}

/** Moving a Thread of another project in changes who reads it: the person's to agree to, once, in the host's words. */
export function confirmMoveIn(why: string): Promise<boolean> {
  return confirmAction({ title: "Move it in from another project?", body: why, confirm: "Move it in" })
}

/**
 * Remove from Apex: the Fin is a Thread of its own again, back in the Threads list, and its Apex is told. Undo moves
 * it back in, as it was.
 */
export async function releaseFromApex(fin: { thread: string; title: string }, apex: { thread: string; name: string }): Promise<boolean> {
  const done = await getMako().releaseFromApex(fin.thread).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in done) {
    toast.error(`Still in ${apex.name}`, { description: done.why })
    return false
  }
  toast.success(`Removed from ${apex.name}`, {
    description: `${fin.title} is back in your Threads.`,
    duration: ACTION_TOAST_MS,
    action: { label: "Undo", onClick: () => void gatherIntoApex(apex.thread, [fin.thread], true) },
  })
  return true
}

/**
 * A message the person addressed to an Apex from `@` in another composer, a new Thread's included: it goes to that
 * Apex's conversation as theirs, and the Apex opens. Kept by the composer's draft until sent or cleared.
 */
export interface ApexAddressee {
  thread: string
  name: string
  conversation: string
  /** Why the router addressed it here, when it did rather than the person: what its chip's tooltip says. */
  routed?: string
  /** What the router said of the draft, when it placed it (`clear`) or offered it (`likely`): kept with the send. */
  route?: { level: "clear" | "likely"; why: string; also?: string; cluster?: string }
}
export const apexAddresseeStore = createStore<{ to: Readonly<Record<string, ApexAddressee>> }>({ to: {} })
export const useApexAddressee = createHook(apexAddresseeStore)

export function addressApex(draft: string, apex: ApexAddressee): void {
  apexAddresseeStore.set((state) => ({ to: { ...state.to, [draft]: apex } }))
}

export function unaddressApex(draft: string): void {
  if (!apexAddresseeStore.get().to[draft]) return
  apexAddresseeStore.set((state) => ({ to: Object.fromEntries(Object.entries(state.to).filter(([key]) => key !== draft)) }))
}

const APEX_PICK = "@mako-apex:"
export function apexPick(thread: string): string {
  return `${APEX_PICK}${thread}`
}
export function pickedApex(value: string): string | undefined {
  return value.startsWith(APEX_PICK) ? value.slice(APEX_PICK.length) : undefined
}

/** A plan line under "Waiting on you" (or "Waiting on <name>"): the person's to do, in the Inbox and the digest. */
export interface PlanAsk<Apex extends ApexEntry = ApexEntry> {
  apex: Apex
  section: string
  index: number
  text: string
}

/** A plan line's key in a list (the Inbox's row). */
export function planKey(ask: PlanAsk): string {
  return `plan:${ask.apex.thread}:${ask.section}:${ask.index}`
}

const WAITING = /^waiting on\b/i

/**
 * The lines of these Apexes' plans that wait on the person and aren't done, in the Apexes' order: the desk's Inbox
 * and the phone's read them alike, each with its own Apexes (the phone's knowing the Mac each is on).
 */
export function planAsksOf<Apex extends ApexEntry>(apexes: readonly Apex[], plans: ApexesState["plans"]): PlanAsk<Apex>[] {
  return apexes.flatMap((apex) => {
    const plan = plans[apex.thread]
    if (!plan) return []
    return parsePlan(plan).sections.filter((section) => WAITING.test(section.name)).flatMap((section) =>
      section.items.flatMap((item, index) => (item.done ? [] : [{ apex, section: section.name, index, text: item.text }])))
  })
}

/** Every Apex's plan lines that wait on the person, its plan read once it's asked for. */
export function useApexPlanAsks(): PlanAsk[] {
  const apexes = useApexList()
  const plans = useApexes((state) => state.plans)
  useEffect(() => {
    for (const apex of apexes) if (plans[apex.thread] === undefined) void readPlan(apex.thread).catch(() => undefined)
  }, [apexes, plans])
  return useMemo(() => planAsksOf(apexes, plans), [apexes, plans])
}


/** How many of one Apex's plan lines wait on the person. */
export function usePlanNeedsCount(apex: Pick<ApexEntry, "thread"> | undefined): number {
  const plan = useApexes((state) => (apex ? state.plans[apex.thread] : undefined))
  return useMemo(() => (plan ? parsePlan(plan).sections.filter((section) => WAITING.test(section.name)).reduce((sum, section) => sum + section.items.filter((item) => !item.done).length, 0) : 0), [plan])
}

/** The person answers a question the Apex's plan asks them: their words go to the Apex, and the line leaves Needs you. */
export async function answerPlan(thread: string, section: string, index: number, answer: string): Promise<boolean> {
  const saved = await getMako().answerApexPlan(thread, section, index, answer).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in saved) {
    toast.error("Your answer didn't reach it", { description: saved.why })
    return false
  }
  applyApexPlan(thread, saved.text)
  return true
}

/** Each Apex's Between Apexes list as its host last said it (`mako:apex-between`), by Thread. */
const betweenStore = createStore<{ rows: Readonly<Record<string, readonly BetweenRow[]>> }>({ rows: {} })
export const useBetween = createHook(betweenStore)
export const betweenApexesStore = betweenStore

/** The reads under way, by Thread: the lines of one transcript that ask at once share one. */
const betweenReads = new Map<string, Promise<void>>()

/** Reads an Apex's Between Apexes list again; a host that can't say leaves the last one. */
export function loadBetween(thread: string): Promise<void> {
  if (!hasBridge()) return Promise.resolve()
  const reading = betweenReads.get(thread)
  if (reading) return reading
  const read = getMako().apexBetween(thread).catch(() => undefined).then((rows) => {
    if (rows) betweenStore.set({ rows: { ...betweenStore.get().rows, [thread]: rows } })
  }).finally(() => betweenReads.delete(thread))
  betweenReads.set(thread, read)
  return read
}

/**
 * One message of an Apex's Between Apexes list, by its key (a send's `request`, or the request a message came as):
 * what a transcript's line between Apexes says of where it stands. Read again whenever the Apex's conversation takes a
 * message, as the Overview's list is.
 */
export function useBetweenRow(conversation: string | undefined, key: string | undefined): BetweenRow | undefined {
  const thread = useAcpConversation(conversation, (state) => state?.threadId)
  const heard = useAcpConversation(conversation, (state) => state?.requests?.length ?? 0)
  useEffect(() => {
    if (thread && key) void loadBetween(thread)
  }, [thread, key, heard])
  return useBetween((state) => (thread && key ? state.rows[thread]?.find((row) => row.key === key) : undefined))
}

/**
 * The person sends a task another Apex handed this one back to it (`mako:apex-send-back`): their decision, past the
 * handback rule. Undefined once it went, else why it didn't.
 */
export async function sendBack(conversation: string, request: string): Promise<string | undefined> {
  const answer = await getMako().apexSendBack(conversation, request).catch((error: Error) => ({ refused: "unavailable" as const, why: error.message }))
  if ("refused" in answer) return answer.why
  const thread = acpStore.get().conversations[conversation]?.threadId
  if (thread) await loadBetween(thread)
  return undefined
}

/** The name of the Apex `ref` names (`apex:<ref>`: a handle, name or Thread), or `ref` itself while it isn't here. */
export function useApexNamed(ref: string | undefined): string | undefined {
  const apexes = useApexList()
  if (!ref) return undefined
  return apexes.find((apex) => apexNamedBy(apex, ref))?.name ?? ref
}

/** The person takes the description their Apex proposed: it's its description now, and the proposal goes. */
export async function takeProposedDescription(thread: string): Promise<boolean> {
  const answer = await getMako().useApexProposal(thread).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in answer) {
    toast(answer.why)
    return false
  }
  return true
}

/** × on a proposed description: it goes, and the Apex hears once that it was dismissed. */
export async function dismissProposedDescription(thread: string): Promise<void> {
  const answer = await getMako().dismissApexProposal(thread).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  if ("refused" in answer) toast(answer.why)
}
