import { stat } from "node:fs/promises"

/**
 * Whether anything is at `path`, following links as `existsSync` does, without holding the host's thread on the
 * disk: a stat on a slow or network volume can take far longer than the loop's budget.
 */
export function present(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

/** The items whose path is there, in their order, every path asked at once. */
export async function presentOnly<T>(items: readonly T[], path: (item: T) => string): Promise<T[]> {
  const there = await Promise.all(items.map((item) => present(path(item))))
  return items.filter((_, index) => there[index])
}
