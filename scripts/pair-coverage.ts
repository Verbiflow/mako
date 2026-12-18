/** A bump needs this run's evidence even when the same version already has fixtures on disk. */
export class PairCoverage {
  readonly #harness: string
  readonly #expected: string
  readonly #missing: Set<string>
  #count = 0

  constructor(harness: string, expected: string, current: readonly string[], unavailable?: string) {
    if (unavailable) throw new Error(`${harness} cannot verify ${expected}: ${unavailable}`)
    this.#harness = harness
    this.#expected = expected
    this.#missing = new Set(current.filter((name) => !name.includes("@")))
  }

  record(scenario: string, version: string): void {
    if (version !== this.#expected) throw new Error(`${this.#harness} recorded ${scenario} with ${version}, expected ${this.#expected}`)
    this.#missing.delete(scenario)
    this.#count++
  }

  check(): void {
    if (!this.#count) throw new Error(`${this.#harness} recorded no session flows for ${this.#expected}`)
    if (this.#missing.size) throw new Error(`${this.#harness} did not record current flows for ${this.#expected}: ${[...this.#missing].join(", ")}`)
  }
}
