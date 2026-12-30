import { lstat, stat } from "node:fs/promises"
import { dirname } from "node:path"

/**
 * Whether anything is at `path`, following links as `existsSync` does, without holding the host's thread on the
 * disk: a stat on a slow or network volume can take far longer than the loop's budget.
 */
export function present(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

/**
 * Whether the folder at `path` is on a disk that isn't connected, rather than deleted: a link is there that leads
 * nowhere now, or what holds the folder isn't there either.
 */
export async function away(path: string): Promise<boolean> {
  if (await present(path)) return false
  return !(await present(dirname(path))) || lstat(path).then(() => true, () => false)
}

/** The items whose path is there, in their order, every path asked at once. */
export async function presentOnly<T>(items: readonly T[], path: (item: T) => string): Promise<T[]> {
  const there = await Promise.all(items.map((item) => present(path(item))))
  return items.filter((_, index) => there[index])
}
