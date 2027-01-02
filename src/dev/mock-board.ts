import type { BoardIssueDetail, BoardIssueRequest } from "@mako/host/contracts/thread-issues"
import { boardKey, type BoardPullDetail, type BoardPullRequest, type Board, type BoardIssue, type BoardPull, type BoardRequest } from "@mako/host/contracts/project-pulls"

/**
 * The mock bridge's pull requests and issues: every project folder holds two repositories (`acme/api`, `acme/web`)
 * and a third (`acme/infra`) this login can't read, so a list shows each section (one pull request conflicting, one
 * held by branch rules), `name#n` codes and a failed line.
 */
export function mockBoard(request: BoardRequest, now = Date.now()): Board {
  const hour = 60 * 60_000
  const pull = (repository: string, number: number, title: string, patch: Partial<BoardPull>): BoardPull => ({
    key: boardKey(repository, number), repository, number, title, url: `https://github.com/${repository}/pull/${number}`,
    author: patch.mine ? "mako-dev" : "teammate", draft: false, state: "open", head: `branch-${number}`, base: "main",
    createdAt: now - 30 * hour, updatedAt: now - 2 * hour, checks: { passed: 7, failed: 0, running: 0, total: 7 },
    reviewRequested: false, mine: false, ...patch,
  })
  const issue = (repository: string, number: number, title: string, patch: Partial<BoardIssue>): BoardIssue => ({
    key: boardKey(repository, number), repository, number, title, url: `https://github.com/${repository}/issues/${number}`,
    author: "someone", state: "open", createdAt: now - 50 * hour, updatedAt: now - 5 * hour, assigned: false, labels: [], comments: 2, ...patch,
  })
  const repositories = {
    "acme/api": { name: "acme/api", url: "https://github.com/acme/api", readAt: now },
    "acme/web": { name: "acme/web", url: "https://github.com/acme/web", readAt: now },
    "acme/infra": { name: "acme/infra", url: "https://github.com/acme/infra", problem: { kind: "no-access" as const } },
  }
  return {
    kind: request.kind,
    viewer: "mako-dev",
    projects: request.folders.map((folder) => ({ folder, repositories: ["acme/api", "acme/infra", "acme/web"] })),
    repositories,
    pulls: request.kind === "pulls" ? [
      pull("acme/api", 412, "Retry webhook deliveries with backoff", { mine: true, checks: { passed: 5, failed: 2, running: 0, total: 7 }, updatedAt: now - 2 * hour }),
      pull("acme/web", 90, "Inbox keyboard model", { reviewRequested: true, author: "teammate", updatedAt: now - 20 * 60_000 }),
      pull("acme/web", 88, "Inbox redesign", { review: "approved", mergeable: "clean", updatedAt: now - 26 * hour }),
      pull("acme/api", 418, "Share one reader per repository", { mine: true, mergeable: "clean", updatedAt: now - 40 * 60_000 }),
      pull("acme/web", 93, "Split the settings store", { mine: true, mergeable: "conflicts", updatedAt: now - 3 * hour }),
      pull("acme/api", 416, "Cache avatars on disk", { author: "teammate", mergeable: "blocked", updatedAt: now - 9 * hour }),
      pull("acme/api", 415, "Bump harness versions", { checks: { passed: 3, failed: 0, running: 4, total: 7 }, updatedAt: now - 5 * 60_000 }),
      pull("acme/api", 77, "Move the cron to the queue", { author: "teammate", review: "changes", updatedAt: now - 3 * 24 * hour }),
      pull("acme/web", 91, "Try a denser pull request row", { draft: true, mine: true, updatedAt: now - 6 * hour }),
      pull("acme/api", 409, "Drop the legacy token path", { state: "merged", closedAt: now - 30 * hour }),
      pull("acme/web", 85, "Phone list polish", { state: "merged", closedAt: now - 50 * hour }),
      pull("acme/web", 80, "Experiment: sticky composer", { state: "closed", closedAt: now - 4 * 24 * hour }),
    ] : [],
    issues: request.kind === "issues" ? [
      issue("acme/api", 501, "Webhook retries pile up after an outage", { assigned: true, labels: ["bug"], updatedAt: now - hour, threads: 2 }),
      issue("acme/web", 140, "Pull requests panel: show who reviews", { labels: ["design"] }),
      issue("acme/web", 133, "Dark mode contrast on faint text", { updatedAt: now - 30 * hour }),
      issue("acme/api", 498, "Rate limit headroom alarm", { state: "closed", closedAt: now - 2 * 24 * hour }),
    ] : [],
  }
}

/** One mock issue opened: a description, and two Threads linked to the first issue. */
export function mockIssueDetail(request: BoardIssueRequest, now = Date.now()): BoardIssueDetail {
  const linked = request.repository === "acme/api" && request.number === 501
  return {
    body: `After the payments outage on Tuesday, webhook deliveries kept retrying at once and the queue never drained.\n\n- Retries should back off\n- A delivery that keeps failing should park, and say so on the endpoint's page\n\nSeen on ${request.repository}#${request.number}.`,
    state: "open",
    labels: ["bug"],
    assignees: ["mako-dev"],
    comments: 4,
    threads: linked ? [
      { thread: "mock-thread-retries", title: "Back off webhook retries", how: "started", linkedAt: now - 3 * 60 * 60_000, status: "in-review" },
      { thread: "mock-thread-park", title: "Park failing deliveries", how: "mentioned", linkedAt: now - 26 * 60 * 60_000, status: "in-progress" },
    ] : [],
  }
}

/** One mock pull request opened: a description, its checks and two files. */
export function mockPullDetail(request: BoardPullRequest): BoardPullDetail {
  const pull = mockBoard({ kind: "pulls", folders: [] }).pulls.find(row => row.key === boardKey(request.repository, request.number))
  const checks = pull?.checks
  return {
    body: request.number !== 412 ? "" : `## What changed\n\nRetries now back off: 1 s, 4 s, 16 s, then the delivery parks.\n\n- One queue per endpoint\n- A parked delivery shows in the endpoint's page (${request.repository}#${request.number})`,
    additions: 48,
    deletions: 12,
    changedFiles: 2,
    mergeable: checks?.failed ? "unstable" : pull?.mergeable,
    checks: checks ? ["lint", "e2e", "typecheck", "unit", "build", "integration", "docs"].slice(0, checks.total).map((name, index) => ({
      name, state: index < checks.failed ? "failed" : index < checks.failed + checks.running ? "running" : "passed",
    })) : [],
    reviews: pull?.review ? [{ login: "reviewer", state: pull.review === "approved" ? "approved" : "changes" }] : [],
    files: [
      { path: "src/webhooks/retry.ts", status: "modified", additions: 40, deletions: 10, patch: "@@ -1,5 +1,9 @@\n import { queue } from \"./queue\"\n-const DELAY = 1000\n+const DELAYS = [1000, 4000, 16000]\n+\n+export function delayFor(attempt: number) {\n+  return DELAYS[attempt] ?? null\n+}\n export function retry() {}" },
      { path: "src/webhooks/park.ts", status: "added", additions: 8, deletions: 0, patch: "@@ -0,0 +1,3 @@\n+export function park(id: string) {\n+  return { id, parkedAt: Date.now() }\n+}" },
    ],
    moreFiles: false,
  }
}
