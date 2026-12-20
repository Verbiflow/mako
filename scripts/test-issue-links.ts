import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ActorSchema, type Actor } from "@mako/host/contracts/thread-identity"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { IssueReading } from "@mako/host/contracts/thread-issues"
import { ThreadStore, type JournalFacts } from "@mako/host/threads/store"
import { HELD_BY_TABLE } from "@mako/host/threads/store-tables"
import { IssueLinks, ISSUE_WATCH_EVERY_MS, ISSUE_WATCH_MAX_MS, mentionedIssues } from "@mako/host/threads/issue-links"
import { doneEndsAtWork } from "@mako/host/threads/mark-methods"
import { issueReference, linkIssueTool, type IssueToolDeps } from "@mako/host/git/issue-tools"
import { issueReadingOf, readIssue, RestIssueSchema } from "@mako/host/git/github-issues"
import { GitHubRateLimitError } from "@mako/host/git/github-reads"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { attachmentReference } from "../src/lib/attachment-references"
import type { Attachment } from "../src/lib/attachments"
import type { ContextDetail } from "../src/lib/context-detail"
import { writeDraft } from "../src/lib/context/draft"

/**
 * Threads linked to GitHub issues (`contracts/thread-issues.ts`): a person's message whose chip names an issue links
 * its Thread, an agent's message doesn't; the store keeps links across merges and lists an issue's Threads; a Thread
 * whose linked issues have all closed is Done once per closing, never by a closing it was started after; the watch
 * reads only what may still close, backs off while nothing changes and waits out a rate limit; the agent's
 * `issue_link` names an issue every way an agent would write one.
 */
const root = mkdtempSync(join(tmpdir(), "mako-issue-links-"))
const migration: Actor = { kind: "service", name: "migration" }
let clock = 1_000_000
const now = () => clock
const journal = (harness: string): JournalFacts => ({
  conversationId: randomUUID(), createdAt: clock, harness, bindings: [{ provider: harness, nativeId: randomUUID(), path: `/${harness}/${randomUUID()}` }],
})
const reading = (state: "open" | "closed", closedAt?: number, title = "Billing webhooks stall"): IssueReading => ({
  state, ...(closedAt !== undefined && { closedAt }), title, url: "https://github.com/Acme/api/issues/820",
})

// What the composer sends: an issue's chip, as the person's message carries it.
const issue: ContextDetail = { kind: "issue", number: 820, title: "Billing webhooks stall", url: "https://github.com/Acme/api/issues/820", state: "open", repository: "Acme/api", body: "Retries pile up." }
const chip = (detail: ContextDetail): Attachment => ({ id: randomUUID(), index: 1, name: "issue", contextLabel: "issue", mimeType: "text/plain", kind: "text", detail })
const sent = (detail: ContextDetail, words = "Fix") => {
  const record = chip(detail)
  return writeDraft({ draft: `${words} ${attachmentReference(record)}`, records: [record] }).text
}

// The chips a message names.
assert.deepEqual(mentionedIssues({ text: sent(issue) }), [{ repository: "Acme/api", number: 820, title: "Billing webhooks stall", url: "https://github.com/Acme/api/issues/820", state: "open" }])
assert.deepEqual(mentionedIssues({ text: sent(issue), actor: ActorSchema.parse({ kind: "agent", session: randomUUID() }) }), [], "an agent's message links nothing")
assert.deepEqual(mentionedIssues({ text: sent({ kind: "issue", number: 820, title: "Billing webhooks stall", url: "https://github.com/Acme/api/issues/820", state: "open" }) }), [], "a chip with no repository links nothing")
assert.deepEqual(mentionedIssues({ text: "Fix #820 by hand" }), [], "words alone link nothing")

try {
  const threads = new ThreadStore(join(root, "threads.sqlite"), { now })
  const register = (harness: string) => {
    const facts = journal(harness)
    return { ...threads.registerJournal(facts, migration), conversationId: facts.conversationId }
  }
  const first = register("codex")
  const second = register("claude")
  assert.equal(HELD_BY_TABLE.get("thread_issues"), "neither", "the links table says what its writes change")

  // Links from messages: the first message is where the Thread started, a later one mentions.
  const events: HostEvent[] = []
  const reads: string[] = []
  const answers = new Map<string, IssueReading | { limitedUntil: number } | null | Error>()
  const links = new IssueLinks({
    store: threads,
    read: async (repository, number) => {
      reads.push(`${repository}#${number}`)
      const answer = answers.get(`${repository}#${number}`)
      if (answer instanceof Error) throw answer
      return answer === undefined ? reading("open") : answer
    },
    emit: (event) => events.push(event),
    watching: (on) => events.push({ type: "issue-links", issues: [`watching ${on}`] }),
    now,
  })
  links.requests(first.conversationId, [{ text: sent(issue) }])
  assert.deepEqual(threads.issueLinks().map(({ thread, repository, number, how }) => ({ thread, repository, number, how })), [{ thread: first.thread, repository: "Acme/api", number: 820, how: "started" }])
  assert.ok(events.some((event) => event.type === "issue-links" && event.issues.includes("acme/api#820")))
  links.requests(first.conversationId, [{ text: sent(issue) }])
  assert.equal(threads.issueLinks().length, 1, "requests read before aren't read again")
  const other: ContextDetail = { ...issue, number: 821, title: "Docs", url: "https://github.com/Acme/api/issues/821" }
  links.requests(second.conversationId, [{ text: "Start" }, { text: sent(other, "Also") }, { text: sent(issue, "And") }])
  assert.deepEqual(threads.issueThreads("acme/API", 820).map(({ thread, how }) => ({ thread, how })), [
    { thread: second.thread, how: "mentioned" },
    { thread: first.thread, how: "started" },
  ], "an issue's Threads, newest link first, its repository as any case")

  // The watch: the first tick reads every linked issue at once, then each waits, doubling while nothing changes.
  clock += 1
  await links.tick()
  assert.deepEqual(reads.sort(), ["Acme/api#820", "Acme/api#821"])
  reads.length = 0
  await links.tick()
  assert.equal(reads.length, 0, "nothing is due")
  clock += ISSUE_WATCH_EVERY_MS
  await links.tick()
  assert.equal(reads.length, 2, "unchanged: read again after two minutes")
  reads.length = 0
  clock += ISSUE_WATCH_EVERY_MS
  await links.tick()
  assert.equal(reads.length, 0, "and now after four")
  clock += ISSUE_WATCH_EVERY_MS * 3
  await links.tick()
  assert.equal(reads.length, 2)

  // A rate limit holds the issue until GitHub says.
  reads.length = 0
  clock += ISSUE_WATCH_MAX_MS
  answers.set("Acme/api#820", { limitedUntil: clock + ISSUE_WATCH_MAX_MS * 2 })
  await links.tick()
  answers.delete("Acme/api#820")
  clock += ISSUE_WATCH_MAX_MS
  reads.length = 0
  await links.tick()
  assert.ok(!reads.includes("Acme/api#820"), "still waiting out the limit")
  clock += ISSUE_WATCH_MAX_MS
  await links.tick()
  assert.ok(reads.includes("Acme/api#820"), "read once the limit lifts")

  // #820 closes: the first Thread, linked to it alone, is Done; the second still has #821 open.
  events.length = 0
  const closedAt = clock - 5_000
  answers.set("Acme/api#820", reading("closed", closedAt))
  clock += ISSUE_WATCH_MAX_MS
  await links.tick()
  const marked = events.flatMap((event) => (event.type === "thread-marks" ? event.marks : []))
  assert.deepEqual(marked.map(({ thread, status, by }) => ({ thread, status, by })), [{ thread: first.thread, status: "done", by: "issue" }])
  assert.equal(threads.markEntry(second.thread)?.status ?? null, null, "a Thread with an issue still open isn't Done")
  assert.equal(threads.issueLinks().find((link) => link.number === 820)?.state, "closed")

  // Moved back, it stays: the same closing read again (a host restarted) marks nothing.
  threads.markThread({ operationId: randomUUID(), thread: first.thread, change: { status: "in-progress" }, actor: threads.person() })
  assert.deepEqual(threads.issueRead("Acme/api", 820, reading("closed", closedAt)), [], "the same closing marks nothing again")
  assert.equal(threads.markEntry(first.thread)?.status, "in-progress")

  // #821 closes too: the second Thread is Done.
  assert.deepEqual(threads.issueRead("acme/api", 821, reading("closed", clock, "Docs")).map(({ thread }) => thread), [second.thread])
  // Work starting in it ends that Done (`doneEndsAtWork`), and the same closing read again marks nothing.
  doneEndsAtWork({ store: threads, emit: () => undefined }, second.thread, { actor: threads.person() })
  assert.equal(threads.markEntry(second.thread)?.status ?? null, null, "the person's message ends a closing's Done")
  assert.deepEqual(threads.issueRead("acme/api", 821, reading("closed", clock, "Docs")), [], "the same closing marks nothing again")
  threads.markThread({ operationId: randomUUID(), thread: second.thread, change: { status: "done" }, actor: threads.person() })

  // Reopened and closed again: a new closing marks the first Thread again.
  threads.issueRead("Acme/api", 820, reading("open"))
  assert.deepEqual(threads.issueRead("Acme/api", 820, reading("closed", clock + 10)).map(({ thread }) => thread), [first.thread])

  // A Thread started from an issue already closed isn't Done by that closing.
  const third = register("codex")
  const closed: ContextDetail = { ...issue, number: 700, title: "Old crash", url: "https://github.com/Acme/api/issues/700", state: "closed" }
  links.requests(third.conversationId, [{ text: sent(closed, "It's back:") }])
  assert.deepEqual(threads.issueRead("Acme/api", 700, reading("closed", 5)), [], "the closing it started after marks nothing")
  threads.issueRead("Acme/api", 700, reading("open"))
  assert.deepEqual(threads.issueRead("Acme/api", 700, reading("closed", clock + 20)).map(({ thread }) => thread), [third.thread], "closed again, it does")

  // The watch reads only what may still close: a Done Thread's issues wait, and a Thread moved back is read again.
  reads.length = 0
  clock += ISSUE_WATCH_MAX_MS * 2
  await links.tick()
  assert.equal(reads.length, 0, "every linked Thread is Done")
  threads.markThread({ operationId: randomUUID(), thread: second.thread, change: { status: "in-progress" }, actor: threads.person() })
  await links.tick()
  assert.deepEqual(reads.sort(), ["Acme/api#820", "Acme/api#821"])

  // An agent links and unlinks.
  assert.ok(links.link(third.thread, { repository: "Acme/api", number: 9, title: "Nine", url: "https://github.com/Acme/api/issues/9", state: "open" }))
  assert.equal(links.link(third.thread, { repository: "acme/api", number: 9, title: "Nine, renamed", url: "https://github.com/Acme/api/issues/9", state: "open" }), false, "linked already")
  assert.equal(threads.issueLinks().find((link) => link.number === 9)?.title, "Nine, renamed")
  assert.equal(threads.issueThreads("Acme/api", 9)[0]?.how, "agent")
  assert.ok(links.unlink(third.thread, "Acme/api", 9))
  assert.deepEqual(threads.issueThreads("Acme/api", 9), [])

  // Reopened, the store keeps the links.
  threads.close()
  const reopened = new ThreadStore(join(root, "threads.sqlite"), { now })
  assert.equal(reopened.issueLinks().length, 4)
  reopened.close()
} finally {
  rmSync(root, { recursive: true, force: true })
}

// The tool: every way an agent names an issue.
assert.deepEqual(issueReference("12"), { number: 12 })
assert.deepEqual(issueReference(" #12 "), { number: 12 })
assert.deepEqual(issueReference("acme/api#12"), { repository: "acme/api", number: 12 })
assert.deepEqual(issueReference("https://github.com/acme/api/issues/12#issuecomment-1"), { repository: "acme/api", number: 12 })
assert.equal(issueReference("https://github.com/acme/api/pull/12"), null)
assert.equal(issueReference("the login bug"), null)
{
  const linked: string[] = []
  const deps: IssueToolDeps = {
    threadOf: (id) => (id === "c" ? "t" : undefined),
    cwd: () => "/work",
    repository: async () => "acme/api",
    read: async (_cwd, _repository, number) => (number === 5 ? null : { state: "open", title: "Login loops", url: `https://github.com/acme/api/issues/${number}` }),
    link: (thread, found) => (linked.push(`${thread} ${found.repository}#${found.number}`), true),
    unlink: () => false,
  }
  assert.match(await linkIssueTool(deps, "c", { issue: "#12" }), /^Linked acme\/api#12 \(open\): Login loops\./)
  assert.deepEqual(linked, ["t acme/api#12"])
  await assert.rejects(linkIssueTool(deps, "c", { issue: "5" }), /is a pull request/)
  await assert.rejects(linkIssueTool(deps, "elsewhere", { issue: "5" }), /isn't in a Thread/)
  assert.match(await linkIssueTool(deps, "c", { issue: "12", unlink: true }), /wasn't linked/)
}

// Reading one issue: a REST GET, closed with its time, a pull request's number none; a rate limit is the caller's.
{
  const paths: string[] = []
  const raw = { number: 4, title: "T", html_url: "https://github.com/a/b/issues/4", state: "closed", closed_at: "2026-11-01T00:00:00Z" }
  const got = await readIssue(async (_cwd, path) => (paths.push(path), JSON.stringify(raw)), "/home", "a/b", 4)
  assert.deepEqual(got?.reading, { state: "closed", closedAt: Date.parse("2026-11-01T00:00:00Z"), title: "T", url: "https://github.com/a/b/issues/4" })
  assert.deepEqual(paths, ["repos/a/b/issues/4"])
  assert.equal(issueReadingOf(RestIssueSchema.parse({ ...raw, pull_request: {} })), null)
  await assert.rejects(readIssue(async () => { throw new GitHubRateLimitError(5) }, "/home", "a/b", 4), GitHubRateLimitError)
}

// The wire: opening an issue is a read.
assert.equal(hostCallReplay("mako:board-issue"), "read")
assert.deepEqual(hostCallSchema("mako:board-issue").parse([{ repository: "a/b", number: 4 }]), [{ repository: "a/b", number: 4 }])

console.log("issue links: ok")
