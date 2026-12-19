import { windowsPath } from "@mako/protocol/attribution"
import { linkableLocalFolder } from "./local-folder.js"
import { worktreeCheckout } from "./thread-worktrees.js"

/** macOS reaches /tmp, /var and /etc through /private, and harnesses record either spelling of one folder. */
export const plainPath = (path: string) => (path.startsWith("/private/") ? path.slice("/private".length) : path)

/** Keep Git's paths in the same spelling as the folder the caller used. */
export function spelledLike(path: string, folder: string): string {
  if (plainPath(folder) === folder) return plainPath(path)
  return /^\/(tmp|var|etc)\//.test(path) ? `/private${path}` : path
}

/** Only for comparing folders. Keep the original paths for the checkout and for tools that use it. */
export const worktreePathKey = (path: string) => windowsPath(path) ? path.replaceAll("\\", "/").toLowerCase() : path

/** Keys for lookup in a checkout catalog. A match never replaces a physical path or an access check. */
export const checkoutKey = (path: string) => worktreePathKey(plainPath(path))

export const pathInside = (folder: string, path: string) => {
  const plain = checkoutKey(path)
  const held = checkoutKey(folder)
  return plain === held || (plain.startsWith(held) && plain[held.length] === "/")
}

/**
 * A local drive's folder in its plain spelling (`C:\work`) when Windows gave its extended one (`\\?\C:\work`) and
 * Win32 reads both as the same folder; any other path as it is. The prefix stays on a name Win32 would read differently
 * (a trailing dot or space, a reserved device name, a forward slash), so two folders never become one.
 */
export function drivePath(path: string): string {
  if (!path.startsWith("\\\\?\\") && !path.startsWith("//?/")) return path
  const drive = path.slice(4)
  if (drive.includes(path[0] === "/" ? "\\" : "/") || !linkableLocalFolder(drive, true)) return path
  const tail = worktreePathKey(drive).slice(3).replace(/\/$/, "")
  return !tail || tail.split("/").every(part =>
    part && !/[. ]$|[<>"|?*]/.test(part) &&
    !/^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/.test(part)
  ) ? drive : path
}

/**
 * Project headings only. A Windows listing can use the extended spelling of a local drive (`drivePath`). Never use
 * this comparison to authorize a path, identify a checkout or cut a suffix from the original spelling.
 */
export function projectPathKey(path: string): string {
  return worktreePathKey(drivePath(path))
}

/** A Thread's checkout, for one of Mako's worktrees: the worktree, or the folder mirroring a project of several repositories. */
export function checkoutOf({ path, repoRoot, project }: { path: string; repoRoot?: string; project?: string }): string {
  if (repoRoot === undefined || project === undefined) return path
  if (!windowsPath(path)) return worktreeCheckout({ path, repoRoot, project })
  const key = worktreePathKey(path)
  const checkout = worktreeCheckout({ path: key, repoRoot: worktreePathKey(repoRoot), project: worktreePathKey(project) })
  // Only cut the original spelling at a known boundary. Folding case can change a character's length.
  return key.length === path.length && checkout.length > 0 ? path.slice(0, checkout.length) : path
}

/**
 * The worktree holding `path`, and the rest of the path inside it ("" or
 * "/web"). In a checkout of several repositories, a path outside all of
 * them, such as the checkout itself, finds its first worktree, with the
 * rest of the path inside the checkout.
 */
export function worktreeAt<Worktree extends { path: string; repoRoot?: string; project?: string }>(
  worktrees: readonly Worktree[] | undefined,
  path: string | undefined
): { worktree: Worktree; inside: string } | undefined {
  if (!path || !worktrees) return undefined
  for (const worktree of worktrees)
    if (pathInside(worktree.path, path)) return { worktree, inside: checkoutSuffix(worktree.path, path) }
  for (const worktree of worktrees) {
    const checkout = checkoutOf(worktree)
    if (checkout !== worktree.path && pathInside(checkout, path)) return { worktree, inside: checkoutSuffix(checkout, path) }
  }
  return undefined
}

/** A list's folders by path, each with its first place in the list: `worktreeAt` returns the first that holds a path. */
interface WorktreeFolders {
  paths: Map<string, number>
  checkouts: Map<string, number>
}

const foldersOf = new WeakMap<readonly { path: string }[], WorktreeFolders>()

/** Walk whole folder names, nearest first. Ordered worktree lists prefer their first matching row. */
function lookup<T>(folders: ReadonlyMap<string, T>, key: string, prefer?: (a: T, b: T) => T): T | undefined {
  let found: T | undefined
  for (let end = key.length; end > 0; end = key.lastIndexOf("/", end - 1)) {
    const value = folders.get(key.slice(0, end))
    if (value === undefined) continue
    if (!prefer) return value
    found = found === undefined ? value : prefer(found, value)
  }
  return found
}

/** The closest enclosing folder in a map indexed by checkoutKey. */
export function nearestCheckout<T>(folders: ReadonlyMap<string, T>, path: string): T | undefined {
  return folders.size ? lookup(folders, checkoutKey(path)) : undefined
}

/** For an already matched checkout, take the suffix from the requested path, preserving its spelling. */
export function checkoutSuffix(root: string, path: string): string {
  const folder = plainPath(root)
  const asked = plainPath(path)
  if (!windowsPath(folder)) return asked.slice(folder.length)
  // Case folding can change the length. Match separators in the two original strings.
  let boundary = 0
  for (let i = 0; i < folder.length; i++) {
    if (folder[i] !== "/" && folder[i] !== "\\") continue
    while (boundary < asked.length && asked[boundary] !== "/" && asked[boundary] !== "\\") boundary++
    boundary++
  }
  while (boundary < asked.length && asked[boundary] !== "/" && asked[boundary] !== "\\") boundary++
  return asked.slice(boundary)
}

/**
 * `worktreeAt`, for a list that's asked about many paths while it stands (a window's worktrees, asked by every row of
 * its rail): the list's folders are indexed once, and a path is found by its own parent folders, not by a pass over
 * every worktree. The answers are `worktreeAt`'s.
 */
export function worktreeIn<Worktree extends { path: string; repoRoot?: string; project?: string }>(
  worktrees: readonly Worktree[] | undefined,
  path: string | undefined
): { worktree: Worktree; inside: string } | undefined {
  if (!path || !worktrees) return undefined
  let folders = foldersOf.get(worktrees)
  if (!folders) {
    folders = { paths: new Map(), checkouts: new Map() }
    for (const [at, worktree] of worktrees.entries()) {
      const own = checkoutKey(worktree.path)
      if (!folders.paths.has(own)) folders.paths.set(own, at)
      const checkout = checkoutOf(worktree)
      const mirror = checkoutKey(checkout)
      if (checkout !== worktree.path && !folders.checkouts.has(mirror)) folders.checkouts.set(mirror, at)
    }
    foldersOf.set(worktrees, folders)
  }
  const key = checkoutKey(path)
  const within = lookup(folders.paths, key, Math.min)
  if (within !== undefined) return { worktree: worktrees[within]!, inside: checkoutSuffix(worktrees[within]!.path, path) }
  const mirrored = lookup(folders.checkouts, key, Math.min)
  if (mirrored !== undefined) return { worktree: worktrees[mirrored]!, inside: checkoutSuffix(checkoutOf(worktrees[mirrored]!), path) }
  return undefined
}

/** How many worktrees back a project is looked for: a Fin's worktree is made from its Apex's, and a Fin's Fin's from that. */
const PROJECT_HOPS = 8

/**
 * The project `folder` is in, where `folder` is already what `path` stands for and `step` says what a folder stands
 * for in turn (undefined for one in no worktree). A worktree made from another worktree names that one, so one step
 * finds a worktree, not the project. It stops at `PROJECT_HOPS`, and before a folder it has been through, so records
 * that name each other end at the last new one.
 */
export function projectEnd(path: string | undefined, folder: string, step: (folder: string) => string | undefined): string {
  let seen: string[] | undefined
  for (let hops = 1; hops < PROJECT_HOPS; hops += 1) {
    const next = step(folder)
    if (next === undefined || next === folder || next === path || seen?.includes(next)) break
    ;(seen ??= []).push(folder)
    folder = next
  }
  return folder
}

type Found = { worktree: { path: string; repoRoot: string; project?: string }; inside: string }

/** The same folder in what a worktree was made from: its main checkout, or the project folder its checkout mirrors. */
const madeFrom = ({ worktree, inside }: Found, path: string | undefined) =>
  pathInside(worktree.path, path ?? "") ? `${worktree.repoRoot}${inside}` : `${worktree.project}${inside}`

/** The same folder in the project, when `path` is in one of `worktrees`: in the main checkout, however many worktrees back that is. */
export function projectFolder(worktrees: readonly { path: string; repoRoot: string; project?: string }[] | undefined, path: string | undefined): string | undefined {
  const found = worktreeAt(worktrees, path)
  return found && projectEnd(path, madeFrom(found, path), (folder) => {
    const up = worktreeAt(worktrees, folder)
    return up && madeFrom(up, folder)
  })
}

/**
 * `projectFolder` of a worktree already found for `path` (`worktreeAt`, `worktreeIn`): no second look for it. Given
 * the indexed list it was found in, a worktree made from another of them is followed to the project; without, the
 * answer is what this worktree was made from.
 */
export function projectFolderOf(found: Found, path: string | undefined, worktrees?: readonly { path: string; repoRoot: string; project?: string }[]): string {
  const folder = madeFrom(found, path)
  if (!worktrees) return folder
  return projectEnd(path, folder, (at) => {
    const up = worktreeIn(worktrees, at)
    return up && madeFrom(up, at)
  })
}
