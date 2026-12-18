import type { CheckSummary, GitHubStatus, GitStatus, PullRequest } from "./git-workspace-search.js"

/*
 * Git actions that a person takes with a button, an agent takes with a `mako`
 * tool, and a Mako slash command asks the agent to take. Their rules and their
 * words live here once, read by the window and the host alike, so the three
 * ways in can't drift apart.
 */

export function summarizeChecks(checks: readonly CheckSummary[]) {
  let passed = 0
  let failed = 0
  let running = 0
  let cancelled = 0
  for (const check of checks) {
    if (check.state === "passed") passed += 1
    else if (check.state === "failed") failed += 1
    else if (check.state === "running") running += 1
    else if (check.state === "cancelled") cancelled += 1
  }
  return { total: checks.length, passed, failed, running, cancelled }
}

/** Why GitHub won't merge the pull request now, or undefined when it will. */
export function pullMergeReason(pull: Pick<PullRequest, "state" | "mergeable" | "checks" | "reviewDecision">): string | undefined {
  const checks = summarizeChecks(pull.checks)
  if (pull.state !== "open") return `This pull request is already ${pull.state}`
  if (pull.mergeable === "conflicting") return "Resolve merge conflicts first"
  if (checks.failed > 0) return "Fix failing checks first"
  if (checks.running > 0) return "Wait for checks to finish"
  if (checks.cancelled > 0) return "Run the cancelled checks again first"
  if (pull.reviewDecision === "changes") return "Address requested changes first"
  return undefined
}

const RATE_LIMIT_WORDS = "GitHub is rate limiting this login"

/** The host and window say the same safe reason, without gh's output or request details. */
export function githubRateLimitWords(retryAt: number): string {
  const deadline = new Date(retryAt)
  return Number.isNaN(deadline.getTime())
    ? `${RATE_LIMIT_WORDS}. Mako is waiting before asking again.`
    : `${RATE_LIMIT_WORDS} until ${deadline.toISOString().slice(11, 23)} UTC on ${deadline.toISOString().slice(0, 10)}.`
}

/** Whether a call failed for a rate limit: what reaches the window is its words, not the host's error. */
export function isGitHubRateLimitWords(message: string): boolean {
  return message.includes(RATE_LIMIT_WORDS)
}

/** `gh`'s sign-in is there but unreadable (a locked login Keychain): the one thing that fixes it, shared by host and window. */
export const GITHUB_SIGN_IN_LOCKED = "GitHub's sign-in on this Mac can't be read while the login Keychain is locked. Unlock the Mac and Mako will try again."

/** One safe retry message for repository metadata failures, shared by host and window. */
export const GITHUB_REPOSITORY_LOOKUP_FAILED = "GitHub could not read this repository. Check repository access or try again; this does not mean its Git remote is missing."

/** What a cloud machine without GitHub access says: what's missing, then what fixes it. */
export type CloudGitHubWords = { title: string; detail: string }

/**
 * Why a cloud machine can't reach GitHub, and the two things on the desk that fix it: Give access (Mako's GitHub App on
 * the repository) or Use your GitHub sign-in (Settings › Projects & Git, "Open pull requests as me"). The account has neither.
 */
export function cloudGitHubWords(repo: string | undefined): CloudGitHubWords {
  const where = repo ?? "this repository"
  return {
    title: `This cloud machine can't reach ${where} on GitHub yet`,
    detail: `Give Mako's GitHub App access to ${where}, or use your GitHub sign-in for cloud pull requests.`,
  }
}

/** Why a pull request can't be opened from here, or null once GitHub is set up. */
export function pullSetupReason(status: GitHubStatus): string | null {
  if (status.limited) return githubRateLimitWords(status.limited.until)
  if (status.locked) return GITHUB_SIGN_IN_LOCKED
  if (status.repoLookup) return GITHUB_REPOSITORY_LOOKUP_FAILED
  if (!status.installed) return "Install the GitHub CLI to open a pull request."
  if (!status.authenticated && status.cloud) {
    const { title, detail } = cloudGitHubWords(status.repo)
    return `${title}. ${detail}`
  }
  if (!status.authenticated) return "Sign in to GitHub with gh auth login to open a pull request."
  if (!status.repo) return "Add a GitHub remote to open a pull request."
  return null
}

/**
 * The base a branch's pull request targets unless someone picks another: the
 * branch its worktree started from when the remote has it (`origin/main` and
 * `main` both give `main`), otherwise the repository's default. Never the
 * branch itself.
 */
export function pullBaseFor(branch: string, startedFrom: string | null | undefined, remoteBranches: readonly string[], defaultBranch: string | undefined): string | undefined {
  const started = startedFrom?.replace(/^origin\//, "")
  if (started && started !== branch && remoteBranches.includes(started)) return started
  return defaultBranch === branch ? undefined : defaultBranch
}

export const MERGE_METHODS = ["squash", "merge", "rebase"] as const
export type MergeMethod = (typeof MERGE_METHODS)[number]

/** How the Thread's harness writes a pull request's title and body, given with its pull request tool. */
export const PULL_REQUEST_WRITING = `The title is one concise imperative line with no prefix and no trailing period.

When the repository has a pull request template, the body fills in its sections. Otherwise the body is:

## Summary
- Two or three bullets explaining what changed and why

## Test plan
- A short checklist of concrete verification steps

Be specific. Do not invent tests or behavior the changes don't show.`

/** The longest pull request template passed along; the rest is cut. */
export const PULL_TEMPLATE_LIMIT = 4_000

export function clipTemplate(template: string): string {
  return template.length > PULL_TEMPLATE_LIMIT ? `${template.slice(0, PULL_TEMPLATE_LIMIT)}\n…` : template
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`

/** `a`, `a and b`, `a, b and c`, `a, b, c and 2 more files`. */
function listed(names: readonly string[], more: string): string {
  if (names.length > 3) return `${names.slice(0, 3).join(", ")} and ${plural(names.length - 3, more)}`
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join("")
}

/**
 * The repository the Git panel shows, by the name the agent's
 * `pull_request_*` tools take (its folder in the project), when the folder
 * holds several; undefined in a single repository.
 */
export function gitRepositoryName(git: Pick<GitStatus, "root" | "repositories"> | undefined): string | undefined {
  if (!git?.root || !git.repositories || git.repositories.length < 2) return undefined
  return git.repositories.find((repository) => repository.root === git.root)?.label
}

/**
 * A message staged in the composer that asks the Thread's agent to take a Git
 * action, with the tool it uses. `repository` names one repository of a
 * project folder that holds several, by its folder there, as the
 * `pull_request_*` tools take it; worktree_update acts on all of them.
 */
export type GitAction =
  | { kind: "pr"; branch: string; base?: string; draft?: boolean; repository?: string }
  | { kind: "push"; number: number; repository?: string }
  | { kind: "update"; branch: string; from: string }
  | { kind: "resolve"; branch: string; from: string; files: readonly string[]; reference?: string; repository?: string }
  | { kind: "fix-checks"; number: number; failing: readonly string[]; repository?: string }

export function gitActionPrompt(action: GitAction): string {
  const repository = "repository" in action ? action.repository : undefined
  const inRepository = repository ? ` in \`${repository}\`` : ""
  const withRepository = repository ? ` with repository \`${repository}\`` : ""
  switch (action.kind) {
    case "pr": {
      const passed = [repository && `repository \`${repository}\``, action.base && `base \`${action.base}\``, action.draft && "draft: true"].filter((part): part is string => Boolean(part))
      return `Open a pull request for \`${action.branch}\`${inRepository}${action.base ? ` into \`${action.base}\`` : ""}${action.draft ? " as a draft" : ""}. Call pull_request_status${withRepository} for the base, the commits it would carry and the repository's template, and commit anything that belongs in it. Then write the title and body from what this branch does and why, and open it with pull_request_open${passed.length ? ` with ${listed(passed, "more")}` : ""}. Reply with its link.`
    }
    case "push":
      return `Bring #${action.number}${inRepository} up to date: commit what belongs in it, then call pull_request_open${withRepository} to push. If its title or body no longer says what the branch does, pass new ones.`
    case "update":
      return `Update \`${action.branch}\` from \`${action.from}\` with worktree_update. If it stops on conflicts, resolve each one keeping what both sides meant, stage the files, finish with \`git merge --continue\`, then run the checks.`
    case "resolve":
      return `Merging ${action.from} into ${action.branch}${inRepository} stopped on conflicts in ${listed(action.files, "more file")}.${action.reference ? ` ${action.reference} has what Git reported.` : ""} Resolve each one keeping what both sides meant, stage the files, and finish with \`git merge --continue\`${repository ? " in that repository's folder" : ""}.`
    case "fix-checks":
      return `${action.failing.length ? `${listed(action.failing, "more check")} ${action.failing.length === 1 ? "is" : "are"} failing` : "Checks are failing"} on #${action.number}${inRepository}. Call pull_request_status with logs: true${repository ? ` and repository \`${repository}\`` : ""} to read why, fix the cause here, run the same check locally when you can, commit, and push with pull_request_open${withRepository}.`
  }
}

/** What the window knows about the checkout, for Mako's slash commands. */
export interface GitCommandFacts {
  /** The checked-out branch, or null when detached. */
  branch: string | null
  /** Why GitHub can't be used here, or null when it can; undefined while unknown. */
  github: string | null | undefined
  defaultBranch?: string
  /** A merge, rebase or similar in progress. */
  operation?: string | null
  /** This Thread's own worktree, when it edits in one. */
  worktree?: {
    /** The main checkout's branch, which this one lands in. */
    into: string | null
    behind: { from: string; commits: number } | null
  }
  /** The branch's open pull request. */
  pull?: { number: number; failing: readonly string[] } | null
  /** In a project folder holding several repositories, the one shown, as the `pull_request_*` tools take it. */
  repository?: string
}

export type GitCommandName = "pr" | "update" | "fix-checks"

export interface GitCommand {
  name: GitCommandName
  /** What it does here, or why it can't. */
  hint: string
  /** Set when it can't be used now. */
  blocked?: string
  /** The message it stages, when it can be used. */
  prompt?: string
}

/** Mako's Git commands for the slash menu, each with what it does here or why it can't. */
export function gitCommands(facts: GitCommandFacts): GitCommand[] {
  const { branch, worktree, pull, repository } = facts
  const inRepository = repository ? ` in ${repository}` : ""
  const pr = ((): GitCommand => {
    if (facts.github === undefined) return { name: "pr", hint: "Open a pull request", blocked: "Checking GitHub…" }
    if (facts.github) return { name: "pr", hint: "Open a pull request", blocked: facts.github }
    if (!branch) return { name: "pr", hint: "Open a pull request", blocked: "Check out a branch first." }
    if (pull) return { name: "pr", hint: `Push new commits to #${pull.number}${inRepository}`, prompt: gitActionPrompt({ kind: "push", number: pull.number, repository }) }
    if (!worktree && branch === facts.defaultBranch)
      return { name: "pr", hint: "Open a pull request", blocked: `Pull requests come from a branch other than ${branch}. Start this work on its own branch first.` }
    return { name: "pr", hint: `Open a pull request for ${branch}${inRepository}`, prompt: gitActionPrompt({ kind: "pr", branch, repository }) }
  })()
  const update = ((): GitCommand => {
    const hint = `Merge ${worktree?.behind?.from ?? "main"}'s new commits into this branch`
    if (!worktree || !branch) return { name: "update", hint, blocked: "Only a Thread on its own branch updates from main." }
    if (facts.operation) return { name: "update", hint, blocked: `Finish the ${facts.operation} first.` }
    if (!worktree.behind) return { name: "update", hint, blocked: "Git couldn't tell which branch new Threads start from." }
    if (!worktree.behind.commits) return { name: "update", hint, blocked: `Already has everything in ${worktree.behind.from}.` }
    const { from, commits } = worktree.behind
    return { name: "update", hint: `${from} has ${plural(commits, "commit")} this branch doesn't`, prompt: gitActionPrompt({ kind: "update", branch, from }) }
  })()
  const fix = ((): GitCommand => {
    const hint = "Read why checks fail, fix and push"
    if (!pull) return { name: "fix-checks", hint, blocked: "Open a pull request first; its checks run on GitHub." }
    if (!pull.failing.length) return { name: "fix-checks", hint, blocked: `No checks are failing on #${pull.number}.` }
    return { name: "fix-checks", hint: `${listed(pull.failing, "more check")} failing on #${pull.number}${inRepository}`, prompt: gitActionPrompt({ kind: "fix-checks", number: pull.number, failing: pull.failing, repository }) }
  })()
  return [pr, update, fix]
}
