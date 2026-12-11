import type { MemoryProposals, MemoryProposalsDeps } from "./memory-proposals.js"

/**
 * Merges of the person's lessons (`MemoryProposals`), loaded the first time an agent proposes one or a card reads one,
 * not as the host starts: most hosts never see one. Until then, the minute's expiry looks for the file it would read
 * (`stored`) instead of loading the module to find nothing in it.
 */
export class MemoryMerges {
  readonly #deps: MemoryProposalsDeps
  readonly #stored: () => boolean
  #loading: Promise<MemoryProposals> | undefined

  constructor(deps: MemoryProposalsDeps, stored: () => boolean) {
    this.#deps = deps
    this.#stored = stored
  }

  load(): Promise<MemoryProposals> {
    this.#loading ??= import("./memory-proposals.js").then(({ MemoryProposals }) => new MemoryProposals(this.#deps))
    return this.#loading
  }

  /** Whether anything could be pending: it was loaded this host life, or proposals were kept by an earlier one. */
  pending(): boolean {
    return this.#loading !== undefined || this.#stored()
  }
}
