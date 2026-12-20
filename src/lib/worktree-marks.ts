import type { ThreadWorktree, WorktreeSummary } from "@mako/host/contracts/thread-worktrees"

function commits(count: number): string {
  return count === 1 ? "1 commit" : `${count} commits`
}

function files(count: number): string {
  return count === 1 ? "1 file" : `${count} files`
}

/** The lines the row's tip gives the branch, below the row's own. */
export function worktreeTip(worktree: ThreadWorktree, summary: WorktreeSummary | undefined): string[] {
  const from = worktree.start?.from
  const lines = [from ? `On ${worktree.branch} from ${from}` : `On ${worktree.branch}`]
  if (!summary) return lines
  const main = summary.into ?? "main"
  const state = summary.landing.kind === "merged"
    ? `Its work is in ${main}`
    : summary.ahead > 0
      ? `${commits(summary.ahead)} not in ${main}`
      : summary.landing.kind === "empty"
        ? "Nothing committed yet"
        : `Nothing that ${main} doesn't have`
  lines.push(summary.changes === 0
    ? state
    : summary.landing.kind === "empty"
      ? `${files(summary.changes)} not committed yet`
      : `${state} · ${files(summary.changes)} not committed`)
  const { pull } = summary
  if (pull) {
    const checks = pull.checks === "passed" ? "checks passed" : pull.checks === "failed" ? "checks failed" : pull.checks === "running" ? "checks running" : undefined
    lines.push([`#${pull.number} ${pull.state}`, pull.state === "open" || pull.state === "draft" ? checks : undefined].filter(Boolean).join(" · "))
  }
  return lines
}
