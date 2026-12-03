import { resolveExecutable } from "../../base/executable.js"
import { pinnedExecutable } from "../pinned-builds.js"

/**
 * The `grok` Mako runs: in a host, Mako's own copy and only it (`docs/pinned-harness-builds.md`); elsewhere (a script,
 * a test) the first on `PATH`. A launch's environment also puts Mako's copy first on its `PATH`, so a command named
 * `grok` runs it too.
 */
export function grokExecutable(env: NodeJS.ProcessEnv = process.env): string | null {
  const pinned = pinnedExecutable("grok", env)
  return pinned !== undefined ? pinned : resolveExecutable("grok", env)
}
