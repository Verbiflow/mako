import { mkdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { FileLockBusyError, withFileLock } from "../base/file-lock.js"
import { hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import type { AccountUsage } from "../contracts/accounts.js"
import { readOptionalFile, type AccountRoot } from "./accounts-common.js"

type PrepareProbe = (claim: () => Promise<boolean>) => Promise<AccountUsage | null>

type CheckPair = () => Promise<boolean | { advanced: string }>

interface NativePair {
  revision: string
  fingerprint: string
  expiresAt?: number
  reusableAccess?: string
}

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
  z.object({ state: z.literal("replaced") }),
  z.object({ state: z.literal("transferred"), grant: z.uuid() }),
  z.object({ state: z.literal("renewed"), access: z.string(), retryAt: z.number(), delay: z.number() }),
  z.object({ state: z.literal("deferred"), retryAt: z.number(), delay: z.number() }),
]))

function blocked(last: z.infer<typeof Receipt> | null, access?: string): boolean {
  if (!last) return false
  if (last.state === "renewed") return last.access !== access || last.retryAt > Date.now()
  return last.state !== "deferred" || last.retryAt > Date.now()
}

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
  async held(fingerprint: string, access?: string): Promise<boolean> {
    try {
      const last = await this.receipt(this.file(fingerprint))
      return blocked(last, access)
    } catch { return true }
  }

  /** The OS drops this lock on exit. A suspended owner keeps it, even past a wake or clock jump. */
  private async exclusive<T>(file: string, work: () => Promise<T>): Promise<T | null> {
    try {
      return await withFileLock(file + ".owner", work, { waitMs: -1 })
    } catch (error) {
      if (error instanceof FileLockBusyError) return null
      throw error
    }
  }

  /** Offline activation follows the native write. Fence the original grant across
   * profiles first, even when resuming after a crash between the two writes. */
  async transfer(fingerprint: string, grant: string, move: () => Promise<void>): Promise<void> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 })
    const file = this.file(fingerprint)
    const done = await this.exclusive(file, async () => {
      const last = await this.receipt(file)
      if (last && last.state !== "deferred" && (last.state !== "transferred" || last.grant !== grant)) return false
      if (last?.state !== "transferred")
        await publishFile(file, JSON.stringify({ state: "transferred", grant }), { mode: 0o600 })
      await move()
      return true
    })
    if (!done) throw new Error("The renewal grant has another owner")
  }

  /** A live claim or a retry delay is not a reason to replace a login. */
  async recovery(fingerprint: string) {
    try {
      if (this.refreshing(fingerprint)) return null
      const file = this.file(fingerprint)
      if (!await this.receipt(file)) return null
      return await this.exclusive(file, async () => {
        const current = await this.receipt(file)
        if (!current || current.state === "deferred" || current.state === "renewed" || this.mayRefresh?.(fingerprint) === false) return null
        return current.state
      })
    } catch { return null }
  }

  async needsSignIn(fingerprint: string): Promise<boolean> {
    return !!await this.recovery(fingerprint)
  }

  async signIn(fingerprint: string): Promise<AccountUsage | null> {
    const reason = await this.recovery(fingerprint)
    if (!reason) return null
    const detail = {
      uncertain: "The harness didn’t confirm renewal. Sign in again to replace this login.",
      refused: "The harness refused renewal. Sign in again to replace this login.",
      replaced: "This login was replaced. Sign in again to renew it.",
      transferred: "This login was transferred. Sign in again to renew it here.",
    }[reason]
    return { status: "missing-credentials", detail }
  }

  private file(fingerprint: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(fingerprint)) throw new Error("Invalid sign-in fingerprint")
    return join(this.folder, fingerprint + ".json")
  }

  private async receipt(file: string) {
    const previous = await readOptionalFile(file)
    return previous === null ? null : Receipt.parse(JSON.parse(previous))
  }

  /** Some harnesses report usage only by starting a process that can rotate the grant. */
  async nativeUsage(dir: string, pair: NativePair, start: PrepareProbe, inspect: () => Promise<Partial<NativePair> | null>): Promise<AccountUsage | null> {
    const current: CheckPair = async () => {
      const next = await inspect()
      if (next?.revision === pair.revision) return true
      if (pair.reusableAccess && next?.reusableAccess && next.reusableAccess !== pair.reusableAccess &&
          next.fingerprint === pair.fingerprint && pair.expiresAt && next.expiresAt && next.expiresAt > Math.max(pair.expiresAt, Date.now()))
        return { advanced: next.reusableAccess }
      return false
    }
    const expired = () => pair.expiresAt !== undefined && pair.expiresAt <= Date.now()
    const result = await this.prepare(dir, pair.revision, pair.fingerprint, async claim => {
      const usage = await start(claim)
      if (expired() && (usage?.status === "ok" || usage?.status === "unavailable") && await current() === true) return null
      return usage
    }, current, pair.reusableAccess)
    if (result?.status === "ok") return result
    if (await current() !== true) return null
    return expired() ? await this.signIn(pair.fingerprint) ?? result : result
  }

  async read(dir: string, revision: string, fingerprint: string, start: () => Promise<AccountUsage | null>, current?: () => Promise<boolean>): Promise<AccountUsage | null> {
    return this.prepare(dir, revision, fingerprint, async claim => await claim() ? start() : null, current)
  }

  /** A provider with a separate handshake can wait until just before its first
   * refresh-capable request to claim the grant. A failed handshake is safe to retry. */
  async prepare(dir: string, revision: string, fingerprint: string, prepare: PrepareProbe, current?: CheckPair, access?: string): Promise<AccountUsage | null> {
    if (this.mayRefresh?.(fingerprint) === false) return null
    const active = this.probes.get(fingerprint)
    if (active) {
      const result = await active.reading
      return active.revision === revision && active.dir === dir ? result : null
    }
    const reading = this.run(fingerprint, prepare, current, access).catch(() => {
      hostWarn(this.provider, "Could not confirm a native renewal")
      return null
    })
    this.probes.set(fingerprint, { dir, revision, reading })
    try { return await reading }
    finally { this.probes.delete(fingerprint) }
  }

  private async run(fingerprint: string, prepare: PrepareProbe, current?: CheckPair, access?: string): Promise<AccountUsage | null> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 })
    const file = this.file(fingerprint)
    const save = (receipt: z.infer<typeof Receipt>) => publishFile(file, JSON.stringify(receipt), { mode: 0o600 })
    return this.exclusive(file, async () => {
      const last = await this.receipt(file)
      if (blocked(last, access)) return null
      const restore = () => last?.state === "renewed" ? save({ ...last, delay: 0, retryAt: 0 }) : rm(file)
      let claimed = false
      let closed = false
      let pending: Promise<boolean> | undefined
      const claim = async () => {
        if (closed || this.mayRefresh?.(fingerprint) === false) return false
        await save({ state: "uncertain" })
        if ((current && await current().catch(() => false) !== true) || closed || this.mayRefresh?.(fingerprint) === false) {
          await restore()
          return false
        }
        claimed = true
        return true
      }
      try {
        const result = await prepare(() => pending ??= claim())
        if (!claimed) return result
        // A native writer can replace the pair even when reporting usage failed.
        // A second profile or a restored backup must never spend the old grant again.
        const pair = current ? await current() : true
        // Only a provider that explicitly supports reusable grants can advance one.
        // A saved file alone cannot prove that the native request succeeded.
        if (pair === false) await save({ state: "replaced" })
        else if (pair !== true) {
          if (result?.status === "ok" && this.mayRefresh?.(fingerprint) !== false)
            await save({ state: "renewed", access: pair.advanced, retryAt: 0, delay: 0 })
        } else if (result?.status === "missing-credentials" || result?.status === "stale-token") await save({ state: "refused" })
        else if (result && result.status !== "error" && this.mayRefresh?.(fingerprint) !== false) await restore()
        return result
      } catch (error) {
        // A discovery deadline can end the process while the claim is still being written.
        closed = true
        await pending
        if (!claimed || error instanceof ProbeDeferred) {
          const prior = last && "delay" in last ? last.delay : 0
          const delay = Math.min(prior ? prior * 2 : 30_000, 15 * 60_000)
          const retryAt = Math.max(Date.now() + delay, error instanceof ProbeDeferred ? error.retryAt : 0)
          await save(last?.state === "renewed" ? { ...last, delay, retryAt } : { state: "deferred", delay, retryAt })
        } else hostWarn(this.provider, "The harness did not confirm renewal. Waiting for a new sign-in.")
        return null
      }
    })
  }
}
