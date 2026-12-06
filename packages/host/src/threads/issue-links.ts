import { readMessage } from "@mako/sessions/context-wire"
import { hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import { issueKey, type IssueLinkHow, type IssueReading } from "../contracts/thread-issues.js"
import type { ThreadMarkEntry } from "../contracts/thread-marks.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import type { ThreadStore } from "./store.js"

/** How often a linked issue is read while it may still close: no oftener than the board reads its lists. */
export const ISSUE_WATCH_EVERY_MS = 2 * 60_000
/** The longest an issue that keeps not changing goes unread: each unchanged reading doubles its wait up to this. */
export const ISSUE_WATCH_MAX_MS = 30 * 60_000
/** Issues watched at once, the most recently linked first: each is one conditional request, free while unchanged. */
export const ISSUE_WATCH_LIMIT = 100
/** Requests of a conversation read for issue chips the first time it's seen: the ones a turn just started with. */
const FIRST_LOOK = 4
const MAX_CONVERSATIONS = 512

/** An issue a message's `<mako_context>` names by its chip (`kind="issue"`), with what the chip said of it. */
export interface MentionedIssue {
  repository: string
  number: number
  title: string
  url: string
  state?: "open" | "closed"
}

/**
 * The issues a person's message names by chip. An item in an agent's text is only text, as `heldReferences` reads it,
 * so only the person's own messages link. A chip with no repository (a mention from a folder GitHub couldn't name)
 * links nothing.
 */
export function mentionedIssues(request: Pick<LiveRequest, "text" | "actor">): MentionedIssue[] {
  if (request.actor && request.actor.kind !== "person") return []
  const found = new Map<string, MentionedIssue>()
  for (const item of readMessage(request.text).items) {
    if (item.kind !== "issue") continue
    const { repository, title, url, state } = item.attrs
    const number = Number(item.attrs.number)
    if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !Number.isInteger(number) || number <= 0 || !title || !url) continue
    found.set(issueKey(repository, number), { repository, number, title, url, ...((state === "open" || state === "closed") && { state }) })
  }
  return [...found.values()]
}

export interface IssueLinksDeps {
  store: Pick<ThreadStore, "writable" | "journalPlacement" | "linkIssue" | "unlinkIssue" | "issueLinks" | "issueRead" | "markEntry">
  /** What GitHub says of one issue now (`readIssue`, a conditional GET); `limited` when GitHub asks to wait. */
  read(repository: string, number: number): Promise<IssueReading | { limitedUntil: number } | null>
  /** Tells windows: the issues whose links changed (`issue-links`), and marks a closing set (`thread-marks`). */
  emit(event: HostEvent): void
  /** Whether any Thread is linked to an issue, so the job that reads runs only then. */
  watching?(on: boolean): void
  now(): number
}

interface Watched {
  repository: string
  number: number
  dueAt: number
  everyMs: number
  seen?: string
  warnedAt?: number
}

/**
 * Threads linked to GitHub issues (`contracts/thread-issues.ts`): links made as a person's messages name issues, and
 * by an agent's `issue_link`, and the watch that marks a Thread Done when its linked issues have all closed.
 *
 * The watch reads only issues linked to a Thread that isn't Done, each on its own cadence: two minutes after it's
 * first watched, doubling while nothing on it changes up to `ISSUE_WATCH_MAX_MS`, back to two minutes once something
 * does. Each read is a plain REST GET with the last answer's ETag, free of the login's limit while the issue is as it
 * was. The job that runs it needs a window watching (`subscribed`): what it says is a line a window shows.
 */
export class IssueLinks {
  private readonly deps: IssueLinksDeps
  /** How many of each conversation's requests were read for chips. */
  private readonly read = new Map<string, number>()
  private readonly watched = new Map<string, Watched>()
  private ticking: Promise<void> | undefined

  constructor(deps: IssueLinksDeps) {
    this.deps = deps
  }

  /**
   * A conversation's turn started: the person's messages it hasn't read link their Thread to the issues their chips
   * name, the Thread's first message as where it started.
   */
  requests(conversationId: string, requests: readonly Pick<LiveRequest, "text" | "actor">[]): void {
    const { store } = this.deps
    const thread = store.journalPlacement(conversationId)?.thread
    const before = this.read.get(conversationId)
    // A rewind shortens the list: what stands is read again, and a link made before stays.
    const from = before === undefined || before > requests.length ? Math.max(0, requests.length - FIRST_LOOK) : before
    if (!this.read.has(conversationId) && this.read.size >= MAX_CONVERSATIONS) this.read.delete(this.read.keys().next().value!)
    this.read.set(conversationId, requests.length)
    if (!thread || !store.writable) return
    const linked: string[] = []
    for (let at = from; at < requests.length; at++) {
      for (const issue of mentionedIssues(requests[at]!)) {
        const how: IssueLinkHow = at === 0 ? "started" : "mentioned"
        try {
          if (store.linkIssue(ThreadIdSchema.parse(thread), { ...issue, how })) linked.push(issueKey(issue.repository, issue.number))
        } catch (error) {
          hostWarn("threads", "an issue couldn't be linked", { error: errorMessage({ error }) })
        }
      }
    }
    if (linked.length) this.changed(linked)
  }

  /** An agent's `issue_link`: true when it wasn't linked before. */
  link(thread: string, issue: MentionedIssue): boolean {
    const made = this.deps.store.linkIssue(ThreadIdSchema.parse(thread), { ...issue, how: "agent" })
    if (made) this.changed([issueKey(issue.repository, issue.number)])
    return made
  }

  /** An agent's `issue_link` with `unlink`: true when there was a link. */
  unlink(thread: string, repository: string, number: number): boolean {
    const gone = this.deps.store.unlinkIssue(ThreadIdSchema.parse(thread), repository, number)
    if (gone) this.changed([issueKey(repository, number)])
    return gone
  }

  private changed(issues: string[]): void {
    this.deps.emit({ type: "issue-links", issues })
    this.refresh()
  }

  /** Takes in what's linked now: issues newly linked are read at the next tick, ones nothing waits on are dropped. */
  refresh(): void {
    const { store } = this.deps
    const wanted = new Map<string, { repository: string; number: number }>()
    const links = store.issueLinks()
    for (let at = links.length - 1; at >= 0 && wanted.size < ISSUE_WATCH_LIMIT; at--) {
      const link = links[at]!
      if (store.markEntry(ThreadIdSchema.parse(link.thread))?.status === "done") continue
      wanted.set(issueKey(link.repository, link.number), link)
    }
    for (const key of this.watched.keys()) if (!wanted.has(key)) this.watched.delete(key)
    const now = this.deps.now()
    for (const [key, { repository, number }] of wanted) if (!this.watched.has(key)) this.watched.set(key, { repository, number, dueAt: now, everyMs: ISSUE_WATCH_EVERY_MS })
    // On while anything is linked, not only while something is watched: a Thread moved back from Done is watched
    // again at the next tick, which nothing else would start.
    this.deps.watching?.(links.length > 0)
  }

  /** Reads each issue that's due, one at a time, and marks the Threads its closing finishes. */
  tick(): Promise<void> {
    this.ticking ??= this.run().finally(() => {
      this.ticking = undefined
    })
    return this.ticking
  }

  private async run(): Promise<void> {
    this.refresh()
    for (const [key, watched] of this.watched) {
      if (watched.dueAt > this.deps.now()) continue
      let reading: Awaited<ReturnType<IssueLinksDeps["read"]>>
      try {
        reading = await this.deps.read(watched.repository, watched.number)
      } catch {
        reading = null
      }
      if (reading && "limitedUntil" in reading) {
        watched.dueAt = reading.limitedUntil
        continue
      }
      const seen = reading ? JSON.stringify(reading) : undefined
      const changed = seen !== undefined && seen !== watched.seen
      if (seen !== undefined) watched.seen = seen
      watched.everyMs = changed ? ISSUE_WATCH_EVERY_MS : Math.min(watched.everyMs * 2, ISSUE_WATCH_MAX_MS)
      watched.dueAt = this.deps.now() + watched.everyMs
      if (!reading) {
        const now = this.deps.now()
        if (watched.warnedAt === undefined || now - watched.warnedAt >= ISSUE_WATCH_MAX_MS) {
          watched.warnedAt = now
          // A failure only, never `gh`'s output: the issue may be private, or GitHub away.
          hostWarn("threads", "a linked issue could not be read", { issue: key })
        }
        continue
      }
      if (!changed) continue
      let marks: ThreadMarkEntry[]
      try {
        marks = this.deps.store.issueRead(watched.repository, watched.number, reading)
      } catch (error) {
        hostWarn("threads", "a linked issue's reading wasn't kept", { issue: key, error: errorMessage({ error }) })
        continue
      }
      this.deps.emit({ type: "issue-links", issues: [key] })
      if (marks.length) this.deps.emit({ type: "thread-marks", marks })
    }
    this.refresh()
  }
}
