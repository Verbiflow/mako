import type { WorkStatus } from "./thread-marks.js"

/**
 * GitHub issues linked to Threads. A Thread is linked to an issue it was started from (the issue's chip in its first
 * message), one a later message of the person's mentions (a `#` chip), and one its agent links with `issue_link`.
 * Links are the Thread store's (`thread_issues`); the issue's view lists its Threads, and a Thread whose linked issues
 * have all closed is marked Done once per closing (`by: "issue"`), as a merged pull request marks one (`thread-marks.ts`).
 */

/** How a Thread came to be linked to an issue. */
export type IssueLinkHow = "started" | "mentioned" | "agent"

export interface ThreadIssueLink {
  thread: string
  /** `owner/name` as GitHub spells it. */
  repository: string
  number: number
  title: string
  url: string
  how: IssueLinkHow
  /** As GitHub said when last read; null before the first reading. */
  state: "open" | "closed" | null
  linkedAt: number
}

/** `owner/name#12`, the repository lower-cased: the board's key for the same issue (`boardKey`). */
export function issueKey(repository: string, number: number): string {
  return `${repository.toLowerCase()}#${number}`
}

/** A Thread linked to an issue, as the issue's view lists it. */
export interface IssueThread {
  thread: string
  /** Its name, where it has one of its own; the window names it from its Sessions otherwise. */
  title?: string
  how: IssueLinkHow
  linkedAt: number
  /** Its workflow status, as the rail shows it. */
  status: WorkStatus | null
}

/** One issue a board listed, opened: its words and where it stands, and the Threads linked to it. */
export interface BoardIssueDetail {
  body: string
  state: "open" | "closed"
  /** GitHub's word for how it closed: `completed`, `not_planned`, `duplicate`. */
  stateReason?: string
  labels: string[]
  assignees: string[]
  comments: number
  threads: IssueThread[]
}

export interface BoardIssueRequest {
  repository: string
  number: number
}

/** An issue as the watch reads it: enough to say whether it's closed, and how its link should name it. */
export interface IssueReading {
  state: "open" | "closed"
  /** When it last closed, ms; absent while open. */
  closedAt?: number
  title: string
  url: string
}

/** The longest description a Thread started from an issue carries in its first message; GitHub allows 65,536. */
export const ISSUE_BODY_CHARS = 16_000
