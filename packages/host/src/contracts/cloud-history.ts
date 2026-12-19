import type { ListedProjectSource } from "./live-conversations.js"
import { sha256Hex } from "./sha256.js"
import type { ThreadRef } from "@mako/sessions"

/** Only exact saved references use this namespace. They never resolve through native ID prefixes. */
export function savedReference(id: string) {
  return /^saved-v1:[a-f0-9-]{36}:[a-f0-9]{64}$/.test(id)
}

/** Reserve this prefix even when a pasted token is incomplete. It must never select a native record. */
export function peerReference(id: string) {
  return id.startsWith("peer-v1:")
}

/** The listing identifies a Session but confers no permission. Keep account and device IDs out of the prompt. */
export function peerReferenceId(source: ListedProjectSource, harness: string) {
  const { account, device, thread, session, conversation, generation } = source
  return "peer-v1:" + session + ":" + sha256Hex(JSON.stringify([account, device, thread, session, conversation, generation, harness]))
}

/** A window can follow only handles issued by its own search. */
export type CloudHistoryRequest =
  /** `folder` finds the copies of its project, from any of its folders; `cloud`, those of a project the rail has no folder for. */
  | { kind: "find"; surface: "rail" | "search" | "history" | "mention"; folder?: string; cloud?: string; term: string; after?: string }
  /** The projects whose Cloud copies none of `folders` (the rail's) is a folder of, each for its own heading. */
  | { kind: "projects"; folders: string[] }
  | { kind: "reference"; id: string; harness: string; native?: { session: string; thread: string } }
  | { kind: "pick"; id: string }
  | { kind: "local"; id: string }
  | { kind: "start"; folder?: string }
  | { kind: "more"; cursor: string; term?: string }
  | { kind: "fins"; id: string }
  | { kind: "open"; id: string; cached?: string }
  | { kind: "earlier"; id: string; cursor: string }
  | { kind: "close" }

export interface HistoryRow {
  id: string
  session: string
  activity: number
  harness: string
  owner: string
  title?: string
  project?: string
  parent?: string
  mention?: string
  /** Where a search's words matched, masked as the account's index keeps them. */
  snippet?: string
}

/**
 * A project with Cloud copies of this device's Threads and no folder on the rail: one whose folders here are gone, or
 * that the rail lists no Thread of. `id` is what a rail `find` names it by (`cloud`).
 */
export interface CloudProject {
  id: string
  name: string
  /** The account's key for it (`ProjectKeySchema`), when it has one. */
  project?: string
  activity: number
}

export function historyMatch(row: HistoryRow, term: string) {
  return [row.title, row.project, row.owner, row.harness, row.session, new Date(row.activity).toISOString().slice(0, 10)]
    .some(value => value?.toLowerCase().includes(term))
}

export type LocalHistoryTarget =
  | { kind: "journal"; conversation: string; nativeId: string }
  | { kind: "native"; ref: ThreadRef }

export type HistoryLine = { type: "user" | "text"; text: string }
export type CloudHistoryAnswer =
  | { kind: "reference"; title: string; id?: string }
  | { kind: "list"; rows: HistoryRow[]; partial: boolean; next?: string }
  | { kind: "projects"; projects: CloudProject[] }
  | { kind: "local"; target: LocalHistoryTarget }
  | { kind: "page"; local?: boolean; lines: HistoryLine[]; version: string; earlier: boolean }
  | { kind: "current" }
  | { kind: "unavailable" | "changed" | "unknown-project" }
