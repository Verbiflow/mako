import { sep } from "node:path"

/**
 * One open-file snapshot, sorted once so whether anything under a folder is open is two binary searches. The app-data
 * pass asked that of about 3,700 folders against 57,582 lsof paths, each a scan of the whole list: 8 s of the main
 * thread an hour (2026-12-19 profiles).
 */
export class OpenFileIndex {
  readonly #paths: string[]

  constructor(paths: readonly string[]) {
    this.#paths = [...paths].sort()
  }

  /** Whether `folder` itself or anything beneath it is open. */
  holds(folder: string): boolean {
    if (this.#paths[this.#first(folder)] === folder) return true
    const inside = `${folder}${sep}`
    return this.#paths[this.#first(inside)]?.startsWith(inside) === true
  }

  /** The first place at or after `path` in the sorted list, by the same order `sort()` gave it. */
  #first(path: string): number {
    let low = 0, high = this.#paths.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (this.#paths[middle]! < path) low = middle + 1
      else high = middle
    }
    return low
  }
}
