import { z } from "zod"
import type { ThreadId } from "./thread-identity.js"

/**
 * Whose running app a set of values belongs to: one per folder, since two
 * apps on the same files would fight over their build output and data. A
 * Worktree Thread's app is keyed by the Thread's ID, and Threads sharing
 * any other folder share `folder-<digest of its path>`.
 */
export const AppKeySchema = z.string()
  .regex(/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|folder-[0-9a-f]{16})$/, "not an app key")
  .brand<"AppKey">()
export type AppKey = z.infer<typeof AppKeySchema>

/** What a device holds for one app: its hostname and the first of its ports. */
export interface ThreadEnvironmentValues {
  app: AppKey
  /** A `.localhost` name: every such name reaches this machine, and each keeps its own cookies. */
  host: string
  port: number
  usedAt: number
}

/** A Thread's values as its agents receive them: its folder's app's. */
export interface ThreadEnvironment extends Omit<ThreadEnvironmentValues, "usedAt"> {
  /** The agent's own Thread. App ports/state may be shared; artifacts follow this ID. Absent for a desk-run app. */
  thread?: ThreadId
  /** The conversation's Session, which an agent CLI its shell runs is found by (`AgentRuns`). */
  session?: string
  /** That Session's proof (`SessionProofs`), which a command its shell runs sends to be taken for it. Never shown. */
  sessionProof?: string
  /** `THREAD_PORT_COUNT` ports from `port`. */
  ports: number
  /** App state, shared by Threads using the same checkout. Recipe {data} always resolves here. */
  dataDir: string
  /** Agent artifacts owned by this Thread; absent on app processes and legacy launch bindings. */
  threadDataDir?: string
  /** Disposable, separately owned per Thread; never the shared app data folder. */
  scratchDir?: string
  /**
   * Build caches every Thread and worktree of this checkout's project share on this device (`MAKO_BUILD_CACHE_DIR`),
   * so each builds incrementally from the others' output instead of from nothing. Absent without a checkout.
   */
  buildCacheDir?: string
  /** The project recipe's names for these values, such as `PORT`, resolved for this Thread. */
  values?: Record<string, string>
  /**
   * The person's environment variables for this Thread (`@mako/protocol/variables`), on a Mac its project is turned on
   * for: set on every process the host starts for it, and never shown, logged, answered or sent anywhere.
   */
  variables?: Record<string, string>
  recipe?: ThreadRecipeSummary
  /** Mako's Git hooks, which credit Mako and no harness on each commit (`commit-attribution.ts`). */
  commits?: { hooks: string }
  /** In a Thread's worktree: what the main checkout has, Git ignores, and this checkout lacks. */
  missing?: { main: string; credentials: string[]; dependencies: string[] }
}

export interface ThreadRecipeProcess {
  name: string
  port?: number
}

type ThreadRecipeSummary =
  /** `unapproved`: the project commits a recipe the person hasn't approved as it's written, so none of it runs. */
  | { kind: "none"; unapproved?: true }
  | {
      kind: "ready"
      processes: ThreadRecipeProcess[]
      checks: string[]
      /** Install outputs here whose entries link to the main checkout's. */
      linked?: string[]
      /** Carried files and folders here linked to the main checkout's. */
      shared?: string[]
    }
  | { kind: "invalid"; message: string }

/**
 * What starts a setup Session, in the person's words. The agent finds the
 * guide through its note and `recipe_save`'s guide description, so the request
 * names no tool.
 */
export const ENVIRONMENT_SETUP_PROMPT = `Set this project up so every Thread can run and check its own copy of the app at the same time as the others.`

/** What starts a repair Session for a recipe Mako can't use. */
export function environmentRepairPrompt(problem: string): string {
  return `Mako can't run this project's app because its recipe is broken: ${problem}\n\nFix the recipe so every Thread can run and check its own copy again.`
}

export const THREAD_PORT_COUNT = 10
/** Below both macOS's (49152) and Linux's (32768) ephemeral ranges, so the system never hands these out. */
export const THREAD_PORT_FIRST = 20_000
export const THREAD_PORT_LAST = 32_759
export const THREAD_HOST_SUFFIX = ".thread.localhost"
