import { CLOUD_FOLDER_WHERE } from "@mako/host/contracts/listed-conversations"
import { mapLimit } from "@mako/protocol/map-limit"
import { useCallback, useSyncExternalStore } from "react"
import { acpConversations, acpStore } from "./acp-state"
import { cloudAccountStore } from "./cloud-account"
import { hostConnectionStore } from "./host-connection"

/** Local cache identity only. The host routes by conversation ID, never by a device name from a window. */
export interface TranscriptOwner {
  generation: number
  remote: boolean
  unavailable: boolean
}

export interface TranscriptFileSource {
  liveId?: string
  threadPath?: string
  owner?: TranscriptOwner
}

let generation = 0
const owners = new Map<string, { key: string; owner: TranscriptOwner }>()

function accountKey(): string | undefined {
  const state = cloudAccountStore.get().account?.state
  return state?.status === "signed-in" ? JSON.stringify([state.account.id, state.device.id, state.connection]) : state?.status
}

let account = accountKey()
cloudAccountStore.subscribe(() => {
  const next = accountKey()
  if (next !== account) {
    for (const [id, entry] of owners) if (entry.owner.remote) owners.delete(id)
    readAgainEverywhere()
  }
  account = next
})
let connected = hostConnectionStore.get().kind === "connected"
hostConnectionStore.subscribe(() => {
  owners.clear()
  const now = hostConnectionStore.get().kind === "connected"
  if (now && !connected) readAgainEverywhere()
  connected = now
})

const readsAgain = new Map<string, number>()
/** How many times every conversation was said readable again at once (`readAgainEverywhere`). */
let everywhere = 0
const readAgainListeners = new Set<() => void>()

/** How many reads and components wait to be told a conversation can be read again; for tests. */
export function readAgainWaiting(): number {
  return readAgainListeners.size
}

/**
 * The host can read these conversations again: their owner is back, or the account's list was read again after a read
 * was refused because it wasn't yet (`live-listed` with `ownerBack`). A preview or an earlier page refused meanwhile
 * asks once more each time this is said; what already loaded keeps what it holds.
 */
export function readAgain(ids: readonly string[]): void {
  if (!ids.length) return
  for (const id of ids) {
    const count = (readsAgain.get(id) ?? 0) + 1
    readsAgain.delete(id)
    readsAgain.set(id, count)
  }
  while (readsAgain.size > 2_000) readsAgain.delete(readsAgain.keys().next().value!)
  for (const listener of readAgainListeners) listener()
}

/**
 * Every conversation may be readable again: this window reached a host again, which may be a new one, or its account
 * changed. The host that refused a read names it once it can, but a new one never refused it, and one that changed
 * account forgot it: what waits on a naming asks once more instead.
 */
function readAgainEverywhere(): void {
  everywhere++
  for (const listener of readAgainListeners) listener()
  // A new host, or the host for a new account, says its own repair's state.
  repairStalled(false)
}

/**
 * Whether the host's repair of the account's list stalled (`live-repair`): what waits for a naming (`CATCHING_UP`)
 * then offers to try again (`CATCH_UP_STALLED`), as nothing else would read the list again until the account or the
 * network changes, and a read during a stalled repair begins one.
 */
let stalled = false
const stallListeners = new Set<() => void>()

export function repairStalled(now: boolean): void {
  if (stalled === now) return
  stalled = now
  for (const listener of stallListeners) listener()
}

/** `repairStalled`'s state, for a component that waits on a naming. */
export function useRepairStalled(): boolean {
  return useSyncExternalStore(subscribeStalls, readStalled, readStalled)
}

function subscribeStalls(listener: () => void): () => void {
  stallListeners.add(listener)
  return () => {
    stallListeners.delete(listener)
  }
}

const readStalled = () => stalled

/** How many times conversation `liveId` was said to be readable again (`readAgain`, `readAgainEverywhere`). */
export function readAgainCount(liveId?: string): number {
  return liveId ? (readsAgain.get(liveId) ?? 0) + everywhere : 0
}

/**
 * What a read refused while the host couldn't confirm its conversation (`unrepairedRead`) says while it waits: it asks
 * again by itself once the host can (`whenReadAgain`), so the host's own words, which ask the person to open it again,
 * aren't the window's.
 */
export const CATCHING_UP = "This computer is catching up with the account. This loads once it has."

/** What waits on a naming says once the host's repair stalled (`repairStalled`), beside the action that retries it. */
export const CATCH_UP_STALLED = "This computer couldn’t catch up with the account."

/** For each conversation, the count (`readAgainCount`) a refusal of it was last said at (`firstRefusalSince`). */
const refusalsSaid = new Map<string | undefined, number>()

/**
 * Whether a refusal of a read of conversation `liveId` that began at count `askedAt` is the first said since then:
 * what a log of refusals that arrive together (every turn mounted, refused at once) says once per naming, and again
 * after the next.
 */
export function firstRefusalSince(liveId: string | undefined, askedAt: number): boolean {
  if (refusalsSaid.get(liveId) === askedAt) return false
  refusalsSaid.delete(liveId)
  refusalsSaid.set(liveId, askedAt)
  while (refusalsSaid.size > 2_000) refusalsSaid.delete(refusalsSaid.keys().next().value)
  return true
}

/** The count each read in flight began at (`readBegins`), for whoever shares it. */
const begun = new WeakMap<Promise<unknown>, number>()

/**
 * Notes that `read` of conversation `liveId` begins now. A caller that joins it later is asked again past the count it
 * began at (`readBeganAt`), not past when it joined: told in between, the refusal it shares came after.
 */
export function readBegins<T>(liveId: string | undefined, read: Promise<T>): Promise<T> {
  begun.set(read, readAgainCount(liveId))
  return read
}

/** The count `read` began at (`readBegins`); for one not noted (an answer already held), the count now. */
export function readBeganAt(liveId: string | undefined, read: Promise<unknown>): number {
  return begun.get(read) ?? readAgainCount(liveId)
}

/**
 * Calls `then` once conversation `liveId` is said readable again after the `since`-th time (`readAgainCount`): at
 * once (on a microtask) if it already was, as between a read failing and its caller subscribing.
 */
export function whenReadAgain(liveId: string | undefined, since: number, then: () => void): () => void {
  let done = false
  const call = () => {
    if (done || readAgainCount(liveId) === since) return
    done = true
    readAgainListeners.delete(call)
    then()
  }
  readAgainListeners.add(call)
  if (readAgainCount(liveId) !== since) queueMicrotask(call)
  return () => {
    done = true
    readAgainListeners.delete(call)
  }
}

/** `readAgainCount`, for a component to ask again what it was refused when it changes. */
export function useReadAgain(liveId?: string): number {
  const subscribe = useCallback((listener: () => void) => {
    readAgainListeners.add(listener)
    return () => {
      readAgainListeners.delete(listener)
    }
  }, [])
  const read = () => readAgainCount(liveId)
  return useSyncExternalStore(subscribe, read, read)
}

/** Even a return from a saved copy to the same host epoch needs fresh answers, including for already mounted rows. */
export function transcriptOwner(liveId?: string): TranscriptOwner {
  const live = liveId ? acpConversations.get(liveId) : undefined
  // The account's movedAt follows activity, even when the same device is still serving the same open file.
  const refused = live?.kind === "live" && live.readRefusal
  const key = JSON.stringify([
    live?.threadId, live?.sessionId, live?.rail?.source, live?.rail?.project?.folder, live?.rail?.worktree?.branch,
    live?.kind === "live" && live.workspaceProof, refused, live?.epoch, live?.control?.activeBindingId,
    live?.elsewhere, live?.accountListed, live?.copy?.at, live?.quietSince, live?.cwd,
  ])
  const previous = owners.get(liveId ?? "")
  if (previous?.key === key) return previous.owner
  const remote = !!liveId && (!live || live.elsewhere !== undefined || !!live.copy || !!live.accountListed)
  const unavailable = hostConnectionStore.get().kind !== "connected" || (!!liveId && !live) || !!refused || !!live?.copy || live?.quietSince !== undefined
  const owner = { generation: ++generation, remote, unavailable }
  owners.set(liveId ?? "", { key, owner })
  if (owners.size > 2_000) owners.delete(owners.keys().next().value!)
  return owner
}

/** Background reads must not request a file grant on another desktop. */
export function peerFile(liveId?: string): boolean {
  return !!liveId && transcriptOwner(liveId).remote && acpConversations.get(liveId)?.elsewhere !== CLOUD_FOLDER_WHERE
}

/** Listen once around the transcript, independent of the number of links and streaming updates. */
export function useTranscriptOwner(liveId?: string): TranscriptOwner {
  const subscribe = useCallback((listener: () => void) => {
    const conversation = liveId ? acpConversations.subscribe(liveId, listener) : undefined
    const cloud = cloudAccountStore.subscribe(listener)
    const host = hostConnectionStore.subscribe(listener)
    return () => {
      conversation?.()
      cloud()
      host()
    }
  }, [liveId])
  const read = () => transcriptOwner(liveId)
  return useSyncExternalStore(subscribe, read, read)
}

// A page arriving while another is still resolving shares its budget, as do files and media.
const pending: Array<{ liveId?: string; run: () => Promise<void> }> = []
let available = 4
let oldestFirst = false

// A newly visible Thread can pass a backlog, but the oldest waiting batch gets the next turn.
function takeBatch() {
  const active = acpStore.get().activeKey
  const index = !oldestFirst && active ? pending.findIndex(job => job.liveId === active) : 0
  oldestFirst = index > 0
  return pending.splice(Math.max(0, index), 1)[0]!
}

function flush(): void {
  const slots = Math.min(available, pending.length)
  if (!slots) return
  available -= slots
  const ready = Array.from({ length: slots }, takeBatch)
  void mapLimit(ready, slots, async ({ run }) => {
    try {
      await run()
    } finally {
      // A slow owner holds only its own slot, even when the other calls started in the same paint.
      available++
      flush()
    }
  })
}

/** Keep each answer's time distinct. Check the owner again when a queued batch actually starts. */
export function resolveBatches<T, Source extends TranscriptFileSource>(
  groups: Iterable<{ source: Source; items: Iterable<T> }>,
  limit: number,
  send: (source: Source, items: T[], current: boolean) => Promise<void>,
): void {
  for (const { source, items } of groups) {
    const all = [...items]
    for (let i = 0; i < all.length; i += limit) {
      const batch = all.slice(i, i + limit)
      pending.push({
        liveId: source.liveId,
        run: () => send(source, batch, !source.owner || source.owner === transcriptOwner(source.liveId)),
      })
    }
  }
  flush()
}
