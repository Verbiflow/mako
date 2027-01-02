import { placedView } from "@mako/host/contracts/placed-view"
import { cloudHold, cloudRecovery, releaseCloud } from "./cloud-recovery"
import { isHostReadTimeout } from "@/lib/quiet-retry"
import { rosterChildren } from "@mako/host/contracts/children"
import { LISTED_FINS, sameFins } from "@mako/protocol/thread-listing"
import { reconcileRoster } from "@/lib/native-roster"
import { acknowledgeComposerSettings } from "@/state/composer-settings"
import { playFeedback } from "@/state/feedback"
import { getMako, hasBridge } from "@/lib/bridge"
import type { ContinuationResolution, LiveBatch, LiveSnapshot, LiveSummary } from "@/lib/types"
import type { LivePermissionRequest } from "@mako/host/contracts/providers-acp"
import { acpStore, admitAcpConversations, awaitingPeerHistory, carriedFailureSeen, removeAcpConversation, replaceAcpConversation, updateAcpConversation, type AcpConversation, type LiveAcpConversation } from "@/state/acp-state"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { noteFinAsks, noteListedOutcome, syncThreadStatus } from "@/state/acp-live"
import { threadsStore } from "@/state/thread-store"
import { reduceLiveUpdates } from "@mako/sessions/live-content"
import { changesSession, expandLiveBatch, isCompactBatch, requestsAfter, sameListedFolder, sessionAfter, splicePage, unrepairedRead, type HeardLiveBatch, type LiveAhead } from "@mako/host/contracts/live-conversations"
import { laterPrompt, personPromptedAt, promptedAfter } from "@mako/host/contracts/worked-at"
import { projectAcp, projectLive, shownBlocks } from "@/state/live-projection"
import { windowShown } from "@/lib/window-shown"
import { reloadSelection } from "@/lib/reload-selection"
import { toast } from "sonner"
import { hasMessageReceipt, settleMessage, steerTaken } from "@/state/message-outbox"
import { listedDraftKey } from "@/state/drafts"
import { createHook, createStore } from "@/state/store"
import { openListed, openWhenListed } from "@/state/open-when-listed"
import { asWindow, type Origin } from "@/state/screen-origin"
import type { LiveListing } from "@mako/host/contracts/host-events-boot"
import { isHostReconnectingError, PEER_REFUSALS, peerReadRefusal, type PeerRefusal } from "@mako/host/contracts/host-connection"
import { prependLiveHistory, readLiveSnapshot, readLiveValue, retainLiveDetails, type LiveReadCause } from "@/state/live-history"
import { isHistoryExpired, olderLiveVersion, type LiveHistoryCursor, type LiveHistoryPage } from "@mako/host/contracts/live-history"
import { liveReadingSource, transcriptReaders } from "@/state/transcript-reading"
import { CATCHING_UP, readAgain, readAgainCount, whenReadAgain } from "@/state/transcript-owner"
import { closeLive, currentStarts, readsOut, readsSettled, readsSince, receiveLive, receiveLiveList, goneSince, unplacedReadAnswered, unplacedReadGoesOut, type ReadOut, type Received } from "@/state/live-door"

/** A read out, and how it went out. */
type Hydration = { answer: Promise<boolean>; reopened?: boolean; superseded?: boolean }
/**
 * Each conversation's read in flight, which a caller shares (`hydrateLive`) and what's asked again waits on (`rereads`).
 * One the person closed the conversation during is no longer it (`closeLiveConversation`).
 */
const fetching = new Map<string, Hydration>()
const pending = new Map<string, HeardLiveBatch[]>()

function readGoesOut(id: string): ReadOut {
  const asked = acpStore.get().conversations[id]
  const read: ReadOut = asked?.kind === "live" && asked.revision !== undefined ? { revision: asked.revision, ...(asked.epoch && { epoch: asked.epoch }) } : { revision: -1 }
  readsOut.set(id, (readsOut.get(id) ?? new Set()).add(read))
  return read
}

/**
 * The read is answered: whether what it says is past, older than what this window took meanwhile, or can't be placed
 * against it (a start it can't order, and not the one it last learned is current), when it isn't taken either, and
 * the current host is read afresh where this window still holds the conversation. `fresh`: it's that read's answer.
 */
function readAnswered(id: string, read: ReadOut, snapshot: Pick<LiveSnapshot, "revision" | "epoch" | "copy"> | null, fresh = false): boolean {
  const verdict = readVerdict(id, read, snapshot, fresh)
  return verdict !== "take" && verdict !== "waited"
}

/**
 * `readAnswered`'s verdict: `take` it; `waited` on, taken though the stream moved past it, since every batch since
 * waits on it here; `older` than what the window took of it while the read was out, and nothing else (what holds it
 * still takes only its view, `takeView`); or `past` altogether.
 */
function readVerdict(id: string, read: ReadOut, snapshot: Pick<LiveSnapshot, "revision" | "epoch" | "copy"> | null, fresh = false): "take" | "waited" | "older" | "past" {
  const out = readsOut.get(id)
  out?.delete(read)
  if (out && !out.size) readsOut.delete(id)
  readsSettled()
  if (!snapshot) return "take"
  // Of a conversation its host stopped listing here, or the person closed, while it was out: nothing the window holds,
  // nor brings back.
  if (read.unlisted || read.closed) return "past"
  // Behind a batch of its own start the stream sent while it was out: older, so a window that holds it keeps only its
  // view, and one that doesn't never takes it. Unless every batch after it, through the newest heard, waits on it
  // here: taken, it replays them (`takeSnapshot`), which brings it to where the stream is, as reading again would.
  const { heard } = read
  const overtaken = heard !== undefined && snapshot.epoch === heard.epoch && snapshot.revision < heard.revision
  if (overtaken && !waitsOn(id, heard.epoch, snapshot.revision, heard.revision)) return "older"
  const take = overtaken ? "waited" : "take"
  if (read.revision < 0) return take
  // A copy's revision is a timestamp. Even an older owner without an epoch supersedes it on reconnect.
  if (!read.moved && !snapshot.copy && acpStore.get().conversations[id]?.copy) return take
  const order = olderLiveVersion(snapshot, read)
  if (order === true) return "older"
  // A fresh read speaks for the current host only while nothing was taken since it was asked.
  if (order !== undefined || (fresh && !read.moved) || snapshot.epoch === currentStarts.get(id)) return take
  if (acpStore.get().conversations[id]) readAfresh(id)
  return "past"
}

/**
 * Whether the stream left the start `snapshot` is of while a read was out: the last batch it heard (`heard`) is of a
 * start `snapshot` can't be placed against (another data root's, or one without a generation; one of the same start
 * always can). The last batch by arrival is the stream's word: one host connection sends a conversation's batches in
 * the order its host made them, and a batch of another start is one its host sent after it restarted. The start
 * that's current decides only for a start that can't be ordered against what's held (`goesOn`, `readVerdict`,
 * `takeSnapshot`), so an answer whose start can be ordered against the stream's may say its own.
 */
function leftByStream(snapshot: Pick<LiveSnapshot, "revision" | "epoch">, heard: ReadOut["heard"]): boolean {
  return heard !== undefined && olderLiveVersion(snapshot, heard) === undefined
}

/**
 * Whether this window holds, waiting on a read of `id`, every batch of start `epoch` numbered after `revision` through
 * `through`: none taken, none dropped from the buffer (`applyBatch` keeps the newest 128).
 */
function waitsOn(id: string, epoch: string, revision: number, through: number): boolean {
  const waiting = new Set((pending.get(id) ?? []).flatMap((batch) => (batch.epoch === epoch ? [batch.revision] : [])))
  if (through - revision > waiting.size) return false
  for (let next = revision + 1; next <= through; next++) if (!waiting.has(next)) return false
  return true
}

/** Every read out of this conversation hears the revision it now stands at here. */
function noteTaken(id: string): void {
  const current = acpStore.get().conversations[id]
  if (current?.kind !== "live" || current.revision === undefined) return
  const taken = { revision: current.revision, ...(current.epoch && { epoch: current.epoch }) }
  for (const read of readsOut.get(id) ?? []) {
    if (read.revision >= 0 && olderLiveVersion(read, taken) === false) continue
    read.revision = taken.revision
    read.epoch = taken.epoch
    read.moved = true
  }
}

/** What a snapshot of the host's goes to once it's taken, with the answer it came in: by default, the door. */
type Take<Answer> = (snapshot: LiveSnapshot, answer: Answer) => void
const takeWhole = (snapshot: LiveSnapshot) => applyLiveSnapshot(snapshot)

/** A read out, from its ask to its answer: of conversation `id`, or of one only its answer names, out `since` then. */
interface LiveRead { id?: string; out?: ReadOut; since: number }

function openRead(id: string | undefined): LiveRead {
  return id === undefined ? { since: unplacedReadGoesOut() } : { id, since: readsSince(), out: readGoesOut(id) }
}

/** The read's answer is `snapshot`: its verdict (`readVerdict`, or past when its conversation was unlisted or closed since). */
function answerVerdict(read: LiveRead, snapshot: LiveSnapshot): "take" | "waited" | "older" | "past" {
  if (read.out && read.id === snapshot.session.id) {
    const verdict = readVerdict(read.id, read.out, snapshot)
    read.out = undefined
    return verdict
  }
  return goneSince(snapshot.session.id, read.since) ? "past" : "take"
}

/**
 * Takes a read's answer by its verdict: what's current goes to `take`; one only older than what the window took
 * goes to the door, which keeps of it only its view while the window holds the conversation (`takeSnapshot`'s stale
 * path, as a recapture or a renewed view needs); one that's past goes nowhere. One the batches since wait on goes to
 * `take` as well, and to the door if `take` left the window behind it: those batches start no read of their own while
 * a permanent failure is on record, so only taking it brings the window to where the stream is.
 */
function takeAnswer<Answer>(read: LiveRead, snapshot: LiveSnapshot, answer: Answer, take: Take<Answer>): void {
  const id = snapshot.session.id
  const left = read.out !== undefined && read.id === id && leftByStream(snapshot, read.out.heard)
  const verdict = answerVerdict(read, snapshot)
  takeLeft(id, left, () => {
    if (verdict === "take" || verdict === "waited") take(snapshot, answer)
    const held = acpStore.get().conversations[id]
    if ((verdict === "older" && held) || (verdict === "waited" && behind(held, snapshot))) applyLiveSnapshot(snapshot)
  })
}

/**
 * Conversations a read's answer of a start the stream left while it was out (`leftByStream`) is being taken for now:
 * what it says is taken as any answer is, but not that its start is current (`takeSnapshot`). The stream's word is
 * newer, and said current again, that start would make every batch of the stream's start that waits look past.
 */
const leftStarts = new Set<string>()

function takeLeft(id: string, left: boolean, take: () => void): void {
  if (!left) return take()
  leftStarts.add(id)
  try {
    take()
  } finally {
    leftStarts.delete(id)
  }
}

/**
 * Whether the door would take `snapshot` over what the window holds of it (`takeSnapshot`'s order): a conversation it
 * holds but not live (still starting), or at no revision, an older start or an older revision of the same one, or one
 * it can't place, as the account's copy is (its epoch names no start), which the door replaces with the device's own.
 * One at or past it isn't taken twice. Nothing the window doesn't hold: the read's own take decided that.
 */
function behind(held: AcpConversation | undefined, snapshot: LiveSnapshot): boolean {
  if (!held) return false
  if (held.kind !== "live" || held.revision === undefined) return true
  return olderLiveVersion({ revision: held.revision, ...(held.epoch && { epoch: held.epoch }) }, snapshot) !== false
}

function closeRead(read: LiveRead): void {
  if (read.out && read.id !== undefined) readAnswered(read.id, read.out, null)
  else if (read.id === undefined) unplacedReadAnswered()
  read.out = undefined
}

/**
 * The one read of a conversation's snapshot the window makes of its host, but `hydrateLive`'s (which keeps the same
 * record): `ask` (its snapshot, `readLiveSnapshot`, or an action that answers with it), a read of conversation `id`
 * out from the moment it's asked until it's answered, so what reaches the window meanwhile goes on its record
 * (`receiveLive`). The snapshot its answer holds (`snapshotOf`) goes to `take`, by default the door
 * (`applyLiveSnapshot`), unless it's past: older than what the window took meanwhile, of a start it can't place, or of
 * a Session its host stopped listing here, or the person closed, while it was out. `id` is undefined where the window
 * learns which conversation it is from the answer (a path's owner); one that names another (a fork, a capture) is
 * weighed by what was unlisted or closed while it was out (`goneSince`). Resolves with the answer, taken or not; an
 * ask that fails rejects, its read closed.
 */
export async function readLiveFrom<Answer>(id: string | undefined, ask: () => Promise<Answer>, snapshotOf: (answer: Answer) => LiveSnapshot | null | undefined, take: Take<Answer> = takeWhole): Promise<Answer> {
  const read = openRead(id)
  try {
    const answer = await ask()
    const snapshot = snapshotOf(answer)
    if (snapshot) takeAnswer(read, snapshot, answer, take)
    return answer
  } finally {
    closeRead(read)
  }
}

/** `readLiveFrom` for an ask that answers with the snapshot itself, or nothing. */
export function readLive<Answer extends LiveSnapshot | null | undefined>(id: string | undefined, ask: () => Promise<Answer>, take: Take<Answer> = takeWhole): Promise<Answer> {
  return readLiveFrom(id, ask, (answer) => answer, take)
}

/**
 * How the host goes on with the session at `path`, read as any snapshot is (`readLiveFrom`): one it already holds
 * (`attached`) is taken with the binding it answers on.
 */
export function readContinuation(path: string): Promise<ContinuationResolution> {
  return readLiveFrom(undefined, () => getMako().resolveContinuation(path), (resolved) => resolved.transport === "attached" ? resolved.snapshot : null,
    (snapshot, resolved) => applyLiveSnapshot(snapshot, resolved.transport === "attached" ? resolved.bindingId ?? null : null))
}

/** `readLive` for an ask whose answer is several conversations' snapshots (the rewinds a host recovers). */
export async function readLives(ask: () => Promise<readonly LiveSnapshot[]>): Promise<readonly LiveSnapshot[]> {
  const read = openRead(undefined)
  try {
    const snapshots = await ask()
    for (const snapshot of snapshots) takeAnswer(read, snapshot, snapshot, takeWhole)
    return snapshots
  } finally {
    closeRead(read)
  }
}

/**
 * A conversation's snapshot read back and taken, as an answer's receipt is (`answerLiveApproval`), unless it's past
 * (`readLive`). The snapshot either way, or null when there's none to read.
 */
export async function readBackLive(id: string): Promise<LiveSnapshot | null> {
  return readLive(id, () => readLiveSnapshot(id).catch(() => null))
}
// Invalid/oversized snapshots cannot be repaired by refetching on every token.
// Activation and reconnect retry them. Transient outages may recover on a later
// batch even if the independent event stream stayed connected throughout.
/**
 * Why each conversation's last view read failed. `waiting`: it was refused while this computer reads the account's
 * list again (`UNREPAIRED_READ`), so it's asked for again once the host names it, and a batch meanwhile doesn't ask.
 */
const failures = createStore({ byId: new Map<string, { description: string; transient: boolean; waiting?: true }>() })
export const useLiveFailures = createHook(failures)

/**
 * What the desk says of a conversation whose read failed or was refused, outside React (the scorecard's desk reads
 * it). A refused read records no failure: its conversation holds the refusal, said here in its own words.
 */
export function liveFailure(id: string): string | undefined {
  const held = acpStore.get().conversations[id]
  if (held?.kind === "live" && held.readRefusal) return PEER_REFUSALS[held.readRefusal]
  return failures.get().byId.get(id)?.description
}

export function retryLiveRead(id: string): void {
  if (failures.get().byId.get(id)?.transient) void hydrateLive(id, false, false, false, "retry")
}

/**
 * The revision from which every batch merged into the window in order. A view read at or after it holds the window's
 * history below the window as the window does: a batch that touched that history was buffered for a snapshot instead.
 */
const mergedSince = new Map<string, number>()
/**
 * A batch or the visible listing can be ahead of every snapshot the owner returns. Repeated reads
 * waiting for the same history back off. A different batch can still ask at once.
 */
const stuck = new Map<string, { waiting: HeardLiveBatch | "listing"; tries: number }>()

/** For each conversation whose view waits for the account's list (`waiting`), how to stop waiting for its naming. */
const viewWaits = new Map<string, () => void>()

function restoredLive(id: string): void {
  viewWaits.get(id)?.()
  viewWaits.delete(id)
  if (!failures.get().byId.has(id)) return
  const byId = new Map(failures.get().byId)
  byId.delete(id)
  failures.set({ byId })
  toast.dismiss(`live-restore:${id}`)
}

/**
 * Whether `incoming` continues the numbering `held` was built on. Revisions
 * compare only within one host epoch; across epochs the newer snapshot wins
 * outright, because the host that wrote it may have rewritten what it reopened
 * at the same revision.
 */
function sameEpoch(held: { epoch?: string } | undefined, incoming: { epoch?: string }): boolean {
  return held?.epoch === undefined || incoming.epoch === undefined || held.epoch === incoming.epoch
}

/** Conversations whose next read is the current host's word, asked for when a reply couldn't be placed. */
const freshReads = new Set<string>()

/** A reply this window couldn't place against what it holds: it isn't taken, and the current host is asked afresh. */
function readAfresh(id: string): void {
  freshReads.add(id)
  if (fetching.has(id)) rereads.set(id, "unplaced")
  else void hydrateLive(id, true, false, false, "unplaced")
}

/** Where the history on screen begins, when it is a window the host paged. */
function windowStart(conversation: AcpConversation | undefined): LiveHistoryCursor | undefined {
  return conversation?.kind === "live" && conversation.hydrated && conversation.history
    ? { blocks: conversation.history.blockStart, base: conversation.base?.start ?? 0 }
    : undefined
}

function reachesEarlier(left: LiveHistoryCursor, right: LiveHistoryCursor): boolean {
  return left.blocks < right.blocks || left.base < right.base
}

/**
 * Whether taking `snapshot` would drop history the reader has on screen. A
 * snapshot answering an action carries only the newest window, and a refresh
 * asked for the window as it stood when it left, before a page the reader
 * loaded meanwhile. `covers` is the window the read was asked for: history
 * the host chose not to return for that window is its call to make.
 */
function dropsLoadedHistory(existing: AcpConversation | undefined, snapshot: LiveSnapshot, covers?: LiveHistoryCursor): boolean {
  const held = windowStart(existing)
  if (!held || !snapshot.history || !sameEpoch(existing, snapshot)) return false
  const incoming = { blocks: snapshot.history.blockStart, base: snapshot.base?.start ?? held.base }
  return reachesEarlier(held, incoming) && (!covers || reachesEarlier(held, covers))
}

/** A snapshot taken in (a read's, or an action's answer), through the door (`receiveLive`). */
export function applyLiveSnapshot(snapshot: LiveSnapshot, replyBindingId?: string | null, covers?: LiveHistoryCursor, fresh = false): void {
  receiveLive(snapshot.session.id, { from: "answer" }, () => takeSnapshot(snapshot, replyBindingId, covers, fresh))
}

function takeSnapshot(snapshot: LiveSnapshot, replyBindingId?: string | null, covers?: LiveHistoryCursor, fresh = false): void {
  restoredLive(snapshot.session.id)
  if (snapshot.history?.pagedRequests) for (const id of snapshot.history.earlierRequests) settleMessage(id, true)
  for (const request of snapshot.requests) settleMessage(request.id, true)
  for (const transfer of snapshot.control?.transfers ?? []) settleMessage(transfer.input.id, true)
  for (const action of snapshot.control?.actions ?? []) if (steerTaken(action)) settleMessage(action.input.id, true)
  const id = snapshot.session.id
  const existing = acpStore.get().conversations[id]
  // Older than what this window holds of it, shown or only listed (it was let go of, and its revision kept): a read the
  // stream overtook, or one answered by a start of its host older than the one it holds.
  // What a copy in the account said is no start of a host: the device itself, back, always says more.
  const order = existing?.kind === "live" && existing.revision !== undefined && !(existing.copy && !snapshot.copy)
    ? olderLiveVersion(snapshot, { revision: existing.revision, ...(existing.epoch && { epoch: existing.epoch }) })
    : false
  // One it can't place (a start without a generation, or another data root's) never replaces what it holds, unless
  // it's of the start it last learned the conversation is of now, or the answer to the fresh read asked for it.
  if (order === undefined && !fresh && snapshot.epoch !== currentStarts.get(id)) return readAfresh(id)
  const stale = order === true
  const narrower = !stale && dropsLoadedHistory(existing, snapshot, covers)
  if (stale || narrower) {
    if (replyBindingId !== undefined && existing) updateAcpConversation(id, (current) => ({ ...current, replyBindingId: replyBindingId ?? undefined }))
    if (stale && existing?.kind === "live") {
      if (existing.hydrated) takeView(existing, snapshot)
      dropHeld(existing)
    }
    // The same state, read again over the range on screen, replaces it whole; one on screen not yet read is read again.
    if (narrower || (stale && acpStore.get().activeKey === id && !existing?.hydrated)) rereadLive(id, narrower ? "narrower" : "stale")
    return
  }
  const pendingPrompts = existing?.pendingPrompts?.filter((prompt) => !hasMessageReceipt(snapshot, prompt.id))
  const observedChange = existing?.kind === "live" && sameEpoch(existing, snapshot) &&
    pending.get(id)?.some(batch => sameEpoch(batch, snapshot) && batch.revision > (existing.revision ?? 0) && batch.revision <= snapshot.revision)
  snapshot = retainLiveDetails(snapshot)
  replaceAcpConversation(id, {
    key: id,
    replyBindingId: replyBindingId === undefined ? existing?.replyBindingId : replyBindingId ?? undefined,
    draftKey: existing?.draftKey ?? (snapshot.elsewhere === undefined ? listedDraftKey(id, snapshot.threadPath) : id),
    harness: snapshot.session.harness,
    cwd: snapshot.session.cwd,
    title: snapshot.session.title,
    threadPath: snapshot.threadPath,
    elsewhere: snapshot.elsewhere ?? existing?.elsewhere,
    accountListed: existing?.accountListed,
    elsewhereKind: snapshot.elsewhereKind ?? (snapshot.elsewhere === undefined ? existing?.elsewhereKind : undefined),
    placedOn: existing?.placedOn,
    via: existing?.via,
    // Read from its copy, its device is still off; a snapshot from the device itself says it's back.
    quietSince: snapshot.copy ? existing?.quietSince : undefined,
    quietWhy: snapshot.copy ? existing?.quietWhy : undefined,
    cloudContinue: snapshot.copy ? existing?.cloudContinue : undefined,
    // The Thread's name and when it last moved are the account's list's word, which a snapshot read from its owner
    // doesn't repeat: kept from the listing, so the rail row doesn't fall back to the Session's title once it's opened.
    threadTitle: snapshot.threadTitle ?? existing?.threadTitle,
    movedAt: snapshot.movedAt ?? existing?.movedAt,
    // A live journal can carry a project label but only the account listing binds the device.
    rail: existing?.rail?.source ? existing.rail : snapshot.rail ?? existing?.rail,
    workspaceProof: existing?.kind === "live" ? existing.workspaceProof : undefined,
    promptedAt: laterPrompt(personPromptedAt(snapshot.requests, snapshot.control?.actions), snapshot.promptedAt ?? existing?.promptedAt),
    threadId: snapshot.threadId ?? existing?.threadId,
    sessionId: snapshot.sessionId ?? existing?.sessionId,
    parent: snapshot.parent ?? existing?.parent,
    // A copy has no roster. Its account row still gives the Session's place, Fins and possibly a fuller count.
    order: snapshot.order ?? existing?.order,
    children: snapshot.children ?? (existing?.elsewhere !== undefined ? existing.children : undefined),
    fins: snapshot.fins ?? existing?.fins,
    createdAt: snapshot.createdAt,
    updatedAt: Date.now(),
    kind: "live",
    session: snapshot.session,
    nativePaths: snapshot.control?.bindings.flatMap((binding) =>
      binding.path ? [binding.path] : []
    ),
    control: snapshot.control,
    nativeAgents: snapshot.nativeAgents,
    goal: snapshot.goal,
    side: snapshot.side,
    turnWait: snapshot.turnWait,
    suggestion: snapshot.suggestion,
    requests: snapshot.requests,
    harnessTurns: snapshot.harnessTurns,
    spentThrough: snapshot.spentThrough,
    pendingPrompts,
    base: snapshot.base,
    baseSource: snapshot.baseSource,
    historyFailure: snapshot.historyFailure,
    baseCoveredBlocks: snapshot.baseCoveredBlocks,
    blocks: snapshot.blocks,
    revision: snapshot.revision,
    epoch: snapshot.epoch ?? (existing?.copy ? undefined : existing?.epoch),
    activityAt: snapshot.activityAt,
    nativeActivity: snapshot.nativeActivity,
    history: snapshot.history,
    copy: snapshot.copy,
    hydrated: true,
    projection: projectLive(snapshot, existing?.projection ?? existing?.behind, pendingPrompts),
    ...shownApprovals(snapshot.copy ? undefined : snapshot.permissions),
    queued: snapshot.requests.filter(
      (request) => request.status === "queued" || request.status === "held"
    ),
    hiddenUserPrompt: null,
    sending: false,
    stop: existing?.kind === "live" ? existing.stop : undefined,
    canceling: existing?.kind === "live" && existing.canceling,
    failureSeen: carriedFailureSeen(
      existing?.kind === "live" ? existing : undefined,
      snapshot.session
    ),
  })
  const restored = acpStore.get().conversations[id]
  if (observedChange) notifyCompletion(existing.requests, snapshot.requests)
  if (restored?.kind === "live") acknowledgeComposerSettings(restored)
  if (restored?.kind === "live")
    syncThreadStatus(
      restored,
      existing?.kind === "live" ? existing.session.status : "starting",
      existing?.threadPath,
      observedChange ? undefined : "hydrate"
    )
  mergedSince.set(id, snapshot.revision)
  // Its start is current now. What waited for it: its own start's batches, then any of a newer start or of the one the
  // stream last said, which go on after it (a reply of a start it can't order is then placed by a fresh read). One of a
  // start older than it, or one it can't order that the stream has since left, is past: replayed, it would ask this
  // host for a snapshot in its numbering, which never comes, and again after every answer.
  const said = currentStarts.get(id)
  if (snapshot.epoch && !leftStarts.has(id)) currentStarts.set(id, snapshot.epoch)
  const buffered = (pending.get(id) ?? []).filter((batch) => sameEpoch(snapshot, batch) || goesOn(batch, snapshot, said))
  pending.delete(id)
  for (const batch of buffered) applyLiveBatch(batch, true)
  noteTaken(id)
  // An answer its Fins heard while this window held a gap, or held the Session not at all, takes back what was said; an
  // ask that came meanwhile is said, quietly, as its own approval is (`syncThreadStatus`).
  const read = acpStore.get().conversations[id]
  if (read?.kind === "live") noteFinAsks(read, true)
}

/**
 * A snapshot the stream overtook: the window holds newer content than it, but it names a view the host holds. When
 * every batch since it merged in order and its history reaches back as far as the window's, that view holds the
 * window's earlier history, released turns and full outputs exactly, so reads go to it rather than to a view the host
 * let go. Without this, a window reading a conversation that streams could never replace a view the host let go.
 */
function takeView(existing: Extract<AcpConversation, { kind: "live" }>, snapshot: LiveSnapshot): void {
  const since = mergedSince.get(existing.key)
  const view = snapshot.history
  if (!existing.history || !view || existing.history.pagedRequests || view.pagedRequests || since === undefined || since > snapshot.revision || view.token === existing.history.token ||
      (existing.base && (!snapshot.base || snapshot.base.start > existing.base.start)))
    return
  updateAcpConversation(existing.key, (current) => current.kind === "live" && current.history
    ? { ...current, history: { ...current.history, token: view.token } } : current)
}

/**
 * Whether a batch that waited on a snapshot of another start goes on after it: one of a newer start, or one of a start
 * it can't order that is the one the window last learned the conversation is of (`said`), the stream's latest word.
 */
function goesOn(batch: { epoch?: string; revision: number }, held: { epoch?: string; revision: number }, said: string | undefined): boolean {
  const order = olderLiveVersion(batch, held)
  return order === false || (order === undefined && batch.epoch === said)
}

/**
 * Buffered batches the window already holds wait for nothing, nor do those of another start that are past (`goesOn`);
 * only one past what it holds asks for a newer snapshot.
 */
function dropHeld(existing: Extract<AcpConversation, { kind: "live" }>): void {
  const held = { revision: existing.revision ?? 0, ...(existing.epoch && { epoch: existing.epoch }) }
  const waiting = pending.get(existing.key)?.filter((batch) =>
    sameEpoch(existing, batch) ? batch.revision > held.revision : goesOn(batch, held, currentStarts.get(existing.key)))
  if (waiting?.length) pending.set(existing.key, waiting)
  else pending.delete(existing.key)
}

/**
 * A watched device stream missed events. Check the view even if the relay last heard an older revision.
 * The owner may confirm it unchanged. A read already in flight predates the gap, so check once more after it.
 */
export function refreshAfterGap(id: string): void {
  receiveLive(id, { from: "said" }, () => {
    const state = acpStore.get()
    const held = state.conversations[id]
    if (held?.kind !== "live" || held.elsewhere === undefined || held.readRefusal) return
    if (held.hydrated || state.activeKey === id || fetching.has(id)) rereadLive(id, "gap")
  })
}

/** Refreshes that must run again once the one in flight lands, over the window on screen by then, and why. */
const rereads = new Map<string, LiveReadCause>()

/** A notification can overtake the snapshot that opened this copy. Recheck focus
 * after that read lands, and let the normal read choose the best available source. */
export function refreshSelectedCopy(id: string): void {
  const { activeKey, conversations } = acpStore.get()
  const held = conversations[id]
  if (activeKey !== id || held?.kind !== "live" || held.readRefusal || !document.hasFocus() || document.visibilityState !== "visible") return
  if (fetching.has(id)) {
    if (!rereads.has(id)) rereads.set(id, "copy-changed")
  } else if (held.copy) void hydrateLive(id, false, false, false, "copy-changed")
}

function rereadLive(id: string, why: LiveReadCause): void {
  if (fetching.has(id)) rereads.set(id, why)
  else void hydrateLive(id, false, false, false, why)
}

/**
 * Originals need a new view. For a released turn the host can confirm the view we read, so one turn comes back
 * without bringing every cold turn back with it. A batch can move entries under that view, so only ask before
 * any have merged. A remote read keeps the single round trip for a small window.
 */
export async function recaptureLive(id: string, turn?: { isCurrent: () => boolean }): Promise<void> {
  await fetching.get(id)?.answer
  if (turn && !turn.isCurrent()) return
  const held = acpStore.get().conversations[id]
  const covers = windowStart(held)
  const confirm = turn && held?.kind === "live" && !held.elsewhere && !held.copy && !placedView(id) &&
    held.revision !== undefined && mergedSince.get(id) === held.revision
  await readLiveFrom(id, () => confirm ? readLiveSnapshot(id, true) : readLiveSnapshot(id),
    (snapshot) => snapshot && !("kind" in snapshot) && (!turn || turn.isCurrent()) ? snapshot : null,
    (snapshot) => applyLiveSnapshot(snapshot, undefined, covers))
}

/** A read already in flight may predate the Stop. A status check must see a fresh answer. */
export async function refreshAfterStop(id: string): Promise<boolean> {
  const previous = fetching.get(id)
  if (previous) await previous.answer
  return hydrateLive(id, false, false, false, "stop")
}

/** Only an explicit status check can lift a hold. Never release a queued write as part of the check. */
export async function checkCloudStatus(id: string): Promise<void> {
  const held = cloudRecovery(id)
  if (!held) return
  // An earlier read could have left before the hold. A newer refusal always wins over this check.
  const previous = fetching.get(id)
  if (previous) await previous.answer
  if (cloudRecovery(id) === held && await hydrateLive(id, true, true, false, "status-check") && cloudRecovery(id) === held)
    releaseCloud(id)
}

/** A return to a Thread can share a successful read. If that read fails, the new open still needs its own. */
export function refreshOnOpen(id: string): void {
  const existing = fetching.get(id)
  if (existing) existing.reopened = true
  else void hydrateLive(id, false, false, true, "open")
}

/**
 * A read sent before the owner came back cannot confirm the state of the new connection. A repair's naming (`named`)
 * is the exception for a read out while this window waits for that very naming (`waitForNaming`): the host answers
 * it only once the conversation is repaired, which is all the naming says, and refuses it otherwise, which asks
 * again. Reading it again would only read the same view twice. Such a read was sent while it waited: the wait begins
 * in the refusal of the one read out before, and reads go out one at a time.
 */
function supersedeHydration(id: string, named = false): void {
  const existing = fetching.get(id)
  if (existing && !(named && failures.get().byId.get(id)?.waiting)) existing.superseded = true
}

export function refreshReconnectedOwner(id: string): Promise<boolean> {
  supersedeHydration(id)
  return hydrateLive(id, false, false, false, "reconnect")
}

/**
 * Where a window keeps the newest page of each conversation it reads, for its next visit (the web's IndexedDB,
 * `kept-pages.ts`): told each page a read of the head took in. Unset, nothing is kept.
 */
let keptPages: ((page: LiveSnapshot) => void) | undefined

/** Keeps every newest page read through `keep` until the returned function is called. */
export function keepLivePages(keep: (page: LiveSnapshot) => void): () => void {
  keptPages = keep
  return () => {
    if (keptPages === keep) keptPages = undefined
  }
}

/**
 * A page this window kept from an earlier visit, drawn while the read that opens the conversation is out, as a copy's
 * preview is: the stream's cursor, pending messages and hydration are left alone, so the owner's snapshot replaces it
 * whole. Nothing is drawn over a transcript already shown, or once that read has answered.
 */
export function previewKeptPage(id: string, page: LiveSnapshot): boolean {
  const current = acpStore.get().conversations[id]
  if (current?.kind !== "live" || current.hydrated || current.readRefusal || current.blocks.length || !fetching.has(id)) return false
  if (page.session.id !== id || (current.threadId && page.threadId !== current.threadId)) return false
  receiveLive(id, { from: "answer" }, () => replaceAcpConversation(id, {
    ...current, base: page.base, blocks: page.blocks,
    projection: projectLive(page, current.projection, current.pendingPrompts),
  }))
  return true
}

/**
 * Records that conversation `id`'s view waits for the account's list, until it's said readable again past `askedAt`
 * (the count its read began at): then the wait ends, and a view still not held is asked for again.
 */
function waitForNaming(id: string, askedAt: number): void {
  viewWaits.get(id)?.()
  failures.set({ byId: new Map(failures.get().byId).set(id, { description: CATCHING_UP, transient: false, waiting: true }) })
  viewWaits.set(id, whenReadAgain(id, askedAt, () => {
    viewWaits.delete(id)
    if (!failures.get().byId.get(id)?.waiting) return
    restoredLive(id)
    const held = acpStore.get().conversations[id]
    if (held?.kind === "live" && !held.hydrated && acpStore.get().activeKey === id) void hydrateLive(id, false, false, false, "listing")
  }))
}

export async function hydrateLive(id: string, quiet = false, checkHold = false, opening = false, why: LiveReadCause = "asked", confirmCopy?: LiveSnapshot): Promise<boolean> {
  if (!hasBridge() || (!checkHold && cloudHold(id))) return false
  const existing = fetching.get(id)
  if (existing) return existing.answer
  if (failures.get().byId.get(id)?.transient) restoredLive(id)
  const askedAt = readAgainCount(id)
  let restored = false
  let missing: "listing" | undefined
  const covers = windowStart(acpStore.get().conversations[id])
  // The current host's word, asked for because a reply couldn't be placed: taken, whatever its start.
  const fresh = freshReads.delete(id)
  const since = readsSince()
  const read = readGoesOut(id)
  // A saved reading page gives us something to draw while the owner answers. Leave the
  // stream cursor, pending messages and hydration state alone until the live snapshot. One the person closed the
  // Session during is no picture of it held again, and nothing would clear it (`finally` settles nothing then).
  const preview = (page: LiveSnapshot) => {
    const current = acpStore.get().conversations[id]
    if (read.unlisted || read.closed || hydration.superseded || current?.kind !== "live" || current.readRefusal) return false
    if (!current.hydrated && !read.moved)
      receiveLive(id, { from: "answer" }, () => replaceAcpConversation(id, {
        ...current, base: page.base, blocks: page.blocks, copy: page.copy,
        projection: projectLive(page, current.projection, current.pendingPrompts),
      }))
    return true
  }
  // Only the immediate reread can use this answer. Closing, superseding or unlisting the
  // conversation discards it along with this hydration.
  let candidate: LiveSnapshot | undefined
  const requested = checkHold ? readLiveSnapshot(id, "check", undefined, undefined, why) : readLiveSnapshot(id, true, undefined, opening && !fresh ? preview : undefined, why, fresh ? confirmCopy : undefined)
  const answer = requested
    .then((snapshot) => {
      if (hydration.superseded || read.unlisted || read.closed) return false
      restored = true
      // Its canonical answer may name another conversation. Weigh that conversation's retirement before settling
      // the requested read: settling the last read clears the record of what went (unlisted or closed) while it was out.
      const gone = snapshot && !("kind" in snapshot) && goneSince(snapshot.session.id, since)
      // Taken newer meanwhile, held still or not (let go of, or no longer listed): that's newer than what it says.
      if (readAnswered(id, read, snapshot && !("kind" in snapshot) ? snapshot : null, fresh) || gone) {
        if (why === "copy-changed" && !read.moved && snapshot && !("kind" in snapshot) &&
            snapshot.copy && snapshot.history && snapshot.epoch && snapshot.session.id === id) candidate = snapshot
        if (!acpStore.get().conversations[id]) pending.delete(id)
        restoredLive(id)
        const state = acpStore.get()
        if (state.activeKey === id && state.conversations[id]?.hydrated === false) missing = "listing"
        return false
      }
      if (snapshot && "kind" in snapshot) {
        restoredLive(id)
        const held = acpStore.get().conversations[id]
        if (held?.kind === "live") dropHeld(held)
      }
      else if (snapshot) {
        const left = snapshot.session.id === id && leftByStream(snapshot, read.heard)
        takeLeft(id, left, () => applyLiveSnapshot(snapshot, undefined, covers, fresh && !read.moved))
        if (!snapshot.copy) keptPages?.(snapshot)
      }
      else {
        pending.delete(id)
        // A listed Session can outlive a readable journal. Its status alone cannot
        // satisfy the first read or justify another request on every stream frame.
        if (awaitingPeerHistory(acpStore.get().conversations[id]))
          failures.set({ byId: new Map(failures.get().byId).set(id, { description: "No history returned", transient: false }) })
        else restoredLive(id)
      }
      return snapshot !== null && (!checkHold || !("kind" in snapshot) && snapshot.session.id === id)
    })
    .catch((error) => {
      const description = error instanceof Error ? error.message : String(error)
      // Of a Session no longer listed here, or closed by the person: nothing to refresh, so nothing to say or record.
      if (read.unlisted || read.closed || hydration.superseded) return false
      if (cloudHold(id)) {
        restoredLive(id)
        return false
      }
      // Refused while this computer reads the account's list again (`UNREPAIRED_READ`): nothing failed that the person
      // can mend. The window keeps what it holds, says it's catching up where it holds nothing, and asks again once the
      // host names the conversation, or reaches a host again or changes account (`whenReadAgain`), not on each batch.
      if (unrepairedRead(description)) {
        console.warn(`A conversation's view waits for the account's list ${JSON.stringify({ id, why, error: description })}`)
        // Named since it went out (a read sent while this window waited, which the naming left be): the naming it would
        // wait for has come, so it's read again once this read settles, as one superseded is, if it's still on screen.
        // Off screen nothing waits on it: opening it, or a batch it can't merge, reads it then.
        if (readAgainCount(id) === askedAt) waitForNaming(id, askedAt)
        else if (acpStore.get().activeKey === id) hydration.superseded = true
        return false
      }
      const refusal = peerReadRefusal(description)
      const current = acpStore.get().conversations[id]
      if (refusal && current?.kind === "live" && current.elsewhere) {
        // A buffered batch can move the stream before the first page arrives. It cannot prove
        // access. A new listing supersedes the read above and a newer page wins here.
        if (!read.moved || !current.hydrated) refuseTranscript(id, current, refusal)
        return false
      }
      const previous = failures.get().byId.get(id)
      // A single read can time out while the event stream keeps going. Keep the transcript and let the next
      // batch, a wake or the reader ask again. A failure in another pane never takes over this one.
      const transient = error instanceof Error && (isHostReadTimeout(error) || isHostReconnectingError(error))
      if (transient && read.moved && acpStore.get().conversations[id]?.hydrated && !pending.has(id)) return false
      if (transient && hydration.reopened && acpStore.get().activeKey === id) {
        rereadLive(id, "timed-out")
        return false
      }
      const visible = !quiet || hydration.reopened
      if (visible && !transient && previous?.description !== description)
        toast.error("Conversation could not refresh", { id: `live-restore:${id}`, description })
      // A quiet probe must not consume the user's first visible error.
      failures.set({ byId: new Map(failures.get().byId).set(id, { description: !visible && !transient ? previous?.description ?? "" : description, transient }) })
      return false
    })
    .finally(() => {
      readAnswered(id, read, null)
      if (fetching.get(id) === hydration) fetching.delete(id)
      // Closed while it was out: what reads the Session now, if it was opened again, is another read's to settle.
      if (read.closed) return
      const shown = acpStore.get().conversations[id]
      if (shown?.kind === "live" && shown.copy?.preview && !read.unlisted)
        replaceAcpConversation(id, { ...shown, copy: { ...shown.copy, preview: undefined } })
      if (hydration.superseded && !read.unlisted) {
        // The replacement also covers any gap or earlier page that arrived during the old read.
        rereads.delete(id)
        return
      }
      // A move can re-list the same ID before its old read fails. The retired caller still gets false.
      if (read.unlisted && hydration.reopened) missing = "listing"
      // Unlisting cleared the old queue. Any batches waiting now belong to a subsequent listing.
      const waiting = (restored || read.unlisted) ? pending.get(id)?.[0] ?? missing : undefined
      const queued = rereads.get(id)
      if (!rereads.delete(id) && !waiting) {
        stuck.delete(id)
        // Its last read settled: one read only to catch up goes back to being listed, unless it's on screen now.
        if (releaseWhenRead.delete(id) && acpStore.get().activeKey !== id) unloadLive(id)
      } else {
        const held = stuck.get(id)
        const tries = waiting && held?.waiting === waiting ? held.tries + 1 : 0
        const retry = waiting && { waiting, tries }
        if (retry) stuck.set(id, retry)
        if (tries >= 5) {
          // A stale owner may answer indefinitely behind the very same batch. A new event, explicit retry or a
          // reconnect can advance it. Polling the same snapshot forever cannot.
          stuck.delete(id)
          failures.set({ byId: new Map(failures.get().byId).set(id, { description: "Waiting for newer conversation history", transient: true }) })
          return
        }
        const again = () => {
          if (retry && stuck.get(id) !== retry) return
          if (waiting === "listing" && (acpStore.get().activeKey !== id || acpStore.get().conversations[id]?.hydrated)) {
            stuck.delete(id)
            return
          }
          if (queued === "copy-changed" && !waiting) return refreshSelectedCopy(id)
          if (acpStore.get().conversations[id]) void hydrateLive(id, false, false, false, queued ?? (waiting === "listing" ? "listing" : "behind"),
            queued === "unplaced" && !waiting ? candidate : undefined)
        }
        if (tries === 0) queueMicrotask(again)
        else setTimeout(again, Math.min(8_000, 125 * 2 ** tries))
      }
    })
    .then((result) => {
      if (!hydration.superseded) return result
      // Closed while it was out: the Session held now, if it was opened again, is read by what opened it.
      if (read.unlisted || read.closed || !acpStore.get().conversations[id]) return false
      return hydrateLive(id, quiet && !hydration.reopened, false, false, "superseded")
    })
  const hydration: Hydration = { answer }
  fetching.set(id, hydration)
  return answer
}

/**
 * The person closes conversation `id` (`closeLive`). A read of it out now answers for nothing, so it's no longer the
 * Session's read in flight: an open that follows reads the Session itself, and a batch, a reread or a fresh read of
 * the Session listed or opened again goes on as if no read were out. What was asked again of the closed read goes with
 * it, and its end, however late, settles nothing of what reads the Session then (`hydrateLive`).
 */
export function closeLiveConversation(id: string, take: () => void): void {
  fetching.delete(id)
  rereads.delete(id)
  closeLive(id, take)
}

/** Listed Sessions read again whole (`refreshListed`), to be let go again once their last read settles. */
const releaseWhenRead = new Set<string>()

/**
 * A listed Session read again whole, quietly, and let go again unless it's on screen by then: once the last read it
 * takes settles, since one that answers before batches it overtook is read again (`hydrateLive`).
 */
function refreshListed(id: string, why: LiveReadCause): void {
  if (fetching.has(id)) return
  releaseWhenRead.add(id)
  void hydrateLive(id, true, false, false, why)
}

/**
 * Put a loaded conversation back the way boot listed it: its session,
 * requests and status stay and keep following batches, its transcript goes
 * and is read again, the newest window as the host pages it, when it is
 * shown. False while a read of it is in flight.
 */
export function unloadLive(id: string): boolean {
  const current = acpStore.get().conversations[id]
  if (current?.kind !== "live" || !current.hydrated || fetching.has(id)) return false
  releaseTranscript(id, current)
  return true
}

/** Retire in-flight reads through the same door as a withdrawal, but keep the rail row and draft. */
function refuseTranscript(id: string, current: LiveAcpConversation, reason: PeerRefusal): void {
  receiveLive(id, { from: "said", unlisted: true }, () => {
    const read = fetching.get(id)
    if (read) read.reopened = false
    rereads.delete(id)
    restoredLive(id)
    releaseTranscript(id, {
      ...current, readRefusal: reason, copy: undefined, quietSince: undefined, quietWhy: undefined,
      permission: null, control: undefined, requests: undefined, queued: [], nativeAgents: undefined,
      ahead: undefined, session: { ...current.session, connection: "disconnected" }, revision: undefined, epoch: undefined,
    })
  })
}

function releaseTranscript(id: string, current: LiveAcpConversation): void {
  pending.delete(id)
  mergedSince.delete(id)
  stuck.delete(id)
  placesRead.delete(id)
  replaceAcpConversation(id, {
    ...current,
    hydrated: false,
    blocks: [],
    base: undefined,
    baseCoveredBlocks: undefined,
    history: undefined,
    releasedReceipts: current.requests && current.history?.pagedRequests ? current.history.earlierRequests : undefined,
    projection: undefined,
    behind: undefined,
    releasedTurns: undefined,
  })
}

// A whole roster, including the last Fin leaving, supersedes the account row. An explicit empty list
// keeps an older Session's copy from taking over until the owner lists this Session again.
function batchRoster(batch: LiveBatch, current: LiveAcpConversation) {
  if (!batch.nativeAgents) return undefined
  const nativeAgents = reconcileRoster(current.nativeAgents, batch.nativeAgents)
  if (current.elsewhere === undefined || rosterChildren(nativeAgents).length) return { nativeAgents }
  return { nativeAgents, children: undefined, fins: current.fins?.length === 0 ? current.fins : [] }
}

function batchApprovals(batch: LiveBatch, current: LiveAcpConversation): Pick<LiveAcpConversation, "permission" | "approvalsBehind"> {
  if (current.copy || current.quietSince !== undefined) return shownApprovals(undefined)
  return batch.permissions ? shownApprovals(batch.permissions) : { permission: current.permission, approvalsBehind: current.approvalsBehind }
}

/** The first approval is the card; the rest wait behind it, counted so the person knows more are coming. */
function shownApprovals(permissions: readonly LivePermissionRequest[] | undefined): Pick<LiveAcpConversation, "permission" | "approvalsBehind"> {
  return { permission: permissions?.[0] ?? null, approvalsBehind: permissions && permissions.length > 1 ? permissions.length - 1 : undefined }
}

function batchNativeActivity(batch: LiveBatch, current: { nativeActivity?: LiveSnapshot["nativeActivity"] }): LiveSnapshot["nativeActivity"] {
  return batch.nativeActivity === undefined ? current.nativeActivity : (batch.nativeActivity ?? undefined)
}

function batchGoal(batch: LiveBatch, current: { goal?: LiveSnapshot["goal"] }): LiveSnapshot["goal"] {
  return batch.goal === undefined ? current.goal : (batch.goal ?? undefined)
}

function batchSide(batch: LiveBatch, current: { side?: LiveSnapshot["side"] }): LiveSnapshot["side"] {
  return batch.side === undefined ? current.side : (batch.side ?? undefined)
}

function batchTurnWait(batch: LiveBatch, current: { turnWait?: LiveSnapshot["turnWait"] }): LiveSnapshot["turnWait"] {
  return batch.turnWait === undefined ? current.turnWait : (batch.turnWait ?? undefined)
}

function batchSuggestion(batch: LiveBatch, current: { suggestion?: LiveSnapshot["suggestion"] }): LiveSnapshot["suggestion"] {
  return batch.suggestion === undefined ? current.suggestion : (batch.suggestion ?? undefined)
}

function batchHistoryFailure(batch: LiveBatch, current: { historyFailure?: string }): string | undefined {
  return batch.historyFailure === undefined ? current.historyFailure : (batch.historyFailure ?? undefined)
}

/**
 * A batch as its host sent it, whole or in the compact live form (`expandLiveBatch`, the one reading of that form the
 * desk's windows and the web client share). A compact batch is read against what this window holds only where it holds
 * the revision before it; held anywhere else (buffered, out of order, another epoch) it waits as it came and is read
 * when it's next in line, so a snapshot taken meanwhile is what it's read against.
 */
export function applyLiveBatch(heard: HeardLiveBatch, replayed = false): void {
  // Heard on the stream, it's its host's own word; one that waited on a snapshot, replayed after it, was heard already.
  receiveLive(heard.id, replayed ? { from: "answer" } : { from: "said", revision: heard.revision, ...(heard.epoch && { epoch: heard.epoch }) }, () => takeBatch(heard))
}

/**
 * What the host said a conversation's next batch will add to its last block (`LiveAhead`): drawn at once on this
 * machine's windows, which hear it every paint frame while the batches keep the pace every device and the journal
 * share. Only where this window shows the conversation, on screen and seen, at the revision it names; anywhere else
 * the batch says it, and nothing is set.
 * Nothing the window holds of the conversation changes: `blocks` and `revision` stay the last batch's.
 */
export function applyLiveAhead(ahead: LiveAhead): void {
  // It exists only to be painted, and a hidden window paints nothing: the batch that follows says the same text.
  if (!windowShown()) return
  const current = acpStore.get().conversations[ahead.id]
  if (current?.kind !== "live" || !current.hydrated || !sameEpoch(current, ahead) || current.revision !== ahead.revision) return
  if (current.ahead?.revision === ahead.revision && current.ahead.more === ahead.more) return
  // One that isn't on screen draws nothing, so it keeps nothing of this: every paint frame it was a change to the
  // store that every reader of it woke for, to hold text its next batch says anyway.
  if (acpStore.get().activeKey !== ahead.id) return
  const next = { ...current, ahead: { revision: ahead.revision, more: ahead.more } }
  replaceAcpConversation(ahead.id, {
    ...next,
    projection: projectLive({ blocks: shownBlocks(next), base: next.base ?? null, baseCoveredBlocks: next.baseCoveredBlocks, history: next.history, session: next.session, requests: next.requests, releasedTurns: next.releasedTurns }, current.projection ?? current.behind, next.pendingPrompts),
    behind: undefined,
  })
}

/**
 * The conversations on screen that took batches in while nobody could see the window, each still holding what it last
 * drew: `drawUndrawn` draws them once when the window shows.
 */
const undrawn = new Set<string>()

/**
 * A batch for the conversation on screen in a hidden window: everything it says is kept, and nothing is drawn. Its
 * projection stays the object it was, so no row reads anything again, and the batches it missed are projected from it
 * in one pass when the window is back (`drawUndrawn`), as a conversation that wasn't shown is from `behind`.
 */
function undrawnWhileHidden(id: string, current: LiveAcpConversation): Pick<LiveAcpConversation, "projection" | "behind"> {
  undrawn.add(id)
  return { projection: current.projection, behind: current.behind }
}

/**
 * The window shows again: what it took in while hidden is drawn, once. The conversation on screen is projected from
 * what it last drew; one that left the screen meanwhile keeps that as `behind`, for when it's opened.
 */
export function drawUndrawn(): void {
  if (!undrawn.size) return
  const ids = [...undrawn]
  undrawn.clear()
  for (const id of ids) {
    const conversation = acpStore.get().conversations[id]
    if (conversation?.kind !== "live" || !conversation.hydrated) continue
    if (acpStore.get().activeKey === id) replaceAcpConversation(id, { ...conversation, projection: projectAcp(conversation), behind: undefined })
    else if (conversation.projection) replaceAcpConversation(id, { ...conversation, projection: undefined, behind: conversation.projection })
  }
}

/**
 * Why `batch` can't be merged into what this window holds of `current`, which a fresh snapshot is read for instead:
 * a gap in the numbering, or numbering from another host, means the blocks on screen aren't what it was reduced
 * against; history it changed lies outside the window held, or under a turn let go of or a preview.
 */
function unmerged(current: AcpConversation | undefined, batch: LiveBatch, unread: boolean, spliced: boolean): LiveReadCause | undefined {
  if (!current?.hydrated || current.kind !== "live") return "unhydrated"
  if (!sameEpoch(current, batch)) return "epoch"
  if (unread) return "unread-form"
  // A replacement queue can drop or reorder old rows. A change to an unloaded
  // request has no local position. In both cases read the new authoritative view.
  if (current.history?.pagedRequests && (batch.requests || batch.requestChanges?.some(row =>
      current.history?.earlierRequests.includes(row.id) && !current.requests?.some(request => request.id === row.id)))) return "unread-form"
  if (batch.historyChanged) return "history-changed"
  if (current.releasedTurns?.length && batch.updates.length &&
      (batch.changedFrom === undefined || current.releasedTurns.some(turn => batch.changedFrom! < turn.blocks.end))) return "released-turns"
  if (current.history) {
    if ((batch.base !== undefined || batch.baseCoveredBlocks !== undefined) && !spliced) return "base-changed"
    if (batch.changedFrom !== undefined && batch.changedFrom < current.history.blockStart) return "before-window"
    if (batch.updates.some(update => update.kind === "tool-update" && current.blocks.some(block =>
      block.type === "tool" && block.id === update.id && block.historyRest))) return "preview-tool"
  }
  if (batch.revision > (current.revision ?? 0) + 1) return "revision-gap"
  return undefined
}

/**
 * The conversations whose window took a page change into the view it holds (`splicedBase`), by the view's token: entries
 * that view never held, which a read of one of them by the view (its original bytes) reads a current view for first.
 */
const splicedViews = new Map<string, string>()

/** Whether the view this window holds of `id` has entries in its page the host's view of it doesn't. */
export function viewSpliced(id: string): boolean {
  const held = acpStore.get().conversations[id]
  return held?.kind === "live" && held.history !== undefined && splicedViews.get(id) === held.history.token
}

/**
 * A paged window's page after `batch` changed it or the blocks it covers, taken into what the window holds
 * (`splicePage`) in place of reading everything it holds again, where that shows what the read would:
 * - it holds every live block from where the page covers them on, before the change and after, so it numbers its turns
 *   from there as a read does (`turnStart`, nothing counted before it) and keeps the requests before it it held;
 * - the page is of the same history, and begins within what it holds; its earlier entries stay, and with them the view
 *   it reads earlier pages and a large call's whole from, whose places are where they were;
 * - no turn it let go of (`releasedTurns`) has entries that changed, or blocks the page now covers or no longer does.
 * Undefined anywhere else: it reads the conversation again, as it did for every change of its page.
 */
function splicedBase(current: LiveAcpConversation, history: NonNullable<LiveAcpConversation["history"]>, batch: LiveBatch): { base: LiveSnapshot["base"] } | undefined {
  const covered = current.baseCoveredBlocks ?? 0
  const next = batch.baseCoveredBlocks ?? covered
  const low = Math.min(covered, next), high = Math.max(covered, next)
  if (history.blockStart > low) return undefined
  const held = current.base ?? null
  let base = held
  let from = Infinity
  if (batch.base !== undefined) {
    const taken = held && batch.base ? splicePage(held, batch.base) : undefined
    if (!taken) return undefined
    base = taken.page
    from = taken.from
  }
  const touched = (current.releasedTurns ?? []).some((turn) =>
    (turn.base.end > turn.base.start && turn.base.end > from) ||
    (turn.blocks.end > turn.blocks.start && turn.blocks.end > low && turn.blocks.start < high))
  return touched ? undefined : { base }
}

function takeBatch(heard: HeardLiveBatch): void {
  const listed = acpStore.get().conversations[heard.id]
  if (listed?.kind === "live" && listed.readRefusal) return
  if (!isCompactBatch(heard)) applyBatch(heard, heard, false)
  else {
    const current = acpStore.get().conversations[heard.id]
    const held = current?.kind === "live" && sameEpoch(current, heard) && heard.revision === (current.revision ?? 0) + 1 ? current : undefined
    const read = expandLiveBatch(heard, held ? { blocks: held.hydrated ? held.blocks : [], requests: held.requests ?? [], ...(held.control && { control: held.control }),
      ...(held.nativeAgents && { nativeAgents: held.nativeAgents }), ...(held.hydrated && { base: held.base ?? null }) } : { blocks: [] })
    for (const patch of read.unheld) settleMessage(patch.id, true)
    applyBatch(read.batch, heard, read.unread)
    // A listed Session can read the rest without its roster. If the seal failed, read it whole as a gap is.
    if (read.unreadRoster && held) refreshListed(heard.id, "roster-unsealed")
  }
  noteTaken(heard.id)
}

/**
 * `batch` merged, or `heard` (what it was read from) buffered for a snapshot. `unread`: `heard` said more than this
 * window could read of it, which a conversation it only lists does without, and one it shows reads again.
 */
function applyBatch(batch: LiveBatch, heard: HeardLiveBatch, unread: boolean): void {
  for (const request of batch.requests ?? batch.requestChanges ?? []) settleMessage(request.id, true)
  for (const transfer of batch.control?.transfers ?? []) settleMessage(transfer.input.id, true)
  for (const action of batch.control?.actions ?? []) if (steerTaken(action)) settleMessage(action.input.id, true)
  const current = acpStore.get().conversations[batch.id]
  if (current?.kind === "live" && sameEpoch(current, batch) && batch.revision <= (current.revision ?? 0)) return
  if (
    current?.kind === "live" &&
    !current.hydrated &&
    !batch.historyChanged &&
    acpStore.get().activeKey !== batch.id &&
    !fetching.has(batch.id)
  ) {
    if (sameEpoch(current, batch) && batch.revision <= (current.revision ?? 0)) return
    // A Session this host runs whose batches it missed (it read one back that the stream had overtaken, then let it
    // go), or held as of a host start before this batch's: what changed meanwhile and goes only when it changes, an
    // approval or a roster, isn't in this batch, so it's read again rather than merged over. Another device's listed
    // Sessions take what their link sends.
    if (current.elsewhere === undefined && current.revision !== undefined && (!sameEpoch(current, batch) || batch.revision > current.revision + 1))
      return refreshListed(batch.id, "missed-batches")
    const session = sessionAfter(current.session, batch)
    const requests = requestsAfter(current.requests, batch)
    const next = {
      ...current,
      session,
      harness: session.harness,
      cwd: session.cwd,
      title: session.title,
      control: batch.control ?? current.control,
      nativePaths: batch.control
        ? batch.control.bindings.flatMap((binding) =>
            binding.path ? [binding.path] : []
          )
        : current.nativePaths,
      ...batchRoster(batch, current),
      goal: batchGoal(batch, current),
      side: batchSide(batch, current),
      turnWait: batchTurnWait(batch, current),
      suggestion: batchSuggestion(batch, current),
      historyFailure: batchHistoryFailure(batch, current),
      harnessTurns: batch.harnessTurns ?? current.harnessTurns,
      spentThrough: batch.spentThrough === undefined ? current.spentThrough : (batch.spentThrough ?? undefined),
      requests: requests ?? current.requests,
      releasedReceipts: batch.requests ? undefined : current.releasedReceipts,
      // What waits behind the turn moves with the requests, as on a held Session: kept as it was let go with, a turn's
      // end never counted as the last, and its "finished" was never said (`noteLiveOutcome`).
      queued: requests ? requests.filter((request) => request.status === "queued" || request.status === "held") : current.queued,
      promptedAt: promptedAfter(current.promptedAt, batch),
      ...batchApprovals(batch, current),
      threadPath:
        batch.threadPath === undefined
          ? current.threadPath
          : (batch.threadPath ?? undefined),
      revision: batch.revision,
      // Its numbers are its host start's: a batch of a newer start is what it's held as of from then.
      epoch: batch.epoch ?? current.epoch,
      activityAt: batch.activityAt ?? current.activityAt,
      nativeActivity: batchNativeActivity(batch, current),
      updatedAt: Date.now(),
      failureSeen: carriedFailureSeen(current, session),
    }
    replaceAcpConversation(batch.id, next)
    notifyCompletion(current.requests, requests)
    if (changesSession(batch) || batch.permissions || requests || agentAsksMoved(current, next))
      syncThreadStatus(next, current.session.status, current.threadPath)
    if (batch.nativeAgents) noteFinAsks(next)
    return
  }
  const spliced = current?.kind === "live" && current.hydrated && current.history && (batch.base !== undefined || batch.baseCoveredBlocks !== undefined)
    ? splicedBase(current, current.history, batch) : undefined
  const why = unmerged(current, batch, unread, spliced !== undefined)
  if (why) {
    // A bounded buffer is only an optimization. The host snapshot remains authoritative.
    const buffered = pending.get(batch.id) ?? []
    pending.set(batch.id, [...buffered.slice(-127), heard])
    const failure = failures.get().byId.get(batch.id)
    if (!failure || failure.transient) void hydrateLive(batch.id, false, false, false, why)
    return
  }
  if (current?.kind !== "live" || batch.revision <= (current.revision ?? 0)) return
  const session = sessionAfter(current.session, batch)
  const blocks = reduceLiveUpdates(current.blocks, batch.updates)
  const blockEnd = batch.blockCount ?? (current.history?.blockStart ?? 0) + blocks.length
  const history = current.history && current.history.blockEnd !== blockEnd ? { ...current.history, blockEnd } : current.history
  const base = spliced ? spliced.base : batch.base === undefined ? (current.base ?? null) : batch.base
  const baseCoveredBlocks = batch.baseCoveredBlocks ?? current.baseCoveredBlocks
  if (spliced && history && base !== (current.base ?? null)) splicedViews.set(batch.id, history.token)
  const changedRequests = requestsAfter(current.requests, batch)
  const requests = changedRequests ?? current.requests
  const pendingPrompts = changedRequests || batch.control
    ? current.pendingPrompts?.filter((prompt) => !hasMessageReceipt({ requests, history, control: batch.control ?? current.control }, prompt.id))
    : current.pendingPrompts
  // Nothing a projection reads moved: it stands as it is, shown or not.
  const unchanged =
    !current.ahead &&
    requests === current.requests &&
    pendingPrompts === current.pendingPrompts &&
    blocks === current.blocks &&
    base === current.base &&
    baseCoveredBlocks === current.baseCoveredBlocks &&
    session.status === current.session.status &&
    session.harness === current.session.harness
  // One that isn't shown isn't drawn at every batch: what it last drew waits (`behind`) for when it's opened.
  const drawn: Pick<LiveAcpConversation, "projection" | "behind"> = unchanged
    ? { projection: current.projection, behind: current.behind }
    : acpStore.get().activeKey !== batch.id
      ? { projection: undefined, behind: current.projection ?? current.behind }
      : windowShown()
        ? {
            projection: projectLive(
              { blocks, base, baseCoveredBlocks, history, session, requests, releasedTurns: current.releasedTurns },
              current.projection ?? current.behind,
              pendingPrompts
            ),
            behind: undefined,
          }
        : undrawnWhileHidden(batch.id, current)
  replaceAcpConversation(batch.id, {
    ...current,
    control: batch.control ?? current.control,
    ...batchRoster(batch, current),
    goal: batchGoal(batch, current),
    side: batchSide(batch, current),
    turnWait: batchTurnWait(batch, current),
    suggestion: batchSuggestion(batch, current),
    historyFailure: batchHistoryFailure(batch, current),
    harnessTurns: batch.harnessTurns ?? current.harnessTurns,
    spentThrough: batch.spentThrough === undefined ? current.spentThrough : (batch.spentThrough ?? undefined),
    nativePaths: batch.control
      ? batch.control.bindings.flatMap((binding) =>
          binding.path ? [binding.path] : []
        )
      : current.nativePaths,
    harness: session.harness,
    requests,
    promptedAt: promptedAfter(current.promptedAt, batch),
    pendingPrompts,
    blocks,
    // The batch carries what was said ahead of it.
    ahead: undefined,
    history,
    session,
    revision: batch.revision,
    epoch: batch.epoch ?? current.epoch,
    activityAt: batch.activityAt ?? current.activityAt,
    nativeActivity: batchNativeActivity(batch, current),
    base,
    baseCoveredBlocks,
    threadPath:
      batch.threadPath === undefined
        ? current.threadPath
        : (batch.threadPath ?? undefined),
    sending: changesSession(batch) || (pendingPrompts?.length ?? 0) < (current.pendingPrompts?.length ?? 0)
      ? false : current.sending,
    ...batchApprovals(batch, current),
    queued: changedRequests
      ? changedRequests.filter(
          (request) => request.status === "queued" || request.status === "held"
        )
      : current.queued,
    ...drawn,
    updatedAt: Date.now(),
    failureSeen: carriedFailureSeen(current, session),
  }, batch.updates.length > 0 && batch.updates.every(update => update.kind === "text"))
  // A contiguous update caught the transcript up, even if it landed just after the failed read.
  if (!pending.has(batch.id) && failures.get().byId.get(batch.id)?.transient) restoredLive(batch.id)
  notifyCompletion(current.requests, changedRequests)
  const next = acpStore.get().conversations[batch.id]
  if (next && (batch.session ?? batch.sessionChanges)?.settings) acknowledgeComposerSettings(next)
  if (
    next?.kind === "live" &&
    (changesSession(batch) || batch.permissions || changedRequests || agentAsksMoved(current, next))
  )
    syncThreadStatus(next, current.session.status, current.threadPath)
  if (next?.kind === "live" && batch.nativeAgents) noteFinAsks(next)
}

/** An agent's ask raised or answered: a batch of control alone says it, and it's said to the person as an approval is. */
function agentAsksMoved(before: Pick<LiveAcpConversation, "control">, after: Pick<LiveAcpConversation, "control">): boolean {
  const ids = (conversation: Pick<LiveAcpConversation, "control">) => conversation.control?.asks?.map((ask) => ask.id).join() ?? ""
  return ids(before) !== ids(after)
}

function notifyCompletion(
  previous: LiveSnapshot["requests"] | undefined,
  next: LiveSnapshot["requests"] | undefined
): void {
  if (
    next?.some(
      (request) =>
        request.status === "completed" &&
        previous?.some(
          (old) => old.id === request.id && old.status === "dispatching"
        )
    )
  )
    playFeedback("complete")
}

/**
 * The window lets go of conversation `id` whole, closed or no longer listed: with the batches it buffered for a read,
 * and what it waited for (`waitForNaming`), which the host no longer names once its reader is gone.
 */
export function forgetLive(id: string): void {
  pending.delete(id)
  restoredLive(id)
  mergedSince.delete(id)
  stuck.delete(id)
  removeAcpConversation(id)
}

/** Removal says only that this device no longer lists the conversation. Its owner may still be working. */
export function unlistLive(ids: readonly string[]): void {
  const active = acpStore.get().activeKey
  for (const id of ids) {
    receiveLive(id, { from: "said", unlisted: true }, () => forgetLive(id))
  }
  if (active && ids.includes(active))
    toast.info("This conversation is no longer listed here", { duration: ACTION_TOAST_MS })
}

/**
 * Conversations the account lists that this window hadn't (another device's in the cloud), or listed again as they
 * changed: in the rail, unopened. Never selected: one arriving while the person reads something else stays a row.
 */
export function listLive(summaries: LiveListing[], ownerBack = false): void {
  const refresh = admitLiveSummaries(summaries, ownerBack ? "named" : "listing")
  if (ownerBack) readAgain(summaries.map(summary => summary.session.id))
  const { activeKey, conversations } = acpStore.get()
  const active = activeKey && conversations[activeKey]
  if (active && active.kind === "live" && !active.readRefusal && active.hydrated && active.key === refresh) rereadLive(active.key, "listed-again")
  else if (active && !active.hydrated && (ownerBack || active.kind !== "live" || !active.readRefusal) &&
      summaries.some(summary => summary.session.id === activeKey && summary.readRefusal === undefined))
    void hydrateLive(active.key, false, false, false, "listing")
  openListed()
}

/** A conversation this window restores, opened as `by`, the restore's origin, as the window's start opens one it lists. */
function openRestored(id: string, by: Origin): void {
  const held = acpStore.get().conversations[id]
  if (!held) return
  by.apply(() => {
    acpStore.set({ activeKey: id })
    threadsStore.set({ composerHarness: held.harness })
    refreshOnOpen(id)
  })
}

function samePeer(held: LiveAcpConversation, summary: LiveSummary): boolean {
  const before = held.rail?.source
  const after = summary.rail?.source
  return held.threadId === summary.threadId && held.sessionId === summary.sessionId && held.harness === summary.session.harness &&
    before?.account === after?.account && before?.device === after?.device &&
    before?.thread === after?.thread && before?.session === after?.session &&
    before?.conversation === after?.conversation && before?.generation === after?.generation
}

function accessChanged(summary: LiveListing, refusal: PeerRefusal | null): void {
  const id = summary.session.id
  const { activeKey, conversations } = acpStore.get()
  const held = conversations[id]
  if (held?.kind !== "live" || !held.elsewhere || held.elsewhere !== summary.elsewhere || !samePeer(held, summary)) return
  if (refusal) {
    if (held.readRefusal !== refusal || summary.listedRefusal === undefined) refuseTranscript(id, held, refusal)
  } else if (held.readRefusal && activeKey === id) refreshOnOpen(id)
  else if (held.readRefusal) replaceAcpConversation(id, { ...held, readRefusal: undefined })
  else if (summary.rail?.source && sameListedFolder(held.rail, summary.rail) && held.cwd === summary.session.cwd) {
    // On restart the host can still hold a refusal this window never saw. Its first Files
    // and Git reads may have failed even though the same-version transcript is already live.
    replaceAcpConversation(id, { ...held, workspaceProof: (held.workspaceProof ?? 0) + 1 })
  }
}

/** The conversation the app last showed in any window, which its next start opens (`reloadSelection`). */
function lastShown(): string | null {
  try {
    return globalThis.localStorage?.getItem("mako:last-conversation") ?? null
  } catch {
    return null
  }
}

/**
 * The host's listing as a start or a reconnect takes it in. A start (`restore`) puts back what the window showed, as
 * the origin the start took as it began: it notes the person's intent then, so it gives way to whatever they open while
 * the host boots or the conversation is read. A reconnect puts nothing back.
 */
export function hydrateLiveSummaries(
  summaries: LiveListing[],
  how: "reconnect" | { restore: Origin }
): void {
  const reconnect = how === "reconnect"
  admitLiveSummaries(summaries, reconnect ? "reconnect" : "boot")
  const active = acpStore.get().activeKey
  if (active && summaries.some((summary) => summary.session.id === active))
    void hydrateLive(active, false, false, !reconnect, reconnect ? "reconnect" : "open")
  // A remote Thread can be absent from this host's boot list. The reconnect still reads it by its saved route.
  else if (active && reconnect) supersedeHydration(active)
  // An ask held before this listing, such as the menu bar's that reached the window before its boot did, opens now.
  openListed()
  if (how === "reconnect") return
  const by = how.restore
  const requested = globalThis.sessionStorage?.getItem("mako:reload-conversation")
  const shownLast = lastShown()
  const chosen = acpStore.get().activeKey
  const selection = reloadSelection(summaries, requested, chosen, shownLast)
  if (selection?.kind === "elsewhere") {
    // The selected conversation may belong to another host and therefore be
    // absent from this host's boot list. Its persisted route can restore it.
    const key = selection.key
    asWindow(() => acpStore.set({ activeKey: key }))
    void hydrateLive(key, false, false, false, "open").then(() => {
      if (acpStore.get().activeKey !== key) return
      const restored = acpStore.get().conversations[key]
      if (restored) threadsStore.set({ composerHarness: restored.harness })
      else {
        // Another device's conversation this host doesn't list yet, on a slow link seconds after its owner did: the
        // listing that names it opens it.
        asWindow(() => acpStore.set({ activeKey: null }))
        openWhenListed(by, key, "reload", openRestored)
      }
    })
    return
  }
  if (selection?.kind === "listed") {
    const selected = selection.summary
    asWindow(() => {
      acpStore.set({ activeKey: selected.session.id })
      threadsStore.set({ composerHarness: selected.session.harness })
      refreshOnOpen(selected.session.id)
    })
  }
  // A first start whose last conversation this host doesn't list yet shows what it lists meanwhile, and that one once
  // it's listed.
  if (!chosen && !requested && shownLast && shownLast !== "new" && !summaries.some((summary) => summary.session.id === shownLast))
    openWhenListed(by, shownLast, "launch", openRestored)
}

/** Where a listing comes from: the host's first, one after it reconnected, a change, or a naming (`ownerBack`). */
type ListingMode = "boot" | "reconnect" | "listing" | "named"

/**
 * The host's summaries, each listed as a conversation this window holds: new ones unopened, ones it held updated, a
 * reconnect's read again. Boot and a reconnect select and open after; a listing selects nothing.
 */
function admitLiveSummaries(summaries: LiveListing[], mode: ListingMode) {
  let refresh: string | undefined
  // Quarantine an old bare draft without moving or erasing it. A late collision can
  // arrive by itself while the local composer is already mounted.
  const split = new Set<string>()
  for (const summary of summaries) {
    const address = placedView(summary.session.id)
    if (address) split.add(address.conversation)
    else if (summary.separateDraft) split.add(summary.session.id)
  }
  // One change to the store for the whole list (`admitAcpConversations`), said while the door is open for each of them.
  receiveLiveList([...summaries.map((summary) => summary.session.id), ...split], () => admitAcpConversations(() => {
    for (const summary of summaries) {
      // A refusal can reach a new window first. Admit its row before closing the transcript.
      if (summary.readRefusal !== undefined && (!summary.readRefusal || acpStore.get().conversations[summary.session.id])) {
        accessChanged(summary, summary.readRefusal)
        continue
      }
      const said: Received = { from: "said", revision: summary.revision, ...(summary.epoch && { epoch: summary.epoch }) }
      if (receiveLive(summary.session.id, said, () => admitSummary(summary, mode)) === "refresh") refresh = summary.session.id
      const reason = summary.listedRefusal ?? summary.readRefusal
      if (reason) accessChanged(summary, reason)
    }
    for (const id of split) {
      const local = acpStore.get().conversations[id]
      // Its listed key, the bare ID or, since drafts follow the Thread (`listedDraftKey`), the Thread's path.
      if (local?.kind === "live" && !local.elsewhere && (local.draftKey === id || local.draftKey === local.threadPath)) {
        receiveLive(id, { from: "answer" }, () => replaceAcpConversation(id, {
          ...local, draftKey: "journal:" + JSON.stringify([local.threadId, local.sessionId, id]),
        }))
      }
    }
  }))
  return refresh
}

function sameRosterOwner(held: LiveAcpConversation, summary: LiveListing): boolean {
  // A followed host can still have only an account row before the first batch.
  // Its sidebar hint is meaningful only for the exact listed placement.
  const rail = summary.railOnly && !summary.epoch && held.rail?.source && sameListedFolder(held.rail, summary.rail)
  return held.elsewhere === summary.elsewhere && held.threadId === summary.threadId && held.sessionId === summary.sessionId &&
    held.session.harness === summary.session.harness && held.accountListed === summary.accountListed &&
    summary.quietSince === undefined && (held.epoch === summary.epoch || !!rail)
}

/**
 * A roster alone can catch up with a stream. Even an identical listing may signal a queue change, so check it without
 * discarding an active, confirmed view. One that says a turn began or ended is checked the same way: the batch that
 * carries the turn brings its status, requests and words together. Taken from the row, the status stood alone, and a
 * message just sent read as sent and as queued behind its own turn, over history that loaded from nothing.
 */
function followedListing(held: LiveAcpConversation, summary: LiveListing) {
  const id = summary.session.id
  if ((!held.hydrated && !fetching.has(id)) || !held.accountListed || !held.elsewhere || !held.threadId || !held.sessionId ||
      held.readRefusal || !sameListedFolder(held.rail, summary.rail) ||
      !sameRosterOwner(held, summary) || !held.epoch) return
  if (summary.railOnly && held.rail?.source && !held.copy && !summary.copy && held.quietSince === undefined) return "roster"
  if (held.copy || summary.copy || held.quietSince !== undefined || held.cloudContinue || summary.cloudContinue ||
      held.session.connection === "disconnected" || summary.session.connection === "disconnected" ||
      held.historyFailure || pending.has(id) || failures.get().byId.has(id)) return
  const moved = Boolean(summary.attention) || held.session.connection !== summary.session.connection || held.session.status !== summary.session.status ||
    held.waitingFor !== summary.waitingFor || held.waitingOn !== summary.waitingOn
  if (!moved && held.revision === summary.revision &&
      !sameFins(held.fins?.length ? held.fins : undefined, summary.fins?.length ? summary.fins : undefined)) return "roster"
  if (held.hydrated && held.history && !held.permission && held.cwd === summary.session.cwd &&
      held.session.nativeId === summary.session.nativeId &&
      acpStore.get().activeKey === id) return "refresh"
}

/** A compact relist with the same members cannot overwrite their live details. Retire the old
 * roster when the owner changes or withdraws a Fin, including the last one. */
function relistedRoster(previous: LiveAcpConversation, summary: LiveListing) {
  const { children } = summary
  const { nativeAgents } = previous
  if (summary.elsewhere === undefined) return { children, fins: summary.fins, nativeAgents }
  const live = rosterChildren(nativeAgents)
  // An explicit empty list keeps an older Session's questions from coming back.
  const withdrew = !children && !summary.fins && (previous.fins || previous.children || live.length)
  const fins = withdrew ? [] : summary.fins
  if (!sameRosterOwner(previous, summary)) return { children, fins, nativeAgents: undefined }
  if (!live.length || (fins?.length && sameFins(previous.fins, fins))) return { children, fins, nativeAgents }
  // The owner chooses its compact window by activity. Any capped subset can describe
  // the same live roster. A shorter list or an unknown member changes what we can trust.
  const members = new Set(live.map(agent => agent.child?.thread))
  const matches = fins?.length === Math.min(live.length, LISTED_FINS) && fins.every(fin => members.has(fin.thread))
  return { children, fins, nativeAgents: matches ? nativeAgents : undefined }
}

/** One summary of the host's, listed (`admitLiveSummaries`). */
function admitSummary(summary: LiveListing, mode: ListingMode) {
  const previous = acpStore.get().conversations[summary.session.id]
  // A busy parent can publish a new Fin roster faster than its first page arrives.
  // Keep the read in flight without treating the roster itself as a live answer.
  const follow = mode === "listing" && previous?.kind === "live" && followedListing(previous, summary)
  const keep = mode === "boot" && previous?.hydrated &&
    (summary.elsewhere === undefined || (previous.elsewhere === summary.elsewhere && sameEpoch(previous, summary)))
  if (follow || keep) {
    // Opening it doesn't move the project or its Fins onto the live stream. Keep taking those from the owner's list.
    if (previous.kind === "live" && summary.elsewhere !== undefined &&
        (previous.accountListed !== summary.accountListed || previous.fins !== summary.fins || previous.children !== summary.children ||
          previous.order !== summary.order || previous.threadTitle !== summary.threadTitle || previous.quietSince !== summary.quietSince || !sameListedFolder(previous.rail, summary.rail))) {
      replaceAcpConversation(summary.session.id, {
        ...previous, accountListed: summary.accountListed, rail: summary.rail, quietSince: summary.quietSince, threadTitle: summary.threadTitle,
        permission: summary.quietSince === undefined ? previous.permission : null,
        order: summary.order ?? previous.order, ...relistedRoster(previous, summary),
      })
    }
    if (follow !== "refresh") return undefined
    // What it asks of the person, and what its change says to them, is the row's word alone.
    if (previous.kind === "live" && (summary.attention || previous.waitingOn !== summary.waitingOn || previous.waitingFor !== summary.waitingFor)) {
      updateAcpConversation(summary.session.id, (current) => ({ ...current, waitingOn: summary.waitingOn, waitingFor: summary.waitingFor }))
      const listed = acpStore.get().conversations[summary.session.id]
      if (listed?.kind === "live") noteListedOutcome(previous, listed, summary.attention)
    }
    return "refresh"
  }
  if (mode !== "boot" && previous?.kind === "live") {
    const readRefusal = previous.readRefusal && samePeer(previous, summary) ? previous.readRefusal : undefined
    // Repeating an old refusal beside a rename must not cancel an explicit Refresh.
    if (mode !== "listing" || !readRefusal || readRefusal !== summary.listedRefusal) supersedeHydration(summary.session.id, mode === "named")
    replaceAcpConversation(summary.session.id, {
      ...previous,
      readRefusal,
      session: readRefusal ? { ...summary.session, connection: "disconnected" } : summary.session,
      title: summary.session.title,
      hasSessionQuestions: summary.hasSessionQuestions,
      hydrated: false,
      // The last turn's: one that began since hasn't been quiet that long.
      activityAt: previous.session.status === summary.session.status ? previous.activityAt : undefined,
      nativePaths: summary.nativePaths,
      elsewhere: summary.elsewhere ?? previous.elsewhere,
      accountListed: summary.accountListed,
      elsewhereKind: summary.elsewhereKind ?? previous.elsewhereKind,
      placedOn: summary.placedOn ?? previous.placedOn,
      via: summary.via ?? previous.via,
      order: summary.order ?? previous.order,
      waitingOn: summary.waitingOn,
      waitingFor: summary.waitingFor,
      threadTitle: summary.threadTitle,
      quietSince: summary.quietSince,
      quietWhy: summary.quietWhy,
      cloudContinue: summary.cloudContinue,
      movedAt: summary.movedAt ?? previous.movedAt,
      rail: summary.rail,
      promptedAt: laterPrompt(summary.promptedAt, previous.promptedAt),
      threadId: summary.threadId ?? previous.threadId,
      sessionId: summary.sessionId ?? previous.sessionId,
      parent: summary.parent ?? previous.parent,
      ...relistedRoster(previous, summary),
      // A summary carries no permission. Another device's asks come with its listing; this host's stays as this window
      // held it, and is read again below, since only a batch or a snapshot says whether it's still asked.
      permission: summary.elsewhere === undefined ? previous.permission : null,
      failureSeen: carriedFailureSeen(previous, summary.session),
    })
    // A turn that ended while this renderer was away is still an outcome:
    // the summary is the only word it gets, so the transition is read here
    // as a replay — recorded for the mark and the badge, never announced.
    // Only a turn's end is read this way; a permission the summary cannot
    // carry must not be taken for one that was answered.
    const restored = acpStore.get().conversations[summary.session.id]
    if (
      restored?.kind === "live" &&
      previous.session.status === "running" &&
      summary.session.status !== "running"
    )
      syncThreadStatus(restored, previous.session.status, previous.threadPath, "hydrate")
    // Another device's Session changed: what the change says (the account's own rule, read by the host) is told
    // here as it would be on any device, and an ask answered anywhere goes.
    if (restored?.kind === "live" && summary.elsewhere !== undefined) noteListedOutcome(previous, restored, summary.attention)
    else if (previous.permission) refreshListed(summary.session.id, "permission")
    return
  }
  replaceAcpConversation(summary.session.id, {
    kind: "live",
    key: summary.session.id,
    draftKey: previous?.draftKey ?? (summary.elsewhere === undefined ? listedDraftKey(summary.session.id, summary.threadPath) : summary.session.id),
    session: summary.session,
    hasSessionQuestions: summary.hasSessionQuestions,
    harness: summary.session.harness,
    cwd: summary.session.cwd,
    title: summary.session.title,
    nativePaths: summary.nativePaths,
    threadPath: summary.threadPath,
    elsewhere: summary.elsewhere,
    accountListed: summary.accountListed,
    elsewhereKind: summary.elsewhereKind,
    placedOn: summary.placedOn,
    via: summary.via,
    order: summary.order,
    waitingOn: summary.waitingOn,
    waitingFor: summary.waitingFor,
    threadTitle: summary.threadTitle,
    quietSince: summary.quietSince,
    quietWhy: summary.quietWhy,
    cloudContinue: summary.cloudContinue,
    movedAt: summary.movedAt,
    rail: summary.rail,
    promptedAt: summary.promptedAt,
    threadId: summary.threadId,
    sessionId: summary.sessionId,
    parent: summary.parent,
    children: summary.children,
    fins: summary.fins,
    revision: summary.revision,
    // Its numbers are its host start's: without the start, a newer one's would be read as the same.
    ...(summary.epoch && { epoch: summary.epoch }),
    hydrated: false,
    createdAt: summary.createdAt,
    updatedAt: summary.createdAt,
    blocks: [],
    queued: [],
    hiddenUserPrompt: null,
    permission: null,
    sending: false,
    canceling: false,
  })
  const restored = acpStore.get().conversations[summary.session.id]
  if (restored?.kind === "live")
    syncThreadStatus(restored, "starting", undefined, "hydrate")
}

export async function loadEarlierLive(id: string): Promise<void> {
  const release = transcriptReaders.protect(liveReadingSource(id), "*")
  try { await withLiveView(id, () => readEarlierLive(id)) }
  finally { release() }
}

/**
 * Reads conversation `id`'s history back to `target`, the place a prompt of its index lies (`PromptIndexEntry.from`),
 * for the turn navigator's jump to a prompt on a page not yet loaded: one read of everything from there to the window,
 * as a pane's remembered place is read (`placeToRead`), then the native record's earlier pages one at a time where the
 * prompt lies in them, which a snapshot can't reach back into. Resolves once the window holds `target`, or holds all
 * it can; true when it holds it.
 */
export async function loadLiveHistoryTo(id: string, target: LiveHistoryCursor): Promise<boolean> {
  const release = transcriptReaders.protect(liveReadingSource(id), "*")
  const holds = () => {
    const start = windowStart(acpStore.get().conversations[id])
    return !start || !reachesEarlier(target, start)
  }
  try {
    if (holds()) return true
    await withLiveView(id, () => readLive(id, () => readLiveSnapshot(id, false, target), (snapshot) => applyLiveSnapshot(snapshot, undefined, target)))
    // Each earlier page moves the window's start back, so this ends: once it holds the place, or has nothing before it.
    for (let pages = 0; !holds() && pages < 10_000; pages++) {
      const held = acpStore.get().conversations[id]
      const before = held?.kind === "live" ? held.history?.before : undefined
      if (!before) break
      await withLiveView(id, () => readEarlierLive(id))
      const after = acpStore.get().conversations[id]
      const moved = after?.kind === "live" ? after.history?.before : undefined
      if (moved && moved.blocks === before.blocks && moved.base === before.base) break
    }
    return holds()
  } finally {
    release()
  }
}

/**
 * Makes the window name a view other than `dead`, one a read was just refused against: the reread in flight when
 * there is one, else the conversation read again over the window on screen. The view the window names afterwards, or
 * `undefined` when it couldn't take one.
 */
async function renewLiveView(id: string, dead: string): Promise<string | undefined> {
  const named = () => {
    const held = acpStore.get().conversations[id]
    return held?.kind === "live" ? held.history?.token : undefined
  }
  await fetching.get(id)?.answer
  if (named() === dead) {
    const covers = windowStart(acpStore.get().conversations[id])
    await readLive(id, () => readLiveSnapshot(id), (snapshot) => applyLiveSnapshot(snapshot, undefined, covers))
  }
  const renewed = named()
  return renewed === dead ? undefined : renewed
}

/**
 * `attempt` reads against the window's view of conversation `id`. Refused because the host let the view go, or because
 * the native history moved under it, the window takes a current view and `attempt` runs once more; only a second
 * refusal reaches the person.
 */
export async function withLiveView<T>(id: string, attempt: () => Promise<T>): Promise<T> {
  const held = acpStore.get().conversations[id]
  const dead = held?.kind === "live" ? held.history?.token : undefined
  try { return await attempt() }
  catch (error) {
    if (!dead || !(error instanceof Error) || !isHistoryExpired(error) || !(await renewLiveView(id, dead))) throw error
    return await attempt()
  }
}

/**
 * The place a pane was last reading `id`, where it lies before the window held and isn't among its turns: read back to
 * in one read, once per window, so a place the host can't reach back to pages on as any earlier history does.
 */
const placesRead = new Map<string, string>()

function placeToRead(id: string, held: LiveAcpConversation): LiveHistoryCursor | undefined {
  const start = windowStart(held)
  if (!start) return undefined
  const turns = new Set(held.projection?.exchanges.map((exchange) => exchange.id))
  const place = transcriptReaders.rememberedWindow(liveReadingSource(id), (turn) => turns.has(turn))
  if (!place || !reachesEarlier(place, start)) return undefined
  const asked = JSON.stringify([place, start])
  if (placesRead.get(id) === asked) return undefined
  placesRead.set(id, asked)
  return place
}

async function readEarlierLive(id: string): Promise<void> {
  // A read of the conversation in flight (an owner back reads it again) applies over the window it began with: a page
  // put before it meanwhile would be drawn and then taken away. Asked once it has landed, the page goes before it.
  await fetching.get(id)?.answer
  const held = acpStore.get().conversations[id]
  if (held?.kind === "live" && held.history) {
    const before = held.history.before
    if (!before) return
    // Opened at its newest page with a pane's place further back (`readLiveSnapshot`): one read reaches it, where a
    // page at a time would draw the whole transcript again for each.
    const place = placeToRead(id, held)
    if (place) {
      await readLive(id, () => readLiveSnapshot(id, false, place), (snapshot) => applyLiveSnapshot(snapshot, undefined, place))
      return
    }
    const page = await readLiveValue<LiveHistoryPage>(id, { kind: "earlier", token: held.history.token, before, receiptPrefix: held.history.pagedRequests })
    const current = acpStore.get().conversations[id]
    if (current?.kind !== "live" || current.history?.token !== held.history.token ||
        current.history.before?.blocks !== before.blocks || current.history.before?.base !== before.base) return
    const next = prependLiveHistory({ ...current, base: current.base ?? null }, page)
    // Against what it drew: the turns below the page are the objects they were, and only the page's are drawn.
    receiveLive(id, { from: "answer" }, () =>
      replaceAcpConversation(id, { ...next, projection: projectLive({ ...next, base: next.base ?? null }, current.projection, next.pendingPrompts) }))
    return
  }
  await readLive(id, () => getMako().liveEarlier(id))
}

/** Losing a peer host affects only the conversations that it owns. */
export function markLiveOwnerDisconnected(ids: string[]): void {
  for (const id of ids) {
    const current = acpStore.get().conversations[id]
    if (current?.kind !== "live") continue
    receiveLive(id, { from: "said" }, () => replaceAcpConversation(id, {
      ...current,
      session: { ...current.session, connection: "disconnected" },
    }))
  }
}
