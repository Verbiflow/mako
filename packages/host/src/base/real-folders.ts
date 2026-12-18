import { realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, parse, relative, sep } from "node:path"

/*
 * One folder, however it was spelled. The same folder reaches the host spelled several ways: through a symlink
 * (macOS's `/tmp` and `/var` are `/private/tmp` and `/private/var`), with another case on a case-insensitive volume
 * (`~/Code` and `~/code`), or with a trailing separator. A Thread's own worktree registry resolves its paths, a
 * session's working folder is the one it was started in, and a harness's files are listed where its home says. Any
 * two of them compared as strings may disagree about one folder, so Mako compares folders for identity here.
 */

/** Native paths only. Empty means the same folder. Another drive or an ancestor is outside.
 * This is lexical, so callers deciding whether to remove files still verify physical identity. */
export function relativeInFolder(root: string, path: string): string | undefined {
  const part = relative(root, path)
  return part === ".." || part.startsWith(`..${sep}`) || isAbsolute(part) ? undefined : part
}

/** The root itself must never qualify as its own child for cleanup. */
export function strictlyInside(root: string, path: string): boolean {
  return Boolean(relativeInFolder(root, path))
}

/**
 * `path` as the file system names it: each part that exists resolved (symlinks followed, the case as it's stored),
 * and the rest, which doesn't exist yet, kept as given beneath the deepest part that does. So a path names the same
 * folder before and after it is made: a harness's dated session folder is created after its first journal names it.
 */
export function realPath(path: string): string {
  let end = path.length
  if (path.endsWith("/") || path.endsWith(sep)) {
    const root = parse(path).root.length
    while (end > root && (path[end - 1] === "/" || path[end - 1] === sep)) end--
  }
  const trimmed = path.slice(0, end)
  const rest: string[] = []
  let at = trimmed
  for (let depth = 0; depth < 256; depth += 1) {
    try {
      const real = realpathSync.native(at)
      return rest.length ? join(real, ...rest.reverse()) : real
    } catch {
      const up = dirname(at)
      if (up === at) return trimmed
      rest.push(basename(at))
      at = up
    }
  }
  return trimmed
}

/** Whether two paths name one folder (`realPath`). */
export function sameFolder(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false
  return a === b || realPath(a) === realPath(b)
}

/** Whether `path` is `folder` or inside it, as the file system names both. */
export function withinFolder(path: string | undefined, folder: string | undefined): boolean {
  if (path === undefined || folder === undefined) return false
  const inside = (p: string, f: string) =>
    p === f || (p.startsWith(f) && (f.endsWith(sep) || f.endsWith("/") || p[f.length] === sep || p[f.length] === "/"))
  if (inside(path, folder)) return true
  return inside(realPath(path), realPath(folder))
}
