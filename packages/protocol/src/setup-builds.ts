import { z } from "zod"

/**
 * A project's cloud snapshot setup, as a device of its account reads it: each build of the project's snapshot (its
 * base), which recipe it ran and where that came from, how each setup step ended, and the end of the output; and the
 * test builds the person asks for from a branch or a commit, which are built and checked the same way and then
 * thrown away, never started from. Nothing here is a value: the builder that runs a setup holds no secret.
 */

/** The most of one build's output kept: its end, where a failure says why. */
export const SETUP_BUILD_LOG_MAX = 32 * 1024
/** How many builds a project's history keeps, newest first. */
export const SETUP_BUILDS_KEPT = 10

/** A GitHub repository as a project's snapshot is made from, and the branch, when it isn't the default. */
export const SetupRepositorySchema = z.lazy(() => z.object({
  url: z.string().regex(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "https://github.com/<owner>/<repository>"),
  branch: z.string().min(1).max(255).optional(),
}).strict())
export type SetupRepository = z.infer<typeof SetupRepositorySchema>

/** A branch or a commit to test the setup at: a branch's name, or 7 to 40 hex of a commit. */
export const SetupRefSchema = z.string().trim().min(1).max(255).regex(/^(?![-/.])(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9_./-]+(?<![./])$/, "a branch's name, or a commit")
export const COMMIT_REF = /^[0-9a-f]{7,40}$/

/** Where the setup a build ran came from: the account's published version, the recipe committed at the commit, or none. */
export const SetupSourceSchema = z.enum(["account", "committed", "none"])
export type SetupSource = z.infer<typeof SetupSourceSchema>

export const SetupBuildStepSchema = z.lazy(() => z.object({
  name: z.string().max(100),
  ok: z.boolean(),
  code: z.number().int().nullable(),
  ms: z.number().nonnegative(),
  timedOut: z.literal(true).optional(),
}).strict())
export type SetupBuildStep = z.infer<typeof SetupBuildStepSchema>

export const SetupBuildSchema = z.lazy(() => z.object({
  id: z.string().min(1).max(64),
  /** `base`, the project's snapshot Threads start from; `test`, built from a ref to see that the setup passes, then dropped. */
  kind: z.enum(["base", "test"]),
  /** The branch or commit a test was asked at; a base's branch, when it isn't the default. */
  ref: z.string().max(255).optional(),
  /** The commit it was built at, once its clone was made. */
  commit: z.string().max(64).optional(),
  startedAt: z.number(),
  finishedAt: z.number(),
  ms: z.number().nonnegative(),
  /** Its setup passed and, for a base, its snapshot was taken. */
  ok: z.boolean(),
  /** The setup it ran; absent from a build that never got as far as its setup. */
  setup: z.object({ source: SetupSourceSchema, version: z.number().int().positive().optional(), ok: z.boolean(), ms: z.number().nonnegative() }).strict().optional(),
  steps: z.array(SetupBuildStepSchema).max(20),
  /** Why the build itself stopped before or after its setup (the clone, the snapshot), in a line. */
  failed: z.string().max(500).optional(),
}).strict())
export type SetupBuild = z.infer<typeof SetupBuildSchema>

/** How a project's snapshot stands, and its builds, newest first. */
export const SetupStatusSchema = z.lazy(() => z.object({
  /**
   * `ready`: a snapshot Threads start from; `building`: one is being made (`building` says which); `waiting`: for room,
   * or its next try; `none`: no snapshot yet, or this cloud makes none.
   */
  state: z.enum(["ready", "building", "waiting", "none"]),
  /** The snapshot Threads start from now: when it was made, at which commit, with which setup. */
  current: z.object({
    madeAt: z.number(),
    commit: z.string().max(64).optional(),
    setup: z.object({ source: SetupSourceSchema, version: z.number().int().positive().optional(), ok: z.boolean() }).strict().optional(),
  }).strict().optional(),
  building: z.object({ kind: z.enum(["base", "test"]), ref: z.string().max(255).optional(), since: z.number() }).strict().optional(),
  builds: z.array(SetupBuildSchema).max(SETUP_BUILDS_KEPT),
}).strict())
export type SetupStatus = z.infer<typeof SetupStatusSchema>

export const SetupStatusAskSchema = z.lazy(() => z.object({ repository: SetupRepositorySchema }).strict())
export const SetupLogAskSchema = z.lazy(() => z.object({ repository: SetupRepositorySchema, build: z.string().min(1).max(64) }).strict())
export const SetupLogSchema = z.lazy(() => z.object({ log: z.string().max(SETUP_BUILD_LOG_MAX + 1024) }).strict())
export const SetupTestAskSchema = z.lazy(() => z.object({ repository: SetupRepositorySchema, ref: SetupRefSchema }).strict())

/**
 * A device's routes, each a POST naming the project's repository: `status` reads how the snapshot stands; `log` one
 * build's output; `rebuild` makes the snapshot again with the setup published now (after a rollback, say); `test`
 * builds from a branch or commit and keeps the result. A cloud that keeps no setup builds answers 404.
 */
export const SETUP_BUILD_PATHS = {
  status: "/v1/bases/setup",
  log: "/v1/bases/setup/log",
  rebuild: "/v1/bases/setup/rebuild",
  test: "/v1/bases/setup/test",
} as const
