import { mkdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import type { AccountUsage } from "../contracts/accounts.js"
import { readOptionalFile, type AccountRoot } from "./accounts-common.js"
import { withFolderLock } from "./cloud-sign-in.js"

type PrepareProbe = (claim: () => Promise<boolean>) => Promise<AccountUsage | null>

interface Probe {
  dir: string
  revision: string
  reading: Promise<AccountUsage | null>
}

/** Only report a retry when the provider has definitely not spent the grant. */
export class ProbeDeferred extends Error {
  readonly retryAt: number
  constructor(retryAt = 0) {
    super("Renewal deferred")
    this.retryAt = retryAt
  }
}

const Receipt = z.lazy(() => z.discriminatedUnion("state", [
  z.object({ state: z.literal("uncertain") }),
  z.object({ state: z.literal("refused") }),
  z.object({ state: z.literal("deferred"), retryAt: z.number(), delay: z.number() }),
]))

/** A usage read, an export and the host clock share a native start. A crash after dispatch
 * cannot distinguish a lost answer from a spent grant. Only a new grant clears that hold. */
export class UsageProbes {
  private readonly probes = new Map<string, Probe>()
  private readonly folder: string
  private readonly provider: string

  constructor(provider: string, root: AccountRoot) {
    this.provider = provider
    this.folder = join(root.path, ".renewals", provider)
  }

  mayRefresh?: (fingerprint: string) => boolean

  refreshing(fingerprint: string): boolean {
    return this.probes.has(fingerprint)
  }

  /** A grant with a lost reply cannot be handed to another owner either. */
  async held(fingerprint: string): Promise<boolean> {
    try {
      const last = await this.receipt(this.file(fingerprint))
      return !!last && (last.state !== "deferred" || last.retryAt > Date.now())
    } catch { return true }
  }

  /** A live claim or a retry delay is not a reason to replace a login. */
  async needsSignIn(fingerprint: string): Promise<boolean> {
    const file = this.file(fingerprint)
    try {
      const last = await this.receipt(file)
      if (!last || last.state === "deferred" || this.refreshing(fingerprint)) return false
      return await withFolderLock(file + ".lock", 60_000, async () => {
        const current = await this.receipt(file)
        return !!current && current.state !== "deferred" && this.mayRefresh?.(fingerprint) !== false
      }, 0) ?? false
    } catch { return false }
  }

  private file(fingerprint: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(fingerprint)) throw new Error("Invalid sign-in fingerprint")
    return join(this.folder, fingerprint + ".json")
  }

  private async receipt(file: string) {
    const previous = await readOptionalFile(file)
    return previous === null ? null : Receipt.parse(JSON.parse(previous))
  }

  async read(dir: string, revision: string, fingerprint: string, start: () => Promise<AccountUsage | null>, current?: () => Promise<boolean>): Promise<AccountUsage | null> {
    return this.prepare(dir, revision, fingerprint, async claim => await claim() ? start() : null, current)
  }

  /** A provider with a separate handshake can wait until just before its first
   * refresh-capable request to claim the grant. A failed handshake is safe to retry. */
  async prepare(dir: string, revision: string, fingerprint: string, prepare: PrepareProbe, current?: () => Promise<boolean>): Promise<AccountUsage | null> {
    if (this.mayRefresh?.(fingerprint) === false) return null
    const active = this.probes.get(fingerprint)
    if (active) {
      const result = await active.reading
      return active.revision === revision && active.dir === dir ? result : null
    }
    const reading = this.run(fingerprint, prepare, current).catch(() => {
      hostWarn(this.provider, "Could not confirm a native renewal")
      return null
    })
    this.probes.set(fingerprint, { dir, revision, reading })
    try { return await reading }
    finally { this.probes.delete(fingerprint) }
  }

  private async run(fingerprint: string, prepare: PrepareProbe, current?: () => Promise<boolean>): Promise<AccountUsage | null> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 })
    const file = this.file(fingerprint)
    const save = (receipt: z.infer<typeof Receipt>) => publishFile(file, JSON.stringify(receipt), { mode: 0o600 })
    return await withFolderLock(file + ".lock", 60_000, async () => {
      const last = await this.receipt(file)
      if (last && (last.state !== "deferred" || last.retryAt > Date.now())) return null
      let claimed = false
      let closed = false
      let pending: Promise<boolean> | undefined
      const claim = async () => {
        if (closed || this.mayRefresh?.(fingerprint) === false) return false
        await save({ state: "uncertain" })
        if ((current && !await current().catch(() => false)) || closed || this.mayRefresh?.(fingerprint) === false) {
          await rm(file)
          return false
        }
        claimed = true
        return true
      }
      try {
        const result = await prepare(() => pending ??= claim())
        if (!claimed) return result
        if (result?.status === "missing-credentials" || result?.status === "stale-token") await save({ state: "refused" })
        else if (result && result.status !== "error") await rm(file)
        return result
      } catch (error) {
        // A discovery deadline can end the process while the claim is still being written.
        closed = true
        await pending
        if (!claimed || error instanceof ProbeDeferred) {
          const delay = Math.min(last ? last.delay * 2 : 30_000, 15 * 60_000)
          await save({ state: "deferred", delay, retryAt: Math.max(Date.now() + delay, error instanceof ProbeDeferred ? error.retryAt : 0) })
        } else hostWarn(this.provider, "The harness did not confirm renewal. Waiting for a new sign-in.")
        return null
      }
    }, 0) ?? null
  }
}
