import { realpathSync } from "node:fs"
import { basename, dirname, join, sep } from "node:path"

/** Match local Session paths on component boundaries. Only the suffix used for
 * pattern matching uses slashes. The catalog keeps the exact native path. */
export function sessionPathBelow(root: string, path: string, separator = sep): string | undefined {
  if (!path.startsWith(root) || (path[root.length] !== separator && path[root.length] !== "/")) return
  const rest = path.slice(root.length + 1)
  const below = separator === "/" ? rest : rest.replaceAll(separator, "/")
  if (!below || below.startsWith("/") || below.endsWith("/") || below.includes("//") || /(?:^|\/)\.{1,2}(?:\/|$)/.test(below)) return
  return below
}

/**
 * `path` read through every link on its way, as far as it exists: the longest part of it that exists resolved
 * (`realpath`), and what follows it (a file not written yet, or one deleted) named after it as it was asked. A path
 * with nothing of it on disk, or no link on its way, comes back as it was.
 */
export function throughLinks(path: string): string {
  const rest: string[] = []
  for (let at = path; ; ) {
    try {
      const real = realpathSync(at)
      return rest.length ? join(real, ...rest.reverse()) : real
    } catch {
      const up = dirname(at)
      if (up === at) return path
      rest.push(basename(at))
      at = up
    }
  }
}

/**
 * A session's path as one of `roots` names it, for a path named through a link into one: Mako keeps each of a harness's
 * accounts in a folder of its own (`~/.mako/accounts/claude/work`), whose session store is a link to the harness's own
 * (`projects` → `~/.claude/projects`, Codex's `sessions`, Grok's and Devin's), and a session running under that account
 * says its path through the link. Read through the links, it's under the root the harness's reader watches, by that
 * root's own name, even when the root is named through a link itself (`/var` → `/private/var`). Undefined for a path
 * under none of them.
 */
export function underRoots(path: string, roots: readonly string[]): string | undefined {
  const real = throughLinks(path)
  for (const root of roots) {
    if (real === root || sessionPathBelow(root, real)) return real
    const realRoot = throughLinks(root)
    if (realRoot !== root && (real === realRoot || sessionPathBelow(realRoot, real))) return root + real.slice(realRoot.length)
  }
  return undefined
}
