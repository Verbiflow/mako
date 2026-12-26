import type { ThreadRef } from "@mako/sessions"

/**
 * The Thread index (`docs/thread-index.md`): one small row for every Thread this device has heard of, at any age, with
 * a capped and masked excerpt of what was said in it, so every search surface finds an old Thread as fast as a new one.
 * The rail, the palette, ⌘⇧F, @-mention and `thread_history` ask it; none of them walks journals or the rail's rows.
 */

/** Where a Thread's body is: here and warm, here but its records retired to the account, or on another device. */
export type ThreadIndexState = "hot" | "cold" | "remote"

/** What told the index about a row; the local sources replace one another, the account's are kept apart. */
export type ThreadIndexOrigin = "local" | "listing" | "inventory" | "cloud"

/** One Thread as a search surface draws it. Times are epoch milliseconds. */
export interface ThreadIndexHit {
  /** The Thread's ID; an unplaced native session is `session:<harness>:<native id>`. */
  thread: string
  title?: string
  /** The folder it ran in, as this device names it; absent for a remote row. */
  folder?: string
  /** The account's project key for a remote row (`ArchiveSession.project`). */
  project?: string
  /** The device that runs it, for a remote row. */
  device?: string
  harness?: string
  /** The Thread that started it, for a Fin. */
  parent?: string
  createdAt?: number
  activityAt: number
  state: ThreadIndexState
  archived?: true
  /** The native session file of its newest session, which a window opens it by. */
  path?: string
  /** A few words of the matched text around what was asked, when the match wasn't the title alone. */
  snippet?: string
  /** What an @-mention writes for it (`thread:<harness>:<id>`), when one of its sessions is listed here. */
  mention?: string
}

export interface ThreadIndexQuery {
  query: string
  limit?: number
  offset?: number
  /** Only these Threads' rows: archived ones are left out unless asked for. */
  archived?: "include" | "only"
  /** Leave out Fins, as the rail and the palette's Threads do. */
  topLevel?: boolean
}

export interface ThreadIndexAnswer {
  hits: ThreadIndexHit[]
  /** Every matching Thread, not only those returned. */
  total: number
  /** How long the index took to answer, in milliseconds. */
  ms: number
  /** False while the first backfill is still reading this device's journals: a hit can still be missing. */
  complete: boolean
}

/** A page of Threads and how many there are in all. */
export interface ThreadIndexPage {
  hits: ThreadIndexHit[]
  total: number
}

/** The Threads older than what a window lists, newest first: the rail's "Older Threads". */
export interface ThreadIndexOlder {
  /** Activity (ms) of the oldest row the window lists; only older Threads are counted. */
  before: number
  limit?: number
  offset?: number
}

/** How a window opens a hit that it doesn't list itself. */
export type ThreadIndexOpen =
  | { kind: "ref"; ref: ThreadRef }
  | { kind: "conversation"; conversation: string; thread: string }
  /** `conversation`: its conversation on the device it runs on, which opens it while the window lists it. */
  | { kind: "remote"; thread: string; device?: string; title?: string; conversation?: string }
  | { kind: "missing" }

/**
 * A row the account says it holds (`ingestRemote`): the cloud history index's rows, the listing's and the history
 * inventory's. Text is already masked and capped by its sender.
 */
export interface ThreadIndexRemoteRow {
  thread: string
  session?: string
  title?: string
  harness?: string
  project?: string
  device: string
  parent?: string
  createdAt?: number
  activityAt: number
  text?: string
}

/** Characters of a Thread's searchable text the index keeps: a few KB a Thread, so ten thousand are tens of MB. */
export const THREAD_INDEX_TEXT_CHARS = 4_000
/** Hits a search returns at most. */
export const THREAD_INDEX_HITS = 200
