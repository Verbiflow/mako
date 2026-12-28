import { existsSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import type { HostJobs } from "../base/host-jobs.js"
import { hostStopping } from "../base/host-stopping.js"
import type { ProviderAccountCapability, SelectableAccountCapability } from "./account-capability.js"
import type { HarnessAccounts } from "./accounts.js"
import { loginPending } from "./accounts-common.js"
import { isApiKeyAccount } from "./api-key-accounts.js"
import { deviceOrigins } from "./device-accounts.js"
import type { ProviderRegistry } from "./registry.js"

const JOB = "renew local harness sign-ins"
const TICK = 30_000

interface Attempt {
  revision: string
  delay: number
  retryAt: number
}

/** Scan managed folders only. Listing a harness's accounts can read a terminal keychain,
 * start a process or contact a service. None of that is needed to discover a named login. */
export class AccountRenewals {
  private readonly accounts: HarnessAccounts
  private readonly capabilities: ProviderRegistry<ProviderAccountCapability>
  private readonly pending = new Map<string, Promise<void>>()
  private readonly attempts = new Map<string, Attempt>()

  constructor(accounts: HarnessAccounts, capabilities: ProviderRegistry<ProviderAccountCapability>) {
    this.accounts = accounts
    this.capabilities = capabilities
  }

  watch(jobs: HostJobs): () => void {
    jobs.every(JOB, TICK, () => this.check(), { firstAfterMs: 0 })
    return () => jobs.soon(JOB, 0)
  }

  async check(): Promise<void> {
    const root = this.accounts.root
    await Promise.all(this.capabilities.list().map(async capability => {
      if (capability.mode !== "selectable" || !capability.renewal) return
      const provider = capability.provider
      const folders = await readdir(root.provider(provider), { withFileTypes: true }).catch(() => [])
      for (const folder of folders) {
        if (!folder.isDirectory() || folder.name.startsWith(".")) continue
        await this.renew(capability, folder.name)
      }
    }))
  }

  renew(capability: SelectableAccountCapability, name: string): Promise<void> {
    const key = capability.provider + ":" + name
    const active = this.pending.get(key)
    if (active) return active
    // One broken or locked store must not stop the other accounts. Never log a parser error.
    const done = this.tryRenew(capability, name, key).catch(() => undefined).finally(() => this.pending.delete(key))
    this.pending.set(key, done)
    return done
  }

  private async tryRenew(capability: SelectableAccountCapability, name: string, key: string): Promise<void> {
    const { provider, renewal, usageProbes } = capability
    if (!renewal || !capability.refreshForExport || name === "default" || isApiKeyAccount(name)) return
    const { root, holds } = this.accounts
    const dir = root.dir(provider, name)
    const removed = () => hostStopping()?.signal.aborted || loginPending(dir) || existsSync(join(root.removing(provider), name + ".json"))
    if (removed()) return
    const pair = await renewal.inspect(name)
    if (!pair || !Number.isFinite(pair.expiresAt) || pair.expiresAt - Date.now() > renewal.leadMs) {
      this.attempts.delete(key)
      return
    }
    const last = this.attempts.get(key)
    const same = last?.revision === pair.revision
    if (same && last.retryAt > Date.now()) return
    if (usageProbes?.mayRefresh?.(pair.fingerprint) === false || await usageProbes?.held(pair.fingerprint)) return
    const hold = await root.withMutation(provider, async () => {
      if ((await deviceOrigins(root, provider)).some(origin => origin.account === name && origin.written)) return
      if ((await renewal.inspect(name))?.revision !== pair.revision || removed()) return
      if (usageProbes?.mayRefresh?.(pair.fingerprint) === false) return
      return holds.hold(provider, name, { kind: "utility" })
    })
    if (!hold) return
    try {
      await capability.refreshForExport(name)
    } finally {
      hold.release()
      // A successful native start can leave access unchanged until the harness's own threshold.
      // Keep checking through expiry, then back off. UsageProbes fences lost or refused grants.
      const delay = same ? Math.min(last.delay * 2, 15 * 60_000) : TICK
      const now = Date.now()
      const retryAt = pair.expiresAt > now ? Math.min(now + delay, pair.expiresAt) : now + delay
      this.attempts.set(key, { revision: pair.revision, retryAt, delay })
    }
  }
}
