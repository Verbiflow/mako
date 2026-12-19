import type { WorktreeRetention } from "./worktree-retention.js"
import type { SavedWorktree, WorktreeRestored, WorktreeRetentionSettings, WorktreeRetentionReport } from "../contracts/thread-worktrees.js"
import type { MethodTable } from "../base/methods.js"
import type { ThreadWorktreeService } from "./thread-worktrees.js"
import type { GitDiff } from "../contracts/git-workspace-search.js"
import type { ThreadWorktrees, WorktreeBranch, WorktreeBranchPull, WorktreeInventory, WorktreePull, WorktreeReview, WorktreeStartPoint, WorktreeSummariesHeld, WorktreeSummary, WorktreeRemoval, WorktreeUpdate } from "../contracts/thread-worktrees.js"

interface PullLists {
  /** Open pull requests a new Thread can work on. */
  heads: (cwd: string) => Promise<WorktreePull[] | null>
  /** Recent pull requests in any state, to find each worktree branch's. */
  branches: (cwd: string) => Promise<WorktreeBranchPull[] | null>
}

const UNAVAILABLE = "This Mako couldn't open its Thread store, so it can't keep worktrees."

/** This device's Thread worktrees, removing one that has nothing uncommitted, and keeping spares of a project ready. */
export function declareWorktreeMethods(methods: MethodTable, worktrees: ThreadWorktreeService | null, pulls: PullLists, retention: WorktreeRetention | null = null, saved: (() => Promise<SavedWorktree[]>) | null = null) {
  const report = async (): Promise<WorktreeRetentionReport> => {
    if (!retention) throw new Error(UNAVAILABLE)
    const [preview, list] = await Promise.all([retention.preview(), saved?.()])
    return { ...preview, ...(list && { saved: list }) }
  }
  methods.handle("mako:worktree-retention", report)
  methods.handle("mako:worktree-retention-set", async (settings: WorktreeRetentionSettings): Promise<WorktreeRetentionReport> => {
    if (!retention) throw new Error(UNAVAILABLE)
    await retention.configure(settings)
    retention.changed()
    return report()
  })
  // A retired worktree made again now, as its Thread's next message would: on its branch, with its saved work.
  methods.handle("mako:worktree-bring-back", async (path: string): Promise<WorktreeRestored | null> => {
    if (!worktrees) throw new Error(UNAVAILABLE)
    return (await worktrees.restoreRetired(path)) ?? null
  })
  methods.handle("mako:worktree-branches", async (cwd: string): Promise<WorktreeBranch[]> =>
    (await worktrees?.branches(cwd)) ?? [])
  methods.handle("mako:worktree-pulls", (cwd: string): Promise<WorktreePull[] | null> => pulls.heads(cwd))
  // Answers at once with what's held, and a pass reads behind it: a window never waits for Git. `form` is how the
  // window takes what follows: `changes` for the summaries that changed, each as it's read; none for the whole list
  // on every change, the only form a window of an earlier build knows, which also gets a plain list back. `why` is
  // `focus` when the window asks because it came to the front: the worktrees it shows that no tree watch covers are
  // read then, since nothing else says an editor changed a file in one.
  methods.handle("mako:worktree-summaries", async (form?: "changes", why?: "focus"): Promise<WorktreeSummary[] | WorktreeSummariesHeld> => {
    if (!worktrees) return form === "changes" ? { summaries: [], reading: [] } : []
    const held = await worktrees.heldNow(pulls.branches, form === "changes" ? "changes" : "whole", why === "focus")
    return form === "changes" ? held : held.summaries
  })
  methods.handle("mako:worktree-skip", (conversationId: string): void => {
    worktrees?.skip(conversationId)
  })
  methods.handle("mako:worktrees", (): Promise<ThreadWorktrees> | ThreadWorktrees =>
    worktrees ? worktrees.list() : { root: "", worktrees: [] })
  methods.handle("mako:worktree-inventory", (): Promise<WorktreeInventory> | WorktreeInventory =>
    worktrees ? worktrees.inventory() : { worktrees: [], spares: { count: 0, bytes: null } })
  methods.handle("mako:worktree-review", (path: string): Promise<WorktreeReview> => {
    if (!worktrees) throw new Error(UNAVAILABLE)
    return worktrees.review(path)
  })
  methods.handle("mako:worktree-review-diffs", (path: string): Promise<{ diffs: GitDiff[]; truncated: number }> => {
    if (!worktrees) throw new Error(UNAVAILABLE)
    return worktrees.reviewDiffs(path)
  })
  methods.handle("mako:worktree-merge", (path: string): Promise<{ branch: string; into: string }> => {
    if (!worktrees) throw new Error(UNAVAILABLE)
    return worktrees.merge(path)
  })
  methods.handle("mako:worktree-update", (path: string): Promise<WorktreeUpdate> => {
    if (!worktrees) throw new Error(UNAVAILABLE)
    return worktrees.update(path)
  })
  methods.handle("mako:worktree-ahead", async (path: string): Promise<number | null> =>
    (await worktrees?.ahead(path)) ?? null)
  methods.handle("mako:worktree-start-point", async (cwd: string, fetch: boolean): Promise<WorktreeStartPoint | null> =>
    (await worktrees?.startPoint(cwd, fetch)) ?? null)
  methods.handle("mako:worktree-want", async (cwd: string): Promise<void> => {
    await worktrees?.want(cwd)
  })
  methods.handle("mako:worktree-removal", (path: string): Promise<WorktreeRemoval> => {
    if (!worktrees) throw new Error(UNAVAILABLE)
    return worktrees.removal(path)
  })
  methods.handle("mako:worktree-remove", (path: string): Promise<ThreadWorktrees> => {
    if (!worktrees) throw new Error(UNAVAILABLE)
    return worktrees.remove(path)
  })
}
