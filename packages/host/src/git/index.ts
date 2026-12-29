import { join } from "node:path"
import type { MethodTable } from "../base/methods.js"
import type { HostEnvironment } from "../base/host-environment.js"
import type { DomainSecrets } from "../base/host-secrets.js"
import { installGitIpc, openUtilityModels, type GitTab, type HarnessOrderPreference } from "./methods.js"
import { UtilityWork } from "./utility-work.js"
import type { RecordHelperRun } from "./helper-tally.js"
import { localWords } from "@mako/protocol/computer-words"
import { GitHubSignIn } from "./github-sign-in.js"
import type { GitHubCloudAccount, GitHubConnectAnswer } from "../contracts/github-sign-in.js"
import { hostLog } from "../base/host-log.js"
import { installGitHubCli } from "./github-cli-install.js"
import { forgetGitHubReads, githubApi, githubStatus, githubViewer, listPulls, listRemoteBranches, pullForBranch, repoAvatar, userAvatar, type CreatePullOptions } from "./github.js"
import { mergePullRequest, openPullRequest, rerunFailedChecks, type PersonOf } from "./pull-requests.js"
import type { MergeMethod } from "../contracts/git-actions.js"
import type { PullRequestSearchRequest } from "../contracts/pull-request-search.js"
import { PullRequestSearch } from "./pull-request-search.js"
import type { IssueSearchRequest } from "../contracts/issue-search.js"
import { IssueSearch } from "./issue-search.js"
import { ProjectBoard } from "./project-board.js"
import { projectImage } from "./project-image.js"
import type { BoardPullRequest, BoardRequest } from "../contracts/project-pulls.js"
import type { BoardIssueRequest, IssueThread } from "../contracts/thread-issues.js"
import type { Git } from "@mako/git"

export { projectAuthorities, startProjectWorker, provisionProjectQueue, submitProjectChange, type Authority, type ProjectResults } from "./project-worker.js"
export { integrationEvidence, integrationReader } from "./integration-evidence.js"
export type { IntegrationQueue, IntegrationWorker } from "./integration-queue.js"

export type { GitTab } from "./methods.js"
export { WorkspaceGit, previewDiffs, treeDiff, treeFiles } from "./workspace-git.js"
export { hostGit } from "./host-git.js"
export { CommitAttribution, type CommitAttributionSettings } from "./commit-attribution.js"
export { PullRequestCredit } from "./pull-request-credit.js"
export { ghAnswer, GitHubRateLimitError, LIMIT_CHECK_EVERY_MS, type GitHubAnswer } from "./github-reads.js"
export { discoverRepositories, MAX_PROJECT_REPOSITORIES, projectRepositories } from "./repository-discovery.js"
export { checkoutStatuses, type CheckoutStatuses } from "./checkout-status.js"
export { editPull, forgetGitHubReads, githubApi, openPullsFrom, githubStatus, listBranchPulls, listPullHeads, readPull, PullReadError, RequiredChecks, type GitHubRunner, type PullTarget } from "./github.js"
export { machinePullRequestsAs, pullRequestTools, registerPullRequestTools, type LandedPull, type PullRequestTools, type ReachableRepository, type RepositoryPlace } from "./pull-request-tools.js"
export { DiffComments, DiffCommentMissing, declareDiffCommentMethods, diffCommentTools, registerDiffCommentTools, type DiffCommentTools } from "./diff-comments.js"
export { AccountLandLeases, BaseMovedError, LandLeases, LandWaitError, type LandAccount, type LandBook } from "./land-lease.js"
export { filesWords, PullBases, type BasePull, type BaseStanding, type BaseTaken } from "./pull-base.js"
export { githubIssueSource, readIssue } from "./github-issues.js"
export { registerIssueTools, type IssueToolDeps } from "./issue-tools.js"

export { UtilityRunWhen } from "./automation-run-when.js"

interface GitMethodsDeps {
  /** Thread worktrees remember each branch's pull request; a new or merged one makes them read it again. */
  worktrees: { forgetPulls(): void } | null
  withHost<T>(run: (host: GitTab) => T | Promise<T>): Promise<T>
  git: Git
  environment: Pick<HostEnvironment, "dataRoot" | "appData">
  secrets: DomainSecrets
  /** The usage ledger's record of model calls Mako makes itself: commit drafts and connection checks. */
  recordHelperRun?: RecordHelperRun
  /** On a cloud machine: whether its pull requests go as its person, asked before each write (`pull-requests.ts`). */
  person?: PersonOf
  /** The person's GitHub token from their account, for this Mac's gh: what a new Mac signs gh in with in one click. */
  accountGitHub?: () => Promise<{ token: string; login: string } | null>
  /** Connect GitHub for the cloud: the account checks a gh sign-in's token with GitHub and keeps who it is, never the token. */
  connectAccountGitHub?: (token: string) => Promise<GitHubCloudAccount>
  /** The harness order as it follows the person's account (`HarnessOrderPreference`). */
  harnessOrder?: HarnessOrderPreference
  /** The Threads linked to an issue, from the Thread store, for the board's issues (`thread-issues.ts`). */
  issueThreads?: (repository: string, number: number) => IssueThread[]
  /** The pull requests whose failed checks a Thread or a run is fixing now, by `boardKey` (`PullChecks`). */
  fixingPulls?: () => ReadonlySet<string>
}

/** Status, staging, commits and their drafts, and the pull requests of the tab in front. Its utility models' work, for what else asks a fast model (`UtilityRunWhen`). */
export function declareGitMethods(methods: MethodTable, { worktrees, withHost, git, environment, secrets, recordHelperRun, person, harnessOrder, accountGitHub, connectAccountGitHub, issueThreads, fixingPulls }: GitMethodsDeps): UtilityWork {
  const models = openUtilityModels(environment, secrets, recordHelperRun)
  const avatars = join(environment.dataRoot, "avatars")
  const pullSearch = new PullRequestSearch()
  const issueSearch = new IssueSearch()
  const board = new ProjectBoard({ api: githubApi, viewer: githubViewer, ...(issueThreads && { issueThreads }), ...(fixingPulls && { fixing: fixingPulls }) })
  const work = new UtilityWork({ models })
  installGitIpc(methods, { withHost, git, models, work, record: recordHelperRun, ...(harnessOrder && { harnessOrder }) })
  methods.handle("mako:github-status", () => withHost((h) => githubStatus(h.gitWorkspace)))
  // Connect GitHub finishes here: gh's own device sign-in, its code shown in Mako, GitHub's page in the browser.
  const signIn = new GitHubSignIn({ done: () => forgetGitHubReads() })
  methods.handle("mako:github-sign-in", () => signIn.start())
  // No GitHub CLI: Mako installs it, so Connect GitHub never stops at a command for the person to run.
  methods.handle("mako:github-cli-install", async () => {
    const installed = await installGitHubCli()
    await forgetGitHubReads()
    return installed
  })
  methods.handle("mako:github-sign-in-finished", () => signIn.finished())
  methods.handle("mako:github-sign-in-cancel", () => signIn.cancel())
  // A new Mac signs gh in with the GitHub token the person already gave their account: one click, no code to enter.
  methods.handle("mako:github-sign-in-account", async () => {
    const taken = await accountGitHub?.()
    if (!taken) throw new Error(localWords("Your account keeps no GitHub token for this Mac to use"))
    return signIn.withToken(taken.token)
  })
  // Connect GitHub for the cloud, pressed by the person: gh's sign-in here says who they are on GitHub, once, so Mako's
  // GitHub App gives their cloud Threads the repositories that GitHub user can read. gh not signed in is said, for the
  // press to sign it in first; the token never stays anywhere but gh's own store.
  methods.handle("mako:github-connect", async (): Promise<GitHubConnectAnswer> => {
    if (!connectAccountGitHub) throw new Error(localWords("This Mac isn't signed in to Mako Cloud"))
    const token = await signIn.token()
    if (!token) return { connected: false, reason: "no-sign-in" }
    const github = await connectAccountGitHub(token)
    hostLog("github", "GitHub connected for the cloud", { login: github.login ?? "", source: github.source })
    return { connected: true, github }
  })
  methods.handle("mako:pull-request", () => withHost((h) => pullForBranch(h.gitWorkspace)))
  methods.handle("mako:pull-requests", (limit?: number) => withHost((h) => listPulls(h.gitWorkspace, limit)))
  /** Any pull request of the repository by number, title, head branch or author, for the composer's `#`. */
  methods.handle("mako:pull-request-search", (request: PullRequestSearchRequest) => withHost((h) => pullSearch.search(h.gitWorkspace, request)))
  /** Any issue of the repository by number, title, label or author, for the composer's `#` beside its pull requests. */
  methods.handle("mako:issue-search", (request: IssueSearchRequest) => withHost((h) => issueSearch.search(h.gitWorkspace, request)))
  /** Projects' pull requests or issues across their repositories, for the right panel and the Pull requests page. */
  methods.handle("mako:project-board", (request: BoardRequest) => board.read(request))
  /** One pull request a board listed, opened: its words, checks, reviews and files. */
  methods.handle("mako:board-pull", (request: BoardPullRequest) => board.detail(request))
  /** One issue a board listed, opened: its words, labels and assignees, and the Threads linked to it. */
  methods.handle("mako:board-issue", (request: BoardIssueRequest) => board.issue(request))
  methods.handle("mako:pull-branches", () => withHost((h) => listRemoteBranches(git, h.gitWorkspace)))
  methods.handle("mako:create-pull", (options: CreatePullOptions) =>
    withHost(async (h) => {
      const opened = await openPullRequest(git, h.gitWorkspace, options, undefined, person)
      worktrees?.forgetPulls()
      board.forget()
      return opened.pull
    })
  )
  methods.handle("mako:merge-pull", (strategy: MergeMethod, as?: "app") =>
    withHost(async (h) => {
      const { pull } = await mergePullRequest(h.gitWorkspace, strategy, person, as === "app")
      worktrees?.forgetPulls()
      board.forget()
      return pull
    })
  )
  methods.handle("mako:rerun-checks", () => withHost((h) => rerunFailedChecks(git, h.gitWorkspace)))
  methods.handle("mako:repo-avatar", (owner: string) => repoAvatar(owner, avatars))
  methods.handle("mako:project-image", (folder: string) => projectImage(folder))
  methods.handle("mako:user-avatar", () => withHost((h) => userAvatar(h.gitWorkspace, avatars)))
  return work
}
