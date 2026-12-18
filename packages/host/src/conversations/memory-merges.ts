import { existsSync } from "node:fs"
import type { MemoryProposals, MemoryProposalsDeps } from "./memory-proposals.js"

/**
 * Merges of the person's lessons (`MemoryProposals`), loaded the first time an agent proposes one or a card reads one,
 * not as the host starts: most hosts never see one. Until then, the minute's expiry looks for the file they'd be kept
 * in instead of loading the module to find nothing there.
 */
export class MemoryMerges {
  readonly #deps: Omit<MemoryProposalsDeps, "store">
  readonly #file: string
  #loading: Promise<MemoryProposals> | undefined

  constructor(deps: Omit<MemoryProposalsDeps, "store">, file: string) {
    this.#deps = deps
    this.#file = file
  }

  load(): Promise<MemoryProposals> {
    this.#loading ??= import("./memory-proposals.js").then(({ openMemoryProposals }) => openMemoryProposals(this.#deps, this.#file))
    return this.#loading
  }

  /** Whether one could be pending: they were loaded this host life, or an earlier one kept some. */
  pending(): boolean {
    return this.#loading !== undefined || existsSync(this.#file)
  }
}
