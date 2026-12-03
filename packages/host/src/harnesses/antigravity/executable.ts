import { resolveExecutable } from "../../base/executable.js"
import { pinnedExecutable } from "../pinned-builds.js"

/**
 * The `agy` Mako runs: in a host, Mako's own copy and only it (`docs/pinned-harness-builds.md`), which Google's
 * archive names `antigravity`; elsewhere (a script, a test) the first `agy` on `PATH`.
 */
export function agyExecutable(env: NodeJS.ProcessEnv = process.env): string | null {
  const pinned = pinnedExecutable("antigravity", env)
  return pinned !== undefined ? pinned : resolveExecutable("agy", env)
}
