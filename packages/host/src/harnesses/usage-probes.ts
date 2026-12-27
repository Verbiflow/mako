import { hostWarn } from "../base/host-log.js"
import type { AccountUsage } from "../contracts/accounts.js"

interface Probe {
  fingerprint: string
  revision: string
  reading: Promise<AccountUsage | null>
  retryAt: number
}

/**
 * A look at usage and a device export share one native start. A failed start may already have spent the
 * refresh grant. Check the store again on every look, but give that same pair time to settle. The provider
 * owns the exchange and its retry policy. Only host-local fingerprints and safe outcomes are kept here.
 */
export class UsageProbes {
  private readonly probes = new Map<string, Probe>()

  private readonly provider: string

  constructor(provider: string) {
    this.provider = provider
  }

  /** A native start may rotate the pair even when only reading usage. */
  mayRefresh?: (fingerprint: string) => boolean

  refreshing(fingerprint: string): boolean {
    return [...this.probes.values()].some(probe => probe.fingerprint === fingerprint && probe.retryAt === Infinity)
  }

  async read(dir: string, revision: string, fingerprint: string, start: () => Promise<AccountUsage | null>): Promise<AccountUsage | null> {
    if (this.mayRefresh && !this.mayRefresh(fingerprint)) return null
    const current = this.probes.get(dir)
    if (current) {
      if (current.revision === revision && current.retryAt > Date.now()) return current.reading
      if (current.retryAt === Infinity) {
        await current.reading
        // A newer pair arrived during the start. Its caller reads that pair directly.
        return null
      }
    }
    const reading = start().catch((error) => {
      // Process errors can include credentials, command lines and provider output.
      const reason = error instanceof Error && error.message.startsWith("A sealed host") ? "sealed host" : "native start or control request"
      hostWarn(this.provider, "Could not read limits through the harness", { reason })
      return null
    })
    const probe = { fingerprint, revision, reading, retryAt: Infinity }
    this.probes.set(dir, probe)
    const result = await reading
    if (result?.status === "ok") this.probes.delete(dir)
    else probe.retryAt = Date.now() + 5 * 60_000
    return result
  }
}
