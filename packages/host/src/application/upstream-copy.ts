import { lstat } from "node:fs/promises"
import { join } from "node:path"
import { cloneFolder } from "@mako/lazy/clone-file"
import { GitError, type Git } from "@mako/git"
import { onMac } from "../base/platform.js"
import { diskFiles } from "../base/physical-files.js"

/**
 * The upstream's commit, checked out clean in Mako's own clone of the source
 * checkout, where an update that builds the upstream builds it.
 *
 * The person's checkout is only read: the clone borrows its objects
 * (`--shared`), so it costs no copy of the history, and the commit the
 * reading fetched is already there. Each build checks out its commit with
 * `--force` and removes untracked files, so nothing another session left
 * lying around goes in; what Git ignores stays, so `node_modules` and the
 * compile output carry from one build to the next and only what changed is
 * rebuilt. No hook runs: the person's templates aren't the build's.
 */
export const UPSTREAM_COPY = "upstream.noindex"

const NO_HOOKS = ["-c", "core.hooksPath=/dev/null", "-c", "advice.detachedHead=false"]

/** Check `commit` out clean in the clone under `root`, making it first, and answer its folder. */
export async function checkoutUpstream(git: Git, source: string, root: string, commit: string, signal?: AbortSignal): Promise<string> {
  const copy = join(root, UPSTREAM_COPY)
  const files = diskFiles
  const place = async () => {
    await git.run({ cwd: copy, args: [...NO_HOOKS, "checkout", "--quiet", "--force", "--detach", commit], timeoutMs: 5 * 60_000, signal })
    await git.run({ cwd: copy, args: [...NO_HOOKS, "clean", "-ffdq"], timeoutMs: 2 * 60_000, signal })
  }
  const cloned = await lstat(join(copy, ".git")).then(() => true, () => false)
  if (cloned) {
    try {
      await place()
    } catch (error) {
      signal?.throwIfAborted()
      // Out of time (a Mac that slept through the checkout) says nothing of the clone: removed, its node_modules and
      // compile output went with it, and the next build started from nothing.
      if (error instanceof GitError && error.kind === "timeout") throw error
      // A clone whose borrowed objects the source has since pruned: start it again.
      await files.rm(copy, { recursive: true, force: true })
      return checkoutUpstream(git, source, root, commit, signal)
    }
  } else {
    await files.rm(copy, { recursive: true, force: true })
    await git.run({ cwd: root, args: [...NO_HOOKS, "clone", "--quiet", "--shared", "--no-checkout", "--", source, copy], timeoutMs: 5 * 60_000, signal })
    await place()
  }
  return copy
}

/**
 * Give the copy a `node_modules` to start from: the source checkout's,
 * cloned, when the copy has none. The build then installs whatever the
 * commit's package-lock.json lists beyond it, in the copy.
 */
export async function seedDependencies(source: string, copy: string): Promise<boolean> {
  // Direct builds outside the Mac updater start with an empty copy.
  // uninstalledPackages then reports every required dependency.
  if (!onMac()) return false
  const files = diskFiles
  if (await lstat(join(copy, "node_modules")).catch(() => null)) return false
  if (!(await lstat(join(source, "node_modules")).catch(() => null))?.isDirectory()) return false
  await cloneFolder(join(source, "node_modules"), join(copy, "node_modules"), files)
  return true
}
