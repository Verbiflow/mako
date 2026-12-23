import type { QuietWhy } from "@mako/protocol/thread-listing"
import { conversationWork, railDerived, threadChildren, type AcpConversation, type AcpState } from "@/state/acp-state"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { onlyProcesses, processesText } from "@mako/host/contracts/background-work"
import { agentAskOf } from "@/state/agent-asks"
import type { ThreadPurposeKind } from "@mako/host/contracts/thread-purposes"
import { autoContinuePending } from "@/state/prompt-delivery"
import { signInPause, signInResuming } from "@mako/host/contracts/sign-in-hold"
import { finAskLine } from "@/state/fin-asks"
import { workedAt } from "@mako/host/contracts/worked-at"

export interface AcpPresence {
  key: string
  harness: string
  nativeId?: string
  cwd: string
  createdAt: number
  title?: string
  nativePaths?: string[]
  threadPath?: string
  threadId?: string
  sessionId?: string
  /** This one's Apex (`LiveSummary.parent`): a Fin is shown inside it, never as a row. */
  apex?: string
  /** What Mako is starting this Thread for, before the host has recorded it. */
  purpose?: ThreadPurposeKind
  /** `background`: the turn ended and the provider still runs work it will wake on. */
  status: "starting" | "ready" | "running" | "background" | "needs-permission" | "failed" | "closed"
  /** What the session waits on while `background`. */
  background?: number
  /** What still runs of a `ready` session's ended turn, when that's processes alone: "npm run dev" (`processesText`). */
  processes?: string
  /** Where it runs when not on this Mac, in words ("Studio", "a cloud machine"). */
  elsewhere?: string
  /** The kind of device `elsewhere` names (`LiveSummary.elsewhereKind`): a machine's rows wear a server, a Mac's a laptop. */
  elsewhereKind?: string
  /** `LiveSummary.placedOn`: the person's machine a cloud conversation's machine runs on, by name. */
  placedOn?: string
  /** `LiveSummary.via`: the name of the API key that started its Thread. */
  via?: string
  /** What a conversation on another device waits on there, in a line ("Approve: npm test"). */
  waitingOn?: string
  /** Its Thread's name as the device it runs on has it, when it runs elsewhere. */
  threadTitle?: string
  /** When the device it runs on was last heard from, while the account can't hear it. */
  quietSince?: number
  /** Why that device went quiet, where it said (`QuietDevice.why`): its row's tip names it. */
  quietWhy?: QuietWhy
  /** When it last moved, for a conversation listed from another device (`LiveSummary.movedAt`). */
  movedAt?: number
  /** The project folder its owner's rail files it under, for one listed from another device (`ListedRail.project`). */
  workspace?: string
  /** That project's identity on every device, as its owner read it (`ListedProject.identity`). */
  projectIdentity?: string
  /** The Thread worktree's branch it works on there. */
  worktreeBranch?: string
  /** The agents it ran in before its current one, oldest first. */
  lineage?: readonly string[]
  /** When the person last sent it a message, from any device (`LiveSummary.promptedAt`). */
  promptedAt?: number
  /** Listed from another device, idle, and open in its harness's own app or terminal there (`ListedRail.openElsewhere`). */
  openElsewhere?: true
  /** Listed from another device as forked from this Session (`ListedRail.forkOf`). */
  forkOf?: string
}

/** Read a rail row from the conversation and its Thread's Fins as they stand (`threadChildren`). */
function presenceOf(state: AcpState, conversation: AcpConversation): AcpPresence | null {
  if (conversation.kind === "starting") {
    const presence: AcpPresence = {
      key: conversation.key,
      harness: conversation.harness,
      cwd: conversation.cwd,
      createdAt: conversation.createdAt,
      title: conversation.title,
      threadPath: conversation.threadPath,
      nativePaths: conversation.nativePaths,
      threadId: conversation.threadId,
      sessionId: conversation.sessionId,
      status: "starting",
    }
    if (conversation.purpose) presence.purpose = conversation.purpose
    return presence
  }
  // A local closed Session has a catalog row. For a remote Session the account listing
  // is that row. Reading its ended journal does not withdraw it or reopen the harness.
  const closed = conversation.session.status === "closed"
  if (closed && !(conversation.accountListed && conversation.elsewhere && conversation.threadId && conversation.sessionId)) return null
  // Listed from another device and not opened here: the account's list says what its ended turn waits on.
  const listedBackground = conversation.session.connection === "hibernated" ? conversation.rail?.background : undefined
  const held = conversationWork(state, conversation)
  // Processes its ended turn left running (a dev server) aren't it at work: it reads ready, saying what still runs.
  const processes = held && onlyProcesses(held) ? processesText(held) : undefined
  const work = processes ? null : held ?? (listedBackground ? { count: listedBackground } : null)
  const signedOut = signInPause(conversation.requests ?? [])
  const resuming = signInResuming(signedOut, conversation.requests ?? [])
  const presence: AcpPresence = {
    key: conversation.key,
    harness: conversation.harness,
    nativeId: conversation.session.nativeId,
    cwd: conversation.cwd,
    createdAt: conversation.createdAt,
    title: conversation.title,
    threadPath: conversation.threadPath,
    nativePaths: conversation.nativePaths,
    threadId: conversation.threadId,
    sessionId: conversation.sessionId,
    // A dropped connection Mako is about to continue itself is a working
    // row, not a failed one: the send is seconds away. Work paused on a
    // sign-out waits on the person, as a question does.
    status:
      closed ? "closed" :
      (conversation.permission && conversation.session.status !== "failed") ||
      // Waiting on a person on the device it runs on: they're needed here too.
      Boolean(conversation.waitingOn) ||
      // One of its Fins asking them, as an ask of its own would.
      (conversation.session.status !== "failed" && finAskLine(state, conversation) !== undefined) ||
      (conversation.session.status !== "failed" && agentAskOf(conversation) !== undefined) ||
      (conversation.session.status !== "running" && signedOut && !signedOut.hold.ready)
        ? "needs-permission"
        : signedOut?.hold.ready && !resuming
          ? "ready"
        : resuming || conversation.session.status === "failed" && autoContinuePending(conversation.requests)
          ? "running"
          : conversation.session.status === "failed" && conversation.failureSeen
            ? "ready"
            : work && conversation.session.status === "ready"
              ? "background"
              : conversation.session.status,
  }
  if (presence.status === "background" && work) presence.background = work.count
  if (processes && presence.status === "ready") presence.processes = processes
  if (conversation.parent) presence.apex = conversation.parent.thread
  if (conversation.elsewhere) presence.elsewhere = conversation.elsewhere
  if (conversation.elsewhereKind) presence.elsewhereKind = conversation.elsewhereKind
  if (conversation.placedOn) presence.placedOn = conversation.placedOn
  if (conversation.via) presence.via = conversation.via
  if (!closed && conversation.waitingOn) presence.waitingOn = conversation.waitingOn
  if (conversation.threadTitle) presence.threadTitle = conversation.threadTitle
  if (conversation.quietSince !== undefined) presence.quietSince = conversation.quietSince
  if (conversation.quietWhy !== undefined) presence.quietWhy = conversation.quietWhy
  if (conversation.movedAt !== undefined) presence.movedAt = conversation.movedAt
  const rail = conversation.rail
  if (rail?.project) presence.workspace = rail.project.folder
  if (rail?.project?.identity) presence.projectIdentity = rail.project.identity
  if (rail?.worktree) presence.worktreeBranch = rail.worktree.branch
  if (rail?.lineage) presence.lineage = rail.lineage
  if (rail?.forkOf) presence.forkOf = rail.forkOf
  if (rail?.openElsewhere && presence.status === "ready" && conversation.session.connection === "hibernated") presence.openElsewhere = true
  if (conversation.promptedAt !== undefined) presence.promptedAt = conversation.promptedAt
  return presence
}

/** What one conversation object reads as, and the Fins it was read with: a list built again reads only what changed. */
const read = new WeakMap<AcpConversation, { children: readonly NativeAgent[]; presence: AcpPresence | null }>()

/**
 * Every conversation with a rail row, newest first. Kept while no conversation's rail facts move
 * (`railDerived`), and built again one conversation at a time: each presence is the object it was while its fields
 * stand, and the list the same array while every one of them does, so a row whose conversation didn't change isn't
 * drawn again.
 */
export const selectAcpPresence = railDerived((state: AcpState, last: AcpPresence[] | undefined): AcpPresence[] => {
  const before = new Map(last?.map((presence) => [presence.key, presence]))
  const list: AcpPresence[] = []
  for (const conversation of Object.values(state.conversations)) {
    const children = threadChildren(state, conversation.threadId)
    let held = read.get(conversation)
    if (!held || held.children !== children) {
      const presence = presenceOf(state, conversation)
      const stood = presence ? before.get(presence.key) : undefined
      held = { children, presence: presence && stood && samePresence(stood, presence) ? stood : presence }
      read.set(conversation, held)
    }
    if (held.presence) list.push(held.presence)
  }
  list.sort((left, right) => right.createdAt - left.createdAt)
  return last && last.length === list.length && last.every((presence, index) => presence === list[index]) ? last : list
})

function samePresence(presence: AcpPresence, candidate: AcpPresence): boolean {
  return (
    candidate.key === presence.key &&
    candidate.harness === presence.harness &&
    candidate.nativeId === presence.nativeId &&
    candidate.cwd === presence.cwd &&
    candidate.createdAt === presence.createdAt &&
    candidate.title === presence.title &&
    candidate.threadPath === presence.threadPath &&
    candidate.threadId === presence.threadId &&
    candidate.sessionId === presence.sessionId &&
    candidate.apex === presence.apex &&
    candidate.purpose === presence.purpose &&
    (candidate.nativePaths ?? []).join("\0") ===
      (presence.nativePaths ?? []).join("\0") &&
    candidate.status === presence.status &&
    candidate.elsewhere === presence.elsewhere &&
    candidate.elsewhereKind === presence.elsewhereKind &&
    candidate.placedOn === presence.placedOn &&
    candidate.via === presence.via &&
    candidate.waitingOn === presence.waitingOn &&
    candidate.threadTitle === presence.threadTitle &&
    candidate.quietSince === presence.quietSince &&
    candidate.quietWhy === presence.quietWhy &&
    candidate.movedAt === presence.movedAt &&
    candidate.workspace === presence.workspace &&
    candidate.projectIdentity === presence.projectIdentity &&
    candidate.worktreeBranch === presence.worktreeBranch &&
    candidate.lineage === presence.lineage &&
    candidate.promptedAt === presence.promptedAt &&
    candidate.openElsewhere === presence.openElsewhere &&
    candidate.forkOf === presence.forkOf &&
    candidate.background === presence.background &&
    candidate.processes === presence.processes
  )
}

export function sameAcpPresence(
  left: AcpPresence[],
  right: AcpPresence[]
): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      left.every((presence, index) => {
        const candidate = right[index]
        return candidate !== undefined && (candidate === presence || samePresence(presence, candidate))
      }))
  )
}

/**
 * The native sessions a conversation stands for, and when the person last worked in it (`workedAt`): what its catalog
 * row ranks its project by, as the conversation's own row does on every other device.
 */
export type SessionOwner = SessionPaths & { worked: number }

/** The native sessions a conversation stands for, by harness, native ID and path. */
type SessionPaths = Pick<AcpPresence, "harness" | "nativeId" | "title" | "threadId" | "sessionId" | "threadPath" | "nativePaths">

/**
 * Every conversation's native sessions, closed ones included: a conversation
 * that has ended still stands for each session it moved through, so a move
 * across harnesses stays one row after the app restarts.
 */
export const selectSessionOwners = railDerived((state: AcpState): SessionOwner[] =>
  // A followed Session can add a native path after opening. That path only identifies a file on its owner.
  Object.values(state.conversations).filter((conversation) => !conversation.elsewhere).map((conversation) => ({
    harness: conversation.harness,
    nativeId: conversation.kind === "live" ? conversation.session.nativeId : undefined,
    threadId: conversation.threadId,
    sessionId: conversation.sessionId,
    title: conversation.title,
    threadPath: conversation.threadPath,
    nativePaths: conversation.nativePaths,
    worked: workedAt(conversation),
  }))
)

export function sameSessionOwners(left: SessionOwner[], right: SessionOwner[]): boolean {
  return (
    left === right ||
    left.length === right.length &&
    left.every((owner, index) => {
      const candidate = right[index]
      return (
        candidate?.harness === owner.harness &&
        candidate.nativeId === owner.nativeId &&
        candidate.threadId === owner.threadId &&
        candidate.sessionId === owner.sessionId &&
        candidate.title === owner.title &&
        candidate.threadPath === owner.threadPath &&
        candidate.worked === owner.worked &&
        (candidate.nativePaths ?? []).join("\0") === (owner.nativePaths ?? []).join("\0")
      )
    })
  )
}

/**
 * Whether a conversation reads one of `refs`, this Mac's catalog rows: one of them then stands for it in the rail, and
 * it has no row of its own.
 */
export function readsThreadRefs(
  refs: readonly { path: string; harness?: string; nativeId?: string; identity?: string }[]
): (conversation: Pick<AcpPresence, "harness" | "threadPath" | "nativePaths" | "nativeId" | "elsewhere">) => boolean {
  const paths = new Set<string>()
  const identities = new Set<string>()
  for (const ref of refs) {
    paths.add(ref.path)
    identities.add(refKey(sessionKeys, ref, () => `${ref.harness}:${ref.identity ?? ref.nativeId}`))
  }
  // Sessions shared across devices fold by Session ID. A matching filename or harness ID alone cannot bind one.
  return (conversation) => !conversation.elsewhere && (
    (conversation.threadPath !== undefined && paths.has(conversation.threadPath)) ||
    (conversation.nativePaths?.some((path) => paths.has(path)) ?? false) ||
    (conversation.nativeId !== undefined && identities.has(`${conversation.harness}:${conversation.nativeId}`))
  )
}

/**
 * What the rail keys each catalog row by, made once per row: it reads every row again on each change, and a row
 * that hasn't changed is the same object.
 */
type KeyedRow = { path: string; harness?: string; nativeId?: string; identity?: string }
const sessionKeys = new WeakMap<KeyedRow, string>()
const identityKeys = new WeakMap<KeyedRow, string>()

function refKey(keys: WeakMap<KeyedRow, string>, ref: KeyedRow, make: () => string): string {
  let key = keys.get(ref)
  if (key === undefined) {
    key = make()
    keys.set(ref, key)
  }
  return key
}

/** A row under its conversation's title, the same object while the row and the title are. */
const retitled = new WeakMap<KeyedRow, { title: string; ref: KeyedRow }>()

/** Preserve native references while choosing one row for an app-owned conversation. */
export function canonicalThreadRefs<T extends { path: string; harness?: string; nativeId?: string; identity?: string; title?: string; threadId?: string; sessionId?: string }>(
  refs: T[],
  conversations: SessionPaths[],
  pinned: string[]
): T[] {
  const paths = new Set(refs.map((ref) => ref.path))
  const byIdentity = new Map<string, string[]>()
  const identityOf = new Map<string, string>()
  for (const ref of refs) {
    if (!ref.nativeId || !ref.harness) continue
    const key = refKey(identityKeys, ref, () => JSON.stringify([ref.harness, ref.identity ?? ref.nativeId]))
    const aliases = byIdentity.get(key) ?? []
    aliases.push(ref.path)
    byIdentity.set(key, aliases)
    identityOf.set(ref.path, key)
  }
  const hidden = new Set<string>()
  const placed = new Map<string, SessionPaths>()
  const moved = new Map<string, string>()
  for (const conversation of conversations) {
    // Rows are aliases of a conversation when they share the catalog identity
    // of a row it recorded. Two stores can share a native ID (a Cursor agent
    // and its `chats/` copy) and still be two sessions; the native ID decides
    // only when none of the conversation's paths is catalogued.
    const own = [
      ...(conversation.nativePaths ?? []),
      ...(conversation.threadPath ? [conversation.threadPath] : []),
    ].filter((path) => paths.has(path))
    const identities = own.length
      ? own.flatMap((path) => identityOf.get(path) ?? [])
      : [JSON.stringify([conversation.harness, conversation.nativeId])]
    const aliases = [...new Set([
      ...own,
      ...identities.flatMap((key) => byIdentity.get(key) ?? []),
    ])]
    const representative =
      aliases.find((path) => pinned.includes(path)) ??
      (conversation.threadPath && paths.has(conversation.threadPath)
        ? conversation.threadPath
        : aliases[0])
    for (const path of aliases) if (path !== representative) hidden.add(path)
    // The owner publishes the journal's title even after closing. A single visible
    // file can still have a longer prompt preview or the name from before a move.
    if (conversation.title && conversation.threadId && conversation.sessionId)
      placed.set(conversation.sessionId, conversation)
    else if (conversation.title && representative && new Set(own).size > 1)
      moved.set(representative, conversation.title)
  }
  const listed: T[] = []
  for (const ref of refs) {
    if (hidden.has(ref.path)) continue
    const owner = ref.sessionId && placed.get(ref.sessionId)
    const title = owner && owner.threadId === ref.threadId ? owner.title : moved.get(ref.path)
    if (!title || title === ref.title) {
      listed.push(ref)
      continue
    }
    const held = retitled.get(ref)
    if (held?.title === title) {
      // SAFETY: an entry's ref is `{ ...key, title }` for the key it's held by, so it's a T whenever its key is.
      listed.push(held.ref as T)
      continue
    }
    const named = { ...ref, title }
    retitled.set(ref, { title, ref: named })
    listed.push(named)
  }
  return listed
}
