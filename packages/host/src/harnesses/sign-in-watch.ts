import { stat } from "node:fs/promises"
import { hostLog } from "../base/host-log.js"
import type { ProviderProfileLoader } from "./profile-loader.js"

/**
 * How often the stores a harness keeps its sign-in in are looked at while a window is open: a stat or a Keychain
 * item's attributes each, so a login made in a terminal shows in the picker within this and one discovery.
 */
export const SIGN_IN_CHECK_MS = 20_000
/**
 * How often a harness whose held answer says it isn't signed in is asked again while a window is open. Its answer was
 * held for hours before (`DISPLAY_TTL_MS`), so `codex login` in a terminal left "Set up" showing until the picker was
 * opened. A store `SignInWatch` sees move asks at once; this is for a sign-in in a store it can't see.
 */
export const SIGNED_OUT_RECHECK_MS = 60_000

/**
 * Each file's size and last write, or that it's missing: what `SignInStores.stamp` compares. Never its contents. A
 * read that fails otherwise than for a missing file throws, so a store that can't be told isn't taken as changed.
 */
export async function fileStamps(paths: readonly string[]): Promise<string> {
  return JSON.stringify(await Promise.all(paths.map(async (path) => {
    try {
      const info = await stat(path)
      return [path, info.size, info.mtimeMs]
    } catch (error) {
      if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return [path, null]
      throw error
    }
  })))
}

/** What `SignInWatch` asks of the host's profiles. */
interface WatchedProfiles {
  /** A sign-in store of `harness` moved: its models are read again, and a failure is no longer answered by the old list. */
  signInChanged(harness: string): Promise<void>
  /** Reads `harness` again when its held answer says it isn't signed in and is older than `everyMs`, less often the longer it stays so. */
  recheck(harness: string, everyMs: number): Promise<void>
}

interface SignInWatchDeps {
  loaders(): readonly ProviderProfileLoader[]
  /** The environment the harness's selected account runs in. */
  env(harness: string): Promise<NodeJS.ProcessEnv>
  /**
   * The harnesses that can run here: one that can't has no sign-in to look for. Asked once a check, since each answer
   * looks for every harness's program on PATH.
   */
  installed(): ReadonlySet<string>
  profiles: WatchedProfiles
}

/**
 * Notices sign-ins and sign-outs made outside Mako. Each harness declares where it keeps a sign-in (`signIn` on its
 * profile loader); each check compares those stores' stamps with the last ones for the same account, and a harness
 * whose stamp moved is read again. A harness whose answer says it isn't signed in is asked again each
 * `SIGNED_OUT_RECHECK_MS` too, for a sign-in in a store it can't watch. The first stamp of an account is only kept:
 * an account switched to in Mako is read by the switch itself.
 */
export class SignInWatch {
  private readonly stamps = new Map<string, string>()
  private readonly deps: SignInWatchDeps

  constructor(deps: SignInWatchDeps) {
    this.deps = deps
  }

  async check(): Promise<void> {
    const installed = this.deps.installed()
    await Promise.all(this.deps.loaders().map(async (loader) => {
      const harness = loader.provider
      if (!installed.has(harness)) return
      const env = await this.deps.env(harness)
      if (loader.signIn) {
        const id = `${harness}\0${loader.cacheKey(env)}`
        const stamp = await loader.signIn.stamp(env).catch(() => undefined)
        const before = this.stamps.get(id)
        if (stamp !== undefined) this.stamps.set(id, stamp)
        if (stamp !== undefined && before !== undefined && stamp !== before) {
          hostLog("discovery", "a sign-in changed outside Mako", { harness })
          await this.deps.profiles.signInChanged(harness)
          return
        }
      }
      await this.deps.profiles.recheck(harness, SIGNED_OUT_RECHECK_MS)
    }))
  }
}
