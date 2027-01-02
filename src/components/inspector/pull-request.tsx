import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Action, IconAction } from "@/components/ui/kit"
import { harnessLabels, useHarnessIdentity } from "@/lib/harness-label"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { handGitAction, type GitHandoff } from "@/state/git-actions"
import { GITHUB_REPOSITORY_LOOKUP_FAILED, GITHUB_SIGN_IN_LOCKED, githubRateLimitWords, pullBaseFor } from "@mako/host/contracts/git-actions"
import { SearchSelect } from "@/components/ui/search-select"
import { desktop } from "@/state/desktop"
import { github, pullComposer, pullRequestAttachment, toastPersonToken, useBranchPull, usePullComposer } from "@/state/github"
import { useSession } from "@/state/session"
import { CloudGitHubAccess } from "./cloud-github-access"
import { useOnScreen } from "@/state/thread-sessions"
import { useThreads } from "@/state/threads"
import { prefsStore, setPref } from "@/state/prefs"
import { refreshWorktreeSummaries, useRepositoryWorktree } from "@/state/worktrees"
import { pullMergeReason, summarizeChecks } from "@/lib/pull-requests"
import { cn } from "@/lib/utils"
import type { GitHubStatus, PullRequest as Pull } from "@/lib/types"
import {
  GitPullRequestIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"

/**
 * The pull request for this branch.
 *
 * Under the commit box rather than in a tab of its own, because it is the end
 * of one continuous motion — stage, commit, push, open — and splitting the last
 * step into separate chrome would make it read as a different activity than it
 * is. The Git control above opens the form and acts on the pull request; this
 * card is the form, what GitHub says about the open one, and how to set GitHub
 * up where that's missing.
 */
export function PullRequestCard() {
  const branchPull = useBranchPull()
  const ahead = useSession((state) => state.git?.ahead ?? 0)
  const upstream = useSession((state) => state.git?.upstream)
  const behind = useSession((state) => state.git?.behind ?? 0)
  const repository = useSession((state) => state.elsewhere ? undefined : state.git?.root)
  const worktree = useRepositoryWorktree(repository)
  const composing = usePullComposer(branchPull?.root)

  if (!branchPull) return null
  const { status, pull, loading, branch, root } = branchPull

  if (composing) {
    return <ComposePull
      base={status.defaultBranch}
      startedFrom={worktree?.start?.from}
      branch={branch}
      onOpened={worktree ? () => {
        setPref("landWith", { ...prefsStore.get().landWith, [worktree.repoRoot]: "pull" })
        void refreshWorktreeSummaries().catch(() => {})
      } : undefined}
      onDone={pullComposer.close}
    />
  }
  // A Thread's own worktree shows its branch in Since main, above the changes.
  if (worktree) return null

  const onDefault = Boolean(status.defaultBranch && branch === status.defaultBranch)
  const unpublished = Boolean(branch) && !upstream
  const hasWork = onDefault ? ahead > 0 : ahead > 0 || unpublished

  // A cloud machine reaches GitHub with the account's access: what's missing is fixed from here, never with `gh`.
  if (status.cloud && !status.authenticated) return <CloudGitHubAccess repo={status.repo} />
  if (retrying(status) || !status.installed || !status.authenticated || !status.repo) {
    // The one place a "connect" affordance belongs is exactly where the
    // feature would live — hiding it from the people who have not set it
    // up is how a capability stays undiscovered.
    if (!hasWork) return <ConnectGitHubRow status={status} />
    return <GitHubSetup status={status} />
  }

  if (pull) return <PullSummary pull={pull} loading={loading} root={root} />
  if (!onDefault && hasWork && behind > 0) return <BehindBranch behind={behind} upstream={upstream} />
  return null
}

/** A refusal that goes by itself (a rate limit, a locked Keychain, a failed lookup): Mako asks again, nobody signs in. */
function retrying(status: GitHubStatus): boolean {
  return Boolean(status.limited || status.locked || status.repoLookup)
}

/** What a refusal that goes by itself says. */
function retryingWords(status: GitHubStatus): string {
  return status.limited ? githubRateLimitWords(status.limited.until) : status.locked ? GITHUB_SIGN_IN_LOCKED : GITHUB_REPOSITORY_LOOKUP_FAILED
}

/**
 * A quiet doorway where the PR flow will live once GitHub is connected.
 * Three different "no"s keep three different sentences — a missing CLI, a
 * missing login, and a repo with no GitHub remote are fixed differently.
 */
function ConnectGitHubRow({ status }: { status: GitHubStatus }) {
  const label = retrying(status)
    ? retryingWords(status)
    : !status.installed
    ? "Install the gh CLI to track pull requests"
    : !status.authenticated
      ? "Sign in to GitHub to track pull requests"
      : "Add a GitHub remote to track pull requests"
  const copy = () => {
    void navigator.clipboard.writeText("gh auth login")
    toast.success("Copied gh auth login")
  }
  return (
    <div className="shrink-0 px-2.5 py-2">
      <button
        type="button"
        title={retrying(status) ? label : undefined}
        onClick={!retrying(status) && status.installed && !status.authenticated ? copy : undefined}
        className={cn(
          "flex w-full items-center gap-2 px-2 py-1.5 text-left text-label text-faint",
          !retrying(status) && status.installed && !status.authenticated &&
            "pressable transition-colors duration-100 hover:bg-fill-hover hover:text-foreground"
        )}
      >
        <GitPullRequestIcon className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
    </div>
  )
}

function GitHubSetup({ status }: { status: GitHubStatus }) {
  const copyLogin = () => {
    void navigator.clipboard.writeText("gh auth login")
    toast.success("Copied gh auth login")
  }
  const title = retrying(status)
    ? retryingWords(status)
    : !status.installed
    ? "Install the GitHub CLI to open a pull request"
    : !status.authenticated
      ? "Sign in to GitHub before opening a pull request"
      : "Add a GitHub remote before opening a pull request"
  const detail = retrying(status)
    ? "Mako will retry automatically."
    : !status.installed
    ? "Mako uses the gh CLI so it can reuse your existing GitHub account."
    : !status.authenticated
      ? "Run gh auth login once; Mako will use that login without asking again."
      : "Push this repository to GitHub, then refresh the Changes panel."

  return (
    <div className="flex shrink-0 items-start gap-2 px-3 py-2.5">
      <GitPullRequestIcon className="mt-px size-3.5 shrink-0 text-faint" />
      <span className="min-w-0 flex-1 text-label leading-snug">
        <span className="block text-muted-foreground">{title}</span>
        <span className="block text-faint">{detail}</span>
      </span>
      {!retrying(status) && status.installed && !status.authenticated ? (
        <Action tone="ghost" size="xs" className="-my-0.5" onClick={copyLogin}>Copy login command</Action>
      ) : null}
    </div>
  )
}

function BehindBranch({ behind, upstream }: { behind: number; upstream?: string }) {
  const copyUpdate = () => {
    void navigator.clipboard.writeText("git pull --rebase")
    toast.success("Copied git pull --rebase")
  }
  return (
    <div className="shrink-0 px-2.5 py-2">
      <div className="flex items-center gap-2 bg-caution/10 px-2 py-1.5 ring-1 ring-caution/20">
        <GitPullRequestIcon className="size-3.5 shrink-0 text-caution" />
        <span className="min-w-0 flex-1 text-label leading-relaxed text-muted-foreground">
          This branch is {behind} {behind === 1 ? "commit" : "commits"} behind {upstream ?? "its upstream"}. Update it before opening a pull request; Mako will never force-push it.
        </span>
        <Action tone="ghost" size="xs" onClick={copyUpdate}>Copy update command</Action>
      </div>
    </div>
  )
}

/**
 * Opening the pull request.
 *
 * The Thread's harness writes it by default: it knows why the work was
 * done, reads the branch's commits and the repository's template with its
 * pull request tool, and opens it, pushing the branch first. It does so in
 * the session on screen, or in a new session of the Thread. Writing the
 * title and description yourself is the override, and nothing is published
 * until its button is pressed.
 */
function ComposePull({
  base,
  startedFrom,
  branch,
  onDone,
  onOpened,
  className,
}: {
  /** The repository's default branch, until the branch list says better. */
  base?: string
  /** Where this worktree's branch started (`origin/main`), which the base follows when the remote has it. */
  startedFrom?: string | null
  branch?: string
  onDone: () => void
  onOpened?: () => void
  className?: string
}) {
  const live = useAcp((state) => activeLiveAcp(state)?.session.harness)
  const composing = useThreads((state) => state.composerHarness)
  const onScreen = useOnScreen()
  useHarnessIdentity()
  const harness = live ?? composing
  const named = harness ? harnessLabels()[harness] : undefined
  const agent = named || "the agent"
  const [writing, setWriting] = useState(false)
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [draft, setDraft] = useState(false)
  const [busy, setBusy] = useState(false)
  const [branches, setBranches] = useState<string[]>(base ? [base] : [])
  const [selectedBase, setSelectedBase] = useState(base)
  // A base the person picked stays picked when the list arrives.
  const picked = useRef(false)

  useEffect(() => {
    void github
      .listBranches()
      .then((next) => {
        const preferred = (branch && pullBaseFor(branch, startedFrom, next, base)) ?? base
        const ordered = preferred
          ? [preferred, ...next.filter((branchName) => branchName !== preferred && branchName !== branch)]
          : next.filter((branchName) => branchName !== branch)
        setBranches(ordered)
        if (!picked.current) setSelectedBase(ordered[0])
      })
      .catch(() => {})
  }, [base, branch, startedFrom])

  const hand = (where: GitHandoff) => {
    if (!branch) return
    void handGitAction({ kind: "pr", branch, base: selectedBase, draft }, where)
      .then(onDone)
      .catch((error) => toast.error(error instanceof Error ? error.message : String(error)))
  }

  const create = useCallback(async function createPullRequest(as?: "app") {
    if (!title.trim() || busy) return
    setBusy(true)
    try {
      const pull = await github.create({
        title: title.trim(),
        body: body.trim(),
        base: selectedBase,
        draft,
        ...as && { as },
      })
      toast.success(pull ? `Opened #${pull.number}` : "Pull request opened")
      onOpened?.()
      onDone()
    } catch (error) {
      if (error instanceof Error && toastPersonToken(error, () => void createPullRequest("app"))) return
      toast.error("Pull request was not created", {
        duration: ACTION_TOAST_MS,
        description: error instanceof Error ? error.message : String(error),
        action: { label: "Retry", onClick: () => void createPullRequest() },
      })
    } finally {
      setBusy(false)
    }
  }, [body, busy, draft, onDone, onOpened, selectedBase, title])

  const draftToggle = (
    <button
      type="button"
      aria-pressed={draft}
      onClick={() => setDraft(!draft)}
      className={cn(
        "pressable h-7 px-2 text-label transition-colors duration-100",
        draft ? "bg-fill-selected text-foreground" : "text-faint hover:text-foreground"
      )}
    >
      As draft
    </button>
  )
  // In the Thread's new tab, the session on screen is already a new one.
  const newSession = Boolean(onScreen.thread) && !onScreen.draft

  return (
    <section aria-label="Open a pull request" className={cn("shrink-0 px-2.5 py-2", className)}>
      <div className="mb-1.5 flex items-center gap-2">
        <GitPullRequestIcon className="size-3.5 shrink-0 text-faint" />
        <span className="min-w-0 truncate text-ui text-faint">
          {branch} →
        </span>
        <SearchSelect
          value={selectedBase ?? ""}
          label="Pull request base branch"
          searchPlaceholder="Search branches"
          className="min-w-0 flex-1"
          options={branches.map((branchName) => ({
            value: branchName,
            label: branchName,
          }))}
          onChange={(next) => {
            picked.current = true
            setSelectedBase(next)
          }}
        />
        <IconAction label="Cancel" size="xs" onClick={onDone}>
          <XIcon />
        </IconAction>
      </div>

      {writing ? (
        <>
          <input
            autoFocus
            aria-label="Pull request title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Title"
            className="mb-1 h-8 w-full bg-raised px-2 text-ui ring-1 ring-hairline placeholder:text-faint focus:outline-none focus-visible:ring-border"
          />
          <textarea
            aria-label="Pull request description"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder="What changed, and why"
            rows={4}
            className="w-full resize-none bg-raised px-2 py-1.5 text-ui leading-relaxed ring-1 ring-hairline placeholder:text-faint focus:outline-none focus-visible:ring-border"
          />
          <div className="mt-1.5 flex items-center gap-1.5">
            <Action tone="solid" size="sm" disabled={!title.trim() || busy} onClick={() => void create()}>
              {busy ? "Opening…" : draft ? "Open as draft" : "Create pull request"}
            </Action>
            {draftToggle}
            <Action tone="ghost" size="xs" className="ml-auto" disabled={!branch} onClick={() => setWriting(false)}>
              Let {agent} write it
            </Action>
          </div>
        </>
      ) : (
        <>
          <p className="text-label leading-snug text-muted-foreground">
            {named || "The agent"} writes the title and description from the branch's commits and the repository's template, then opens
            it into {selectedBase ?? "the base"}{draft ? " as a draft" : ""}, pushing the branch first.
          </p>
          <div className="mt-2 flex items-center gap-1.5">
            <Action tone="solid" size="sm" disabled={!branch} onClick={() => hand("here")}>
              Ask {agent}
            </Action>
            {newSession ? (
              <Action tone="tonal" size="sm" disabled={!branch} onClick={() => hand("new")}>
                In a new session
              </Action>
            ) : null}
            {draftToggle}
            <Action tone="ghost" size="xs" className="ml-auto" onClick={() => setWriting(true)}>
              Write it yourself
            </Action>
          </div>
        </>
      )}
    </section>
  )
}

/** The branch's pull request in the composer, as the `@` menu adds it. */
function attachPull() {
  const file = pullRequestAttachment()
  if (!file) return void toast.info("This branch has no pull request on GitHub.")
  window.dispatchEvent(new CustomEvent("mako:attach", { detail: { files: [file], text: (references: string) => references } }))
}

/** An open pull request, in one line plus whatever CI has to say; the Git control above merges it or hands failing checks to the agent. */
function PullSummary({ pull, loading, root }: { pull: Pull; loading: boolean; root: string }) {
  const checks = useMemo(() => summarizeChecks(pull.checks), [pull.checks])

  const open = pull.state === "open"
  const reason = open ? pullMergeReason(pull) : undefined
  const review = pull.reviewDecision === "approved" ? "Approved" : pull.reviewDecision === "changes" ? "Changes requested" : pull.reviewDecision === "required" ? "Review needed" : undefined
  return (
    <div className="shrink-0 px-2.5 py-2">
      <div className="flex items-start gap-1.5">
        <button
          type="button"
          onClick={() => void desktop.openUrl(pull.url)}
          title={pull.url}
          aria-label={`Open #${pull.number} on GitHub, ${pull.title}`}
          className="flex min-w-0 flex-1 items-start gap-2 text-left text-ui font-medium text-foreground hover:underline"
        >
          <GitPullRequestIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <span className="line-clamp-2 wrap-anywhere">{pull.title}</span>
        </button>
        <IconAction label="Refresh" size="xs" onClick={() => void github.refresh(root, pull.head)} data-on={loading || undefined}>
          <Spinner icon={RefreshCwIcon} turning={loading} />
        </IconAction>
        <IconAction label="Add to your message" size="xs" onClick={() => attachPull()}>
          <MessageSquarePlusIcon />
        </IconAction>
      </div>
      <div className="tabular mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pl-[22px] text-label text-muted-foreground">
        <span>#{pull.number} · {open && pull.draft ? "Draft" : pull.state}</span>
        <span className="max-w-full truncate" title={pull.base}>into {pull.base}</span>
        <span className="text-added">+{pull.additions}</span>
        <span className="text-removed">−{pull.deletions}</span>
        {open && review ? <span>{review}</span> : null}
        {open && checks.failed ? <span className="text-negative">{checks.failed} failing</span> : null}
        {open && checks.running ? <span>{checks.running} running</span> : null}
        {open && checks.cancelled ? <span>{checks.cancelled} cancelled</span> : null}
        {open && checks.passed > 0 && checks.passed === checks.total ? <span>Checks passed</span> : null}
      </div>
      {reason ? <p className={cn("mt-1 pl-[22px] text-label font-medium", checks.failed || pull.mergeable === "conflicting" ? "text-negative" : "text-muted-foreground")}>{reason}</p> : null}
    </div>
  )
}
