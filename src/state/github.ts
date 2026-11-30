import { useEffect } from "react"
import { createHook, createStore } from "@/state/store"
import { store as sessionStore, useSession } from "@/state/session"
import { getMako, hasBridge } from "@/lib/bridge"
import type { GitHubStatus, PullRequest } from "@/lib/types"
import { toast } from "sonner"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import type { MergeMethod } from "@mako/host/contracts/git-actions"
import type { AttachmentInput } from "@/lib/attachments"
import { pullRequestContext } from "@/lib/pull-request-context"
import { GITHUB_PERSON_SETTINGS, MAKO_GITHUB_APP, personTokenWords, readPersonTokenProblem } from "@mako/host/contracts/github-person"

/**
 * The pull request for the branch you are on.
 *
 * Refreshed on demand rather than polled. A PR's checks do move on their own,
 * but polling GitHub every few seconds for a repo nobody is looking at is the
 * kind of background cost that shows up as a fan spinning — so it refreshes
 * when the panel appears, when the branch changes, and when you ask. A timed
 * refusal gets one retry at its deadline so an idle panel can recover too.
 */

export interface GitHubState {
  status?: GitHubStatus
  pull?: PullRequest | null
  loading: boolean
  /** The branch the current `pull` was fetched for, so a switch invalidates it. */
  branch?: string
  root?: string
  statusRoot?: string
  /** The signed-in user's avatar as a data URL, for the identity badge. */
  userAvatar?: string
}

export const githubStore = createStore<GitHubState>({ loading: false })
export const useGitHub = createHook(githubStore)

let statusGeneration = 0
let pullGeneration = 0
let statusLoad: Promise<void> | null = null
let statusLoadRoot: string | undefined
let statusRetry: ReturnType<typeof setTimeout> | undefined
/** Pull request reads in flight by repository and branch, so every panel that asks shares one. */
const refreshing = new Map<string, Promise<void>>()

function clearStatusRetry() {
  clearTimeout(statusRetry)
  statusRetry = undefined
}

/** One shared deadline, never a timer per card or a poll of GitHub. */
function retryStatus(status: GitHubStatus, generation: number, root?: string) {
  const until = Math.max(status.limited?.until ?? 0, status.repoLookup?.until ?? 0)
  const delay = until - Date.now()
  if (!Number.isFinite(delay) || delay <= 0) return
  statusRetry = setTimeout(() => {
    statusRetry = undefined
    if (generation !== statusGeneration || githubStore.get().status !== status) return
    const git = sessionStore.get().git
    if (root !== undefined && root !== git?.root) return
    if (git?.root) void github.refresh(git.root, git.branch)
    else void github.ensureStatus(root)
  }, delay)
}

async function readPull(root: string, branch?: string) {
  if (!hasBridge()) return
  await github.ensureStatus(root)
  const status = githubStore.get()
  if (status.root !== root || status.statusRoot !== root) return
  if (status.status?.limited || !status.status?.authenticated || !status.status.repo) {
    githubStore.set({ pull: null, loading: false, branch, root })
    return
  }
  const mine = ++pullGeneration
  githubStore.set({ loading: true })
  const pull = await getMako().pullRequest().catch(() => null)
  if (mine !== pullGeneration || githubStore.get().root !== root) return
  githubStore.set({ pull, loading: false, branch, root })
}

/**
 * A pull request the sidebar couldn't open or merge as the person (their own GitHub token, on a cloud Thread): said as
 * the problem it is, with Update token and the person's choice to go as Mako's App this once, which `again` does.
 * False for any other failure, which its caller says as before.
 */
export function toastPersonToken(error: Error, again: () => void): boolean {
  const problem = readPersonTokenProblem(error.message)
  if (!problem) return false
  const { title, detail } = personTokenWords(problem)
  toast.error(title, {
    duration: ACTION_TOAST_MS,
    description: detail,
    action: { label: "Update token", onClick: () => window.dispatchEvent(new CustomEvent("mako:settings", { detail: GITHUB_PERSON_SETTINGS })) },
    cancel: { label: `Open as ${MAKO_GITHUB_APP}`, onClick: again },
  })
  return true
}

export const github = {
  async ensureStatus(root?: string) {
    if (!hasBridge()) return
    const current = githubStore.get()
    if (
      current.status &&
      (root === undefined || current.statusRoot === root) &&
      (!current.status.limited || current.status.limited.until > Date.now()) &&
      (!current.status.repoLookup || current.status.repoLookup.until > Date.now())
    )
      return
    if (statusLoad && (root === undefined || statusLoadRoot === root))
      return statusLoad
    const mine = ++statusGeneration
    clearStatusRetry()
    if (root !== undefined) {
      pullGeneration += 1
      githubStore.set({
        root,
        pull: null,
        branch: undefined,
        loading: true,
      })
    }
    statusLoadRoot = root
    statusLoad = getMako()
      .githubStatus()
      .then((status) => {
        if (mine !== statusGeneration) return
        githubStore.set({
          status,
          statusRoot: root,
          root: root ?? current.root,
          loading: false,
          userAvatar: status.authenticated
            ? githubStore.get().userAvatar
            : undefined,
        })
        retryStatus(status, mine, root)
        void github.ensureUserAvatar()
      })
      .catch(() => {
        if (mine === statusGeneration) githubStore.set({ loading: false })
      })
      .finally(() => {
        if (mine !== statusGeneration) return
        statusLoad = null
        statusLoadRoot = undefined
      })
    return statusLoad
  },

  /** Starts `gh`'s sign-in on this Mac: the one-time code, and GitHub's page to enter it on. */
  startSignIn: () => getMako().githubSignIn(),
  /** Installs the GitHub CLI, then reads gh's standing again. */
  async installCli() {
    const installed = await getMako().githubCliInstall()
    await github.reloadStatus()
    return installed
  },
  /** Resolves once the sign-in started here ends, confirmed by GitHub or not. */
  signInFinished: () => getMako().githubSignInFinished(),
  cancelSignIn: () => getMako().githubSignInCancel(),
  /** Signs gh in with the account's GitHub token, then reads gh's standing again. */
  async signInFromAccount() {
    const end = await getMako().githubSignInAccount()
    if (end.signedIn) await github.reloadStatus()
    return end
  },
  openPage: (url: string) => getMako().openUrl(url),

  /** Reads who `gh` is signed in as again, past what was read before: after a sign-in here. */
  async reloadStatus() {
    const { statusRoot } = githubStore.get()
    githubStore.set({ status: undefined })
    statusLoad = null
    await github.ensureStatus(statusRoot)
  },

  /** Best effort and quiet: no avatar means a monogram, never a toast. */
  async ensureUserAvatar() {
    if (!hasBridge()) return
    const { status, userAvatar } = githubStore.get()
    if (userAvatar || !status?.authenticated || status.limited) return
    const avatar = await getMako().userAvatar().catch(() => undefined)
    if (avatar) githubStore.set({ userAvatar: avatar })
  },

  refresh(root: string, branch?: string): Promise<void> {
    const key = JSON.stringify([root, branch ?? null])
    const running = refreshing.get(key)
    if (running) return running
    const next = readPull(root, branch).finally(() => refreshing.delete(key))
    refreshing.set(key, next)
    return next
  },

  listBranches(): Promise<string[]> {
    return getMako().pullBranches()
  },

  async create(options: { title: string; body: string; base?: string; draft?: boolean; as?: "app" }) {
    const root = githubStore.get().root
    const pull = await getMako().createPull(options)
    if (githubStore.get().root === root) githubStore.set({ pull })
    return pull
  },

  async merge(strategy: MergeMethod, as?: "app") {
    const root = githubStore.get().root
    const pull = await getMako().mergePull(strategy, as)
    if (githubStore.get().root === root) githubStore.set({ pull })
    return pull
  },

  /** Re-run the failed GitHub Actions runs on the pushed commit, and say what happened. */
  async rerun() {
    const { root, branch } = githubStore.get()
    if (!root) return
    try {
      const runs = await getMako().rerunChecks()
      if (runs) toast.success(runs === 1 ? "Re-running the failed run" : `Re-running ${runs} failed runs`)
      else toast.info("No GitHub Actions run failed on the pushed commit", { description: "A check from another service re-runs from its own page; Open on GitHub has its link." })
    } catch (error) {
      toast.error("Checks were not re-run", { duration: ACTION_TOAST_MS, description: error instanceof Error ? error.message : String(error) })
    }
    await github.refresh(root, branch)
  },
}

export interface BranchPull {
  status: GitHubStatus
  pull: PullRequest | null
  loading: boolean
  branch: string | undefined
  root: string
}

/** GitHub's word on the checked-out branch, read when the branch or repository changes; null until it's for them. */
export function useBranchPull(): BranchPull | null {
  const state = useGitHub((current) => current)
  const branch = useSession((current) => current.git?.branch)
  const root = useSession((current) => current.git?.root)
  const { status, pull, loading, branch: cached, root: cachedRoot, statusRoot } = state
  useEffect(() => {
    if (!root) return
    if (cachedRoot !== root || statusRoot !== root || cached !== branch) void github.refresh(root, branch)
  }, [branch, cached, cachedRoot, root, statusRoot])
  if (!root || cachedRoot !== root || statusRoot !== root || cached !== branch || !status) return null
  return { status, pull: pull ?? null, loading, branch, root }
}

/** The checked-out branch's pull request as a composer attachment; null when it has none or GitHub hasn't said. */
export function pullRequestAttachment(): AttachmentInput | null {
  const { pull, root, branch } = githubStore.get()
  const git = sessionStore.get().git
  if (!pull || !root || root !== git?.root || branch !== git.branch) return null
  const context = pullRequestContext(root, pull)
  return { file: new File([context.text], context.name, { type: "text/markdown" }), contextLabel: context.label, origin: "pull-request" }
}

const composerStore = createStore<{ root: string | null }>({ root: null })
const useComposerStore = createHook(composerStore)

/** The pull request form, opened by the Git control or by Commit and open pull request, for one repository at a time. */
export const pullComposer = {
  open(root: string) {
    composerStore.set({ root })
  },
  close() {
    composerStore.set({ root: null })
  },
}

export function usePullComposer(root: string | undefined): boolean {
  return useComposerStore((state) => Boolean(root) && state.root === root)
}
