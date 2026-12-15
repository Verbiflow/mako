import type { DomainSecrets } from "../base/host-secrets.js"
import type { HostEnvironment } from "../base/host-environment.js"
import { COMMIT_STYLE, type Git } from "@mako/git"
import { forgetGitHubReads } from "./github.js"
import { hostClient } from "../base/host-client.js"
import { GitDrafting, type DraftingElsewhere } from "./drafting.js"
import type { RecordHelperRun } from "./helper-tally.js"
import { UtilityModelStore, utilityLegacyFiles } from "./utility-model-store.js"
import type { UtilityWork } from "./utility-work.js"
import { HARNESS_ORDER_LIMIT, THREAD_TITLES, UTILITY_TASKS } from "../contracts/utility-work.js"
import { PROMPT_SUGGESTIONS } from "../contracts/prompt-suggestions.js"
import {
  legacyUtilityModelDirectory,
  migrateUtilityModels,
  utilityModelDirectory,
} from "./utility-model-location.js"
import { savedModelNamer, UtilityModelCatalog } from "./utility-model-catalog.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { z } from "zod"
import type { CommitDraftKept, CommitEvidenceRequest, CommitGenerationInput, UtilityCatalogInput, UtilityConnectionInput, UtilityProvider } from "../contracts/utility-models.js"
import type { GitCommitEntry, GitCommitFile, GitDiff, GitFile, GitPushInput, GitRemoteInput, GitRemoteResult, GitStatus } from "../contracts/git-workspace-search.js"
import type { MethodTable } from "../base/methods.js"

/**
 * The repository of a client's tab in front, as Workspaces holds it: each
 * change to it also tells that client's window what Changes now shows.
 */
export interface GitTab {
  /** Its folder on another computer (a cloud Thread's machine), read and changed there; none for this one's. */
  readonly elsewhere?: DraftingElsewhere
  /** The folder Git commands run in: the selected repository, else the workspace. */
  readonly gitWorkspace: string
  selectGitRepository(cwd: string, root: string): Promise<GitStatus>
  gitStatus(): Promise<GitStatus>
  gitDiff(path: string): Promise<GitDiff>
  gitDiffAll(): Promise<{ diffs: GitDiff[]; truncated: number }>
  gitCommitFiles(hash: string): Promise<GitCommitFile[]>
  gitCommitDiffAll(hash: string): Promise<{ diffs: GitDiff[]; truncated: number }>
  gitCommitFileDiff(hash: string, path: string): Promise<GitDiff>
  gitStage(paths: string[]): Promise<void>
  gitUnstage(paths: string[]): Promise<void>
  gitDiscard(paths: string[]): Promise<{ stash: string }>
  gitRestoreDiscarded(stash: string): Promise<void>
  gitChangedSince(ref: string): Promise<{ base: string; files: GitFile[] } | null>
  gitDefaultBranch(): Promise<string | null>
  gitSinceDiff(base: string, path: string): Promise<GitDiff>
  gitStageAll(): Promise<void>
  gitUnstageAll(): Promise<void>
  gitInit(): Promise<void>
  gitCommit(message: string, options?: { amend?: boolean }): Promise<void>
  gitRemote(input: GitRemoteInput): Promise<GitRemoteResult>
  gitPush(expectedBranch?: string): Promise<void>
  gitLog(limit?: number): Promise<GitCommitEntry[]>
  /** Tells the window what Changes shows now. */
  pushGit(): Promise<void>
}

export interface GitIpcContext {
  withHost<TResult>(
    operation: (host: GitTab) => TResult | Promise<TResult>
  ): Promise<TResult>
  git: Git
  models: UtilityModelStore
  work: UtilityWork
  /** Where each commit draft goes as a helper run. */
  record?: RecordHelperRun
  /** The harness order as it follows the person's account; without it, the choices file alone keeps it. */
  harnessOrder?: HarnessOrderPreference
}

/** The person's harness order as their account keeps it (`harnessOrder` in `contracts/preferences.ts`). */
export interface HarnessOrderPreference {
  /** The order in effect, or undefined for Mako's; `has` says whether there's an edit at all, a cleared one included. */
  read(): readonly string[] | undefined
  has(): boolean
  /** The person's edit here (null: back to Mako's order). */
  save(order: readonly string[] | null): Promise<void>
  /** Another program's edit, made at `at`: kept if it's later than the one in effect. Whether it was. */
  edit(order: readonly string[] | null, at: number): boolean
  /** What this Mac kept before the account kept it, edited at `at`: offered once. */
  offer(order: readonly string[] | undefined, at: number): void
  /** Called whenever the order in effect may have changed. */
  onChange(listener: () => void): void
}

const UtilityChoiceSchema = z.lazy(() => z.tuple([z.enum(UTILITY_TASKS), z.string().min(1).max(400)]))
const ThreadTitlesChoiceSchema = z.enum(["on", "off"])
const HarnessOrderSchema = z.lazy(() => z.array(z.string().min(1).max(40)).max(HARNESS_ORDER_LIMIT))

export function installGitIpc(methods: MethodTable, context: GitIpcContext): void {
  const { withHost, git, models, work } = context
  methods.handle("mako:git-select-repository", (cwd: string, root: string) => withHost((host) => host.selectGitRepository(cwd, root)))
  methods.handle("mako:git-status", () => withHost((host) => host.gitStatus()))
  methods.handle("mako:git-diff", (path: string) =>
    withHost((host) => host.gitDiff(path))
  )
  methods.handle("mako:git-diff-all", () => withHost((host) => host.gitDiffAll()))
  methods.handle("mako:git-stage", (paths: string[]) =>
    withHost((host) => host.gitStage(paths))
  )
  methods.handle("mako:git-unstage", (paths: string[]) =>
    withHost((host) => host.gitUnstage(paths))
  )
  methods.handle("mako:git-discard", (paths: string[]) =>
    withHost((host) => host.gitDiscard(paths))
  )
  methods.handle("mako:git-restore-discarded", (stash: string) =>
    withHost((host) => host.gitRestoreDiscarded(stash))
  )
  methods.handle("mako:git-changed-since", (ref: string) =>
    withHost((host) => host.gitChangedSince(ref))
  )
  methods.handle("mako:git-default-branch", () =>
    withHost((host) => host.gitDefaultBranch())
  )
  methods.handle("mako:git-since-diff", (base: string, path: string) =>
    withHost((host) => host.gitSinceDiff(base, path))
  )
  methods.handle("mako:git-stage-all", () =>
    withHost((host) => host.gitStageAll())
  )
  methods.handle("mako:git-unstage-all", () =>
    withHost((host) => host.gitUnstageAll())
  )
  methods.handle("mako:git-init", () =>
    withHost((host) => host.gitInit())
  )
  methods.handle(
    "mako:git-commit",
    (message: string, options?: { amend?: boolean }) =>
      withHost(async (host) => {
        if (options?.amend) await host.gitCommit(message, options)
        else {
          await drafting.commit(hostClient(), host.gitWorkspace, message)
          await host.pushGit()
        }
      })
  )
  methods.handle("mako:git-push", (input: GitPushInput) => withHost((host) => {
    if (host.gitWorkspace !== input.cwd) throw new Error("The project changed before pushing. Select the intended project and try again.")
    return host.gitPush(input.branch).finally(() => forgetGitHubReads(input.cwd))
  }))
  methods.handle("mako:git-remote", (input: GitRemoteInput) => withHost(async (host) => {
    if (host.gitWorkspace !== input.cwd) throw new Error("Select this repository before continuing.")
    return host.gitRemote(input)
  }))
  methods.handle("mako:git-log", (limit?: number) =>
    withHost((host) => host.gitLog(limit))
  )
  methods.handle("mako:git-commit-files", (hash: string) =>
    withHost((host) => host.gitCommitFiles(hash))
  )
  methods.handle(
    "mako:git-commit-file-diff",
    (hash: string, path: string) =>
      withHost((host) => host.gitCommitFileDiff(hash, path))
  )
  methods.handle("mako:git-commit-diff-all", (hash: string) =>
    withHost((host) => host.gitCommitDiffAll(hash))
  )
  // `npm run git:doctor`: what this host holds for a repository against a fresh read.
  methods.handle("mako:git-doctor", async (path: string) => {
    const held = git.knownRepository(path) !== undefined
    const repository = await git.openRepository(path)
    if (!repository) throw new Error(`${path} isn't inside a Git repository.`)
    return { held, diagnosis: await repository.diagnose(), activity: git.activity(), open: git.repositories().open }
  })
  const drafting = new GitDrafting(git, work, context.record)
  const catalog = new UtilityModelCatalog(models)
  const nameSavedModels = savedModelNamer(catalog, models)
  methods.handle("mako:utility-model-settings", async () => {
    let [settings, tasks] = await Promise.all([models.settings(), work.settings()])
    if (await nameSavedModels(settings.connections))
      [settings, tasks] = await Promise.all([models.settings(), work.settings()])
    return { ...settings, work: tasks }
  })
  methods.handle("mako:utility-choice", async (task: string, choice: string) => {
    if (task === THREAD_TITLES) return models.nameThreads(ThreadTitlesChoiceSchema.parse(choice) === "on")
    if (task === PROMPT_SUGGESTIONS) return models.suggestPrompts(ThreadTitlesChoiceSchema.parse(choice) === "on")
    const [parsedTask, parsedChoice] = UtilityChoiceSchema.parse([task, choice])
    await work.choose(parsedTask, parsedChoice)
  })
  const order = context.harnessOrder
  methods.handle("mako:harness-order-saved", async () => (order?.has() ? [...(order.read() ?? [])] : models.harnessOrder()))
  methods.handle("mako:harness-order", async (next: string[]) => {
    const parsed = HarnessOrderSchema.parse(next)
    if (order) await order.save(parsed.length ? parsed : null)
    else await models.saveHarnessOrder(parsed)
  })
  if (order) mirrorHarnessOrder(models, order)
  methods.handle(
    "mako:utility-model-catalog",
    (input: UtilityCatalogInput) => catalog.list(input)
  )
  methods.handle(
    "mako:utility-model-connect",
    (input: UtilityConnectionInput) => models.connect(input)
  )
  methods.handle(
    "mako:utility-model-disconnect",
    (provider: UtilityProvider) => models.disconnect(provider)
  )
  methods.handle("mako:git-cancel-generation", (requestId: string) =>
    drafting.cancel(hostClient(), requestId)
  )
  methods.handle(
    "mako:git-generate-message",
    (input: CommitGenerationInput) =>
      withHost((host) => {
        if (host.gitWorkspace !== input.cwd)
          throw new Error(
            "The workspace changed. Refresh Changes before drafting a message."
          )
        // A cloud folder's draft is written by this Mac's model from what its machine reads of the changes.
        return host.elsewhere ? drafting.commitMessageFrom(hostClient(), input, host.elsewhere) : drafting.commitMessage(hostClient(), input)
      })
  )
  /** On a cloud machine: a window's changes read for a draft its Mac's model writes, and that draft kept. */
  methods.handle("mako:git-draft-evidence", (request: CommitEvidenceRequest) =>
    withHost((host) => {
      if (host.gitWorkspace !== request.cwd) throw new Error("The workspace changed. Refresh Changes before drafting a message.")
      return drafting.evidence(hostClient(), request)
    })
  )
  methods.handle("mako:git-draft-keep", (kept: CommitDraftKept) => drafting.keep(hostClient(), kept))
  methods.handle("mako:default-commit-prompt", () => COMMIT_STYLE)
}

/** This user's model connections, after moving a profile's older copies into them. */
export function openUtilityModels({ dataRoot, appData }: Pick<HostEnvironment, "dataRoot" | "appData">, secrets: DomainSecrets, record?: RecordHelperRun): UtilityModelStore {
  const directory = utilityModelDirectory({ dataRoot, appData })
  const migration = migrateUtilityModels(
    legacyUtilityModelDirectory(dataRoot),
    directory
  ).then(
    (moved) => {
      if (moved.moved.length || moved.replaced.length || moved.dropped.length)
        hostLog("utility-models", "moved profile connections to the user store", {
          to: directory,
          moved: moved.moved.join(","),
          replaced: moved.replaced.join(","),
          dropped: moved.dropped.join(","),
        })
    },
    // A copy that would not move stays where it was, in host.log, and out of
    // the way: the user can still connect here, and nothing was deleted.
    (error: NodeJS.ErrnoException) => {
      hostWarn("utility-models", "profile connections were not moved", {
        from: legacyUtilityModelDirectory(dataRoot),
        to: directory,
        error: error.message,
      })
    }
  )
  secrets.adoptLegacy(utilityLegacyFiles(directory))
  return new UtilityModelStore(directory, secrets.secrets, { ready: migration, record })
}

/**
 * The harness order follows the account (`HarnessOrderPreference`); the choices file mirrors it for an older Mako that
 * reads it there, marked as the mirror's (`orderMirror`). What the file kept before is offered once, at 0: when it was
 * chosen isn't known, so it only fills an account that holds none. An order that differs from what the last mirror
 * wrote, by any host of this user, was changed by another program (an older Mako, which keeps the mark as it found it):
 * that's its edit, made when the file changed, and it goes to the account.
 */
function mirrorHarnessOrder(models: UtilityModelStore, order: HarnessOrderPreference): void {
  let mirroring = Promise.resolve()
  const mirror = async () => {
    const { order: kept, mirrored } = await models.harnessOrderMirror()
    const said = JSON.stringify(kept)
    if (mirrored !== undefined && said !== mirrored && order.edit(kept.length ? kept : null, (await models.choicesEdited()) ?? Date.now())) return
    if (!order.has()) return
    const want = JSON.stringify([...(order.read() ?? [])])
    if (want !== said || want !== mirrored) await models.mirrorHarnessOrder(order.read() ?? [])
  }
  const again = () => {
    mirroring = mirroring.then(mirror).catch((error: Error) => hostWarn("utility-models", "the harness order wasn't mirrored into its file", { error: error.message }))
  }
  void models.harnessOrder().then(
    (kept) => {
      order.offer(kept.length ? kept : undefined, 0)
      order.onChange(again)
      again()
    },
    (error: Error) => hostWarn("utility-models", "the harness order kept here wasn't offered to the account", { error: error.message })
  )
}
