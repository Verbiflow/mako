import { z } from "zod"
import type { AutoUpdateState } from "./auto-update.js"

/** How many uncommitted files a reading or a build names; the rest are counted. */
export const UNCOMMITTED_LISTED = 200

/** A file with changes Git hasn't committed, as `git status` sees it. */
export const UncommittedFileSchema = z.lazy(() => z.object({
  path: z.string(),
  change: z.enum(["edited", "added", "deleted", "renamed", "untracked", "conflicted"]),
  /** A renamed file's earlier path. */
  from: z.string().optional(),
  /**
   * Who changed it, as Mako's change journal knows: each Thread by its title,
   * "you" for the person. Absent when the journal names nobody.
   */
  by: z.array(z.string()).optional(),
}))
export type UncommittedFile = z.infer<typeof UncommittedFileSchema>

/**
 * A checkout's uncommitted work, tracked changes and untracked files alike:
 * how many files, and the first `UNCOMMITTED_LISTED` of them by name. A
 * local build takes the checkout as it is, so this is what it carries beyond
 * its revision.
 */
export const UncommittedChangesSchema = z.lazy(() => z.object({
  count: z.number().int().nonnegative(),
  files: z.array(UncommittedFileSchema),
}))
export type UncommittedChanges = z.infer<typeof UncommittedChangesSchema>

export const BuildIdentitySchema = z.lazy(() => z.object({
  id: z.string().regex(/^[a-f0-9]{12,64}$/),
  builtAt: z.iso.datetime(),
  revision: z
    .string()
    .regex(/^[a-f0-9]{7,40}$/)
    .nullable(),
  dirty: z.boolean(),
  /**
   * The uncommitted files the build took from its checkout, as the updater
   * read them before building. Absent from a clean build, and from one
   * packaged by an updater that didn't pass them (`dirty` says only that).
   */
  uncommitted: UncommittedChangesSchema.optional(),
  /** What the updater built it from; absent when packaged by hand. */
  from: z.enum(["upstream", "checkout"]).optional(),
  /** Mako built it by itself (`local-auto-updates.ts`). */
  automatic: z.boolean().optional(),
}))
export type BuildIdentity = z.infer<typeof BuildIdentitySchema>
export const LifecycleWorkSchema = z.lazy(() => z.object({
  id: z.string(),
  token: z.string(),
  title: z.string(),
  provider: z.string(),
  cwd: z.string(),
  status: z.enum(["running", "waiting", "queued", "finishing"]),
  stoppable: z.boolean(),
  /** A Fin's Apex: the conversation whose Fins the sheet lists as one row. A Fin's turn an exit cuts short continues on the next start. */
  lead: z.object({ id: z.string(), title: z.string() }).optional(),
}))
export type LifecycleWork = z.infer<typeof LifecycleWorkSchema>
/**
 * A conversation whose turn is over and whose harness still runs processes it started (`backgroundProcesses`): a dev
 * server, a watch build. It isn't work a restart waits to finish, since a server may never finish, but the restart
 * stops it, so the person says go ahead first. `processes` names each by what it runs; `unnamed` is what its harness
 * counts without a name.
 */
export const LifecycleBackgroundSchema = z.lazy(() => z.object({
  id: z.string(),
  title: z.string(),
  provider: z.string(),
  cwd: z.string(),
  processes: z.array(z.object({ id: z.string(), label: z.string() })),
  unnamed: z.number().int().nonnegative(),
}))
export type LifecycleBackground = z.infer<typeof LifecycleBackgroundSchema>
/** Each background process by a key that stays while it runs: what the person's go-ahead names (`LifecycleCommand`). */
export function backgroundKeys(background: readonly LifecycleBackground[]): string[] {
  return background.flatMap((item) => [
    ...item.processes.map((process) => `${item.id}\0${process.id}`),
    ...Array.from({ length: item.unnamed }, (_, index) => `${item.id}\0#${index}`),
  ])
}
export const LifecycleActionSchema = z.enum(["quit", "install", "restart"])
export type LifecycleAction = z.infer<typeof LifecycleActionSchema>
export const LifecycleStateSchema = z.lazy(() => z.object({
  work: z.array(LifecycleWorkSchema),
  /** Background processes the action would stop, apart from `work`. Absent from a host before 2026-12-18, which counted them as running turns. */
  background: z.array(LifecycleBackgroundSchema).optional(),
  revision: z.string(),
  operation: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("idle") }),
    /** `stops`: the background processes the person let it stop (`backgroundKeys`); it waits on any other. */
    z.object({ kind: z.literal("waiting"), action: LifecycleActionSchema, stops: z.array(z.string()).optional() }),
    z.object({ kind: z.literal("stopping"), action: LifecycleActionSchema }),
    z.object({ kind: z.literal("applying"), action: LifecycleActionSchema }),
    z.object({
      kind: z.literal("error"),
      action: LifecycleActionSchema,
      message: z.string(),
    }),
  ]),
}))
export type LifecycleState = z.infer<typeof LifecycleStateSchema>
export const LifecycleCommandSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("cancel") }),
  /**
   * `stops`: the background processes the person saw and let it stop (`backgroundKeys` of the state they read), so it
   * waits only on turns. Without it, as from a script's `mako:relaunch`, it waits on those processes too.
   */
  z.object({ kind: z.literal("wait"), action: LifecycleActionSchema, stops: z.array(z.string().max(2048)).max(1024).optional() }),
  z.object({
    kind: z.literal("stop"),
    action: LifecycleActionSchema,
    revision: z.string(),
  }),
]))
export type LifecycleCommand = z.infer<typeof LifecycleCommandSchema>
/**
 * The commits one revision has that another doesn't, along first parents: on
 * a branch that takes pull requests by merge or squash, one per pull request.
 */
export interface RevisionChanges {
  /** The revision counted from; null when it isn't in the checkout. */
  from: string | null
  count: number
  /** The newest commits' subjects, newest first, at most `CHANGE_TITLES`. */
  titles: string[]
}
/** How many commit subjects a `RevisionChanges` keeps. */
export const CHANGE_TITLES = 8

/**
 * Where a build comes from. `upstream` is the upstream's newest commit,
 * checked out in a clean copy of Mako's own: the person's checkout is read,
 * never moved, and none of its uncommitted files go in. `checkout` is the
 * checkout as it is, its HEAD with every uncommitted file.
 */
export const UpdateBuildFromSchema = z.enum(["upstream", "checkout"])
export type UpdateBuildFrom = z.infer<typeof UpdateBuildFromSchema>

/** How the checkout's HEAD stands against the upstream. */
export type CheckoutStanding =
  /** On the branch that tracks the upstream, at its commit. */
  | "level"
  /** On that branch with commits the upstream doesn't have, and none it has. */
  | "ahead"
  /** On that branch, behind it. */
  | "behind"
  /** Both have commits the other doesn't. */
  | "diverged"
  /** On a branch other than the one that tracks the upstream. */
  | "branch"
  /** HEAD isn't on a branch. */
  | "detached"
  /** No remote with a default branch to compare with. */
  | "no-upstream"

/**
 * What Build can make from the source checkout as it stands, and which of
 * the two it makes when the person doesn't choose (`recommended`). A
 * checkout behind the upstream, or with uncommitted files and no commits of
 * its own, builds the upstream; one with its own commits on top of the
 * upstream builds as it is. Nothing is recommended when the installed app
 * already carries the upstream and the checkout adds nothing but changes
 * the person didn't ask for.
 */
export interface UpdateSourcePlan {
  recommended: UpdateBuildFrom | null
  /** The upstream's newest commit in a clean copy; null without an upstream. `installed`: the app runs that commit already. */
  upstream: { installed: boolean } | null
  /** The checkout as it is. `installed`: the app runs its HEAD already, and it has no uncommitted files. */
  checkout: { standing: CheckoutStanding; installed: boolean }
}

/** The source checkout against the upstream updates come from, as Mako last read it. */
export type UpdateSource =
  | { kind: "unreadable"; reason: string }
  | {
      kind: "checkout"
      /** The commit checked out. */
      head: string
      /** Null when HEAD is detached. */
      branch: string | null
      /**
       * The remote's default branch (`origin/main`) and its commit as last
       * fetched, and the local branch that tracks it, if one does.
       */
      upstream: { name: string; commit: string; branch: string | null } | null
      /** Commits HEAD has that the upstream doesn't, and the other way round. */
      ahead: number
      behind: number
      /** Tracked files with uncommitted changes. */
      changed: number
      /** Files Git doesn't track or ignore; a build copies them too. */
      untracked: number
      /** Those files by name, from the same reading: what a build of the checkout as it is takes beyond `head`. */
      uncommitted: UncommittedChanges
      /** Whether this reading fetched the upstream first; a failure says why, and the reading uses what was fetched before. */
      fetch: { kind: "fetched" } | { kind: "skipped" } | { kind: "failed"; reason: string }
      plan: UpdateSourcePlan
      /** The revision the recommended build would build: the upstream's commit, or HEAD. */
      target: string
      /** What `target` has that the installed build doesn't; null without an installed revision. */
      changes: RevisionChanges | null
      readAt: string
    }

/** Packages the source checkout's package-lock.json lists that its node_modules doesn't hold: how many, and the first few by name. */
export interface MissingDependencies {
  count: number
  names: string[]
}

/**
 * A performance check that couldn't trust what it measured: the Mac was too
 * busy to tell the update's speed from its own noise. The update is built and
 * verified; Mako measures again once the Mac is quiet, and installing it
 * anyway is the person's to choose.
 */
export interface UnsurePerformance {
  /** Each row it couldn't settle, as `describeRow` says it. */
  rows: string[]
  /** The Mac while it measured, in words, and why that was too busy. */
  machine: string
  busy: string[]
  measuredAt: string
}

/** A build's steps, in order. */
export type BuildPhase = "copying" | "installing" | "compiling" | "checking" | "packaging" | "verifying"

/**
 * Why a build stopped, said for the person: which step, whether it reads as
 * the code's fault, the Mac's, or the checkout's, and what to do next.
 * `details` is the failing command's own last lines.
 */
export interface BuildFailure {
  step: BuildPhase
  blame: "code" | "machine" | "checkout"
  /** What failed, in a sentence. */
  what: string
  /** What to do next, in a sentence. */
  next: string
  details?: string
}

export type LocalBuildState =
  | { kind: "idle" }
  | {
      kind: "building"
      /** `installing` runs npm install in Mako's own copy, only when its node_modules is behind its package-lock.json. */
      phase: BuildPhase
      /** Where the build comes from. */
      from?: UpdateBuildFrom
      /** The commit being built, once the checkout has been read. */
      revision?: string
      /** When the build started, and when this step did. */
      startedAt?: string
      phaseAt?: string
      /** What the install brings, while `phase` is `installing`. */
      dependencies?: MissingDependencies
      /** Measuring a built update's performance again, after a Mac too busy to measure it; nothing is rebuilt. */
      remeasuring?: true
      /** Mako started it by itself. */
      automatic?: true
    }
  | {
      kind: "ready"
      build: BuildIdentity
      /** What the build has that the installed one doesn't. */
      changes: RevisionChanges | null
      /** Where it came from; absent from a build made before the choice. */
      from?: UpdateBuildFrom
      /** Set when the performance check couldn't settle; absent when it passed. */
      performance?: UnsurePerformance
      /** How long the build took, all told, and each step. */
      took?: { ms: number; steps: Partial<Record<BuildPhase, number>> }
      /** Mako built it by itself. */
      automatic?: true
    }
  | {
      kind: "error"
      message: string
      /** A command that fixes it, run by hand in a terminal: `cd '<checkout>' && npm install`. */
      command?: string
      /** The failure in parts, when the build knows them; `message` says it whole. */
      failure?: BuildFailure
    }
export type CheckoutUpdate =
  | { kind: "idle" }
  | { kind: "ready"; revision: string; edits: number; root: string }
  | { kind: "error"; message: string }

export interface UpdateInstallation {
  distribution: "development" | "local" | "signed" | "unsigned"
  build: BuildIdentity | null
  source: string | null
  /** Only a compiled checkout on the default data root can reopen without a profile-specific launcher. */
  defaultCheckout?: true
  local: LocalBuildState
  /** The source checkout against its upstream; null until read, and without a source. */
  checkout: UpdateSource | null
  /** A reading of the source, with a fetch, is under way. */
  reading: boolean
  /** What the running build brought over the one it replaced, when it was installed from Settings. */
  installed: RevisionChanges | null
  /** Building and installing by itself (`auto-update.ts`); null without a local install. */
  auto?: AutoUpdateState | null
}

