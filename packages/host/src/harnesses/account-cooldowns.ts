import { z } from "zod"
import { publishFile } from "../base/published-files.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import type { AccountUsage } from "../contracts/accounts.js"
import { limitResetAt, spentUntil, spentWindowName } from "../contracts/account-usage.js"
import { limitReset } from "../contracts/limit-reset.js"
import { cooledDown, coolingDown, cooldownReading, limitKind, scopeCovers, type Cooldown, type CooldownReading, type CooldownScope, type TurnEnd } from "../contracts/limit-cooldown.js"
import type { ProviderFailureEvidence } from "../contracts/provider-failure-evidence.js"
import { readOptionalFile, type AccountRoot } from "./accounts-common.js"
import type { AccountUsageReadings } from "./account-usage-readings.js"

/** A record no refusal or reading has touched in this long is dropped when the file is next written: nothing waits on it. */
const FORGET_AFTER_MS = 7 * 24 * 60 * 60_000

const CooldownSchema = z.lazy(() => z.object({
  harness: z.string(),
  account: z.string(),
  scope: z.union([z.literal("account"), z.templateLiteral(["model:", z.string()])]),
  kind: z.enum(["plan", "throttle"]),
  since: z.number(),
  until: z.number().optional(),
  next: z.number(),
  step: z.number().int().nonnegative(),
  steppedAt: z.number(),
  refusedAt: z.number(),
  seen: z.object({ spent: z.boolean(), resets: z.array(z.number()) }).optional(),
  window: z.string().max(80).optional(),
}).loose())
const FileSchema = z.lazy(() => z.object({ version: z.literal(1), cooldowns: z.array(z.unknown()) }))

/** What a refusal on a limit says, as the harness and its turn gave it. */
export interface RefusalInput {
  message?: string
  evidence?: ProviderFailureEvidence
  /** The harness's own reset for it (`UsageLimit.resetsAt`), stronger than its words. */
  resetsAt?: number
  /** The model the refused turn ran on. */
  model?: string
}

const keyOf = (account: string, scope: CooldownScope) => `${account}\0${scope}`
const modelOf = (scope: CooldownScope) => scope === "account" ? undefined : scope.slice("model:".length)

/**
 * Each account's cooldown after its harness refused it on a limit, for every Thread on the account alike
 * (`docs/multiple-accounts.md`, Cooldowns): kept under the account root, one file per harness, so a restart and a second
 * host read the same. A refusal steps it (`cooledDown`); evidence of room ends it early, a reading taken after the
 * refusal showing the limit's room back (`roomShown`) or a turn that ran on it (`cleared`), and the listeners hear it,
 * so what waits on the account goes at once.
 */
export class AccountCooldowns {
  readonly #root: AccountRoot
  readonly #loaded = new Map<string, Promise<Map<string, Cooldown>>>()
  readonly #room = new Set<(harness: string, account: string, model: string | undefined) => void>()
  readonly #refusals = new Set<(harness: string, account: string, cooldown: Cooldown, model: string | undefined) => void>()

  constructor(root: AccountRoot, usage?: Pick<AccountUsageReadings, "onReading">) {
    this.#root = root
    usage?.onReading((harness, account, reading) => void this.#reading(harness, account, reading))
  }

  /** Told when an account (`model` undefined) or one of its models has room again: what waits on it may go now. */
  onRoom(listener: (harness: string, account: string, model: string | undefined) => void): () => void {
    this.#room.add(listener)
    return () => this.#room.delete(listener)
  }

  /** Told after each refusal on a limit is kept, with the cooldown it stepped and the refused turn's model. */
  onRefused(listener: (harness: string, account: string, cooldown: Cooldown, model: string | undefined) => void): () => void {
    this.#refusals.add(listener)
    return () => this.#refusals.delete(listener)
  }

  /**
   * A refusal on a limit of `account`, with the reading Mako holds for it (`usage`), which says whether the limit is
   * one model's (a spent window scoped to the refused turn's model, and none of the account's own spent) and what it
   * showed then. A throttle is kept too, but never takes the account out (`coolingDown`).
   */
  async refused(harness: string, account: string, input: RefusalInput, usage: AccountUsage | undefined, now = Date.now()): Promise<Cooldown> {
    const records = await this.#records(harness)
    const reading = usage?.status === "ok" ? usage : undefined
    const modelScoped = input.model !== undefined && reading !== undefined && !spentUntil(reading, now) && spentUntil(reading, now, input.model) !== undefined
    const scope: CooldownScope = modelScoped ? `model:${input.model!}` : "account"
    const scopedModel = modelOf(scope)
    const resetsAt = input.resetsAt ?? limitReset(input.message, now) ?? (reading ? limitResetAt(reading, now, scopedModel) ?? undefined : undefined)
    const kind = limitKind(input.message, now, resetsAt, input.evidence)
    const seen = reading && {
      spent: spentUntil(reading, now, scopedModel) !== undefined,
      resets: reading.windows.filter((window) => window.resetsAt !== null && window.resetsAt > now && scopeCovers(window.scope, scopedModel)).map((window) => window.resetsAt!),
    }
    // Which limit it is, where the reading names it: every line about the account says it so (`limit-window.ts`).
    const window = reading && spentWindowName(reading, now, resetsAt, scopedModel)
    const key = keyOf(account, scope)
    const next = cooledDown(records.get(key), { harness, account, scope, kind, at: now, ...(resetsAt !== undefined && { resetsAt }), ...(seen && { seen }), ...(window && { window }) })
    records.set(key, next)
    hostLog("accounts", "an account's limit refused a turn", { harness, scope: scope === "account" ? "account" : "model", kind, step: next.step, ...(next.until !== undefined && { until: new Date(next.until).toISOString() }), next: new Date(next.next).toISOString() })
    await this.#save(harness, records, now)
    for (const listener of this.#refusals) {
      try {
        listener(harness, account, next, input.model)
      } catch (error) {
        hostWarn("accounts", "a listener for an account's refusal failed", { harness, error: errorMessage({ error }) })
      }
    }
    return next
  }

  /**
   * A reset credit emptied `account`'s windows: every cooldown of the account, its own and each model's, ends, and what
   * waits on it goes now, a Fin's start held on its reading as much as a message held on a refusal. True when a
   * cooldown ended.
   */
  async restored(harness: string, account: string, now = Date.now()): Promise<boolean> {
    const records = await this.#records(harness)
    const ended = [...records].filter(([, cooldown]) => cooldown.account === account)
    for (const [key] of ended) records.delete(key)
    hostLog("accounts", "a reset gave an account its room back; what waits on it goes", { harness, scopes: ended.length })
    if (ended.length) await this.#save(harness, records, now)
    this.#tell(harness, account, undefined)
    for (const [, cooldown] of ended) if (cooldown.scope !== "account") this.#tell(harness, account, modelOf(cooldown.scope))
    return ended.length > 0
  }

  /**
   * A turn ran on `account` (on `model`): the account has room for it, so its own cooldown and that model's end.
   * True when one did, and the listeners hear it.
   */
  async cleared(harness: string, account: string, model?: string, now = Date.now()): Promise<boolean> {
    const records = await this.#records(harness)
    const ended = [...records].filter(([, cooldown]) => cooldown.account === account && (cooldown.scope === "account" || modelOf(cooldown.scope) === model))
    if (!ended.length) return false
    for (const [key] of ended) records.delete(key)
    hostLog("accounts", "a turn ran on an account a limit had stopped; its cooldown ends", { harness })
    await this.#save(harness, records, now)
    this.#tell(harness, account, model)
    return true
  }

  /** The cooldown that holds `account` (for `model`) now, if one does: the account's own first, else the model's. */
  async holding(harness: string, account: string, model?: string, now = Date.now()): Promise<Cooldown | undefined> {
    const records = await this.#records(harness)
    const own = records.get(keyOf(account, "account"))
    if (coolingDown(own, now)) return own
    const scoped = model === undefined ? undefined : records.get(keyOf(account, `model:${model}`))
    return coolingDown(scoped, now) ? scoped : undefined
  }

  /** How each of `account`'s cooldowns reads to the person (`cooldownReading`): the account's own, and each model's. */
  async readings(harness: string, account: string, now = Date.now()): Promise<{ model?: string; reading: CooldownReading }[]> {
    const records = await this.#records(harness)
    return [...records.values()].filter((cooldown) => cooldown.account === account).flatMap((cooldown) => {
      const reading = cooldownReading(cooldown, now)
      const model = modelOf(cooldown.scope)
      return reading ? [{ ...(model !== undefined && { model }), reading }] : []
    })
  }

  /** A good reading of `account`: each of its cooldowns it shows room back for ends (`roomShown`). */
  async #reading(harness: string, account: string, usage: Extract<AccountUsage, { status: "ok" }>): Promise<void> {
    try {
      const records = await this.#records(harness)
      const now = Date.now()
      const ended = [...records].filter(([, cooldown]) => cooldown.account === account && cooldown.kind === "plan" && roomShown(cooldown, usage, now))
      if (!ended.length) return
      for (const [key] of ended) records.delete(key)
      hostLog("accounts", "a reading shows an account's limit has room again; what waits on it goes", { harness, scopes: ended.length })
      await this.#save(harness, records, now)
      for (const [, cooldown] of ended) this.#tell(harness, account, modelOf(cooldown.scope))
    } catch (error) {
      hostWarn("accounts", "a reading couldn't be held against an account's cooldown", { harness, error: errorMessage({ error }) })
    }
  }

  #tell(harness: string, account: string, model: string | undefined): void {
    for (const listener of this.#room) {
      try {
        listener(harness, account, model)
      } catch (error) {
        hostWarn("accounts", "a listener for an account's room failed", { harness, error: errorMessage({ error }) })
      }
    }
  }

  #records(harness: string): Promise<Map<string, Cooldown>> {
    let loading = this.#loaded.get(harness)
    if (!loading) {
      loading = readOptionalFile(this.#root.cooldowns(harness)).then((text) => {
        const records = new Map<string, Cooldown>()
        const file = FileSchema.safeParse(JSON.parse(text ?? "null"))
        for (const entry of file.success ? file.data.cooldowns : []) {
          const cooldown = CooldownSchema.safeParse(entry)
          if (cooldown.success && cooldown.data.harness === harness) records.set(keyOf(cooldown.data.account, cooldown.data.scope), cooldown.data)
        }
        return records
      }).catch(() => new Map<string, Cooldown>())
      this.#loaded.set(harness, loading)
    }
    return loading
  }

  async #save(harness: string, records: Map<string, Cooldown>, now: number): Promise<void> {
    for (const [key, cooldown] of records) if (Math.max(cooldown.refusedAt, cooldown.until ?? 0, cooldown.next) + FORGET_AFTER_MS < now) records.delete(key)
    try {
      await publishFile(this.#root.cooldowns(harness), `${JSON.stringify({ version: 1, cooldowns: [...records.values()] })}\n`, { mode: 0o600, dirMode: 0o700 })
    } catch (error) {
      // Held in memory still: this host goes on with it; another, or the next start, reads the file as it was.
      hostWarn("accounts", "an account's cooldown wasn't kept on disk", { harness, error: errorMessage({ error }) })
    }
  }
}

/**
 * Whether `usage`, taken after `cooldown`'s last refusal, shows its limit has room back: below the limit for its scope
 * (`spentUntil`), where the reading at the refusal showed it spent, or past a reset that reading named (one that showed
 * room the harness then refused lags it, and only a reset since says more). A reading before the refusal says nothing.
 */
export function roomShown(cooldown: Cooldown, usage: Extract<AccountUsage, { status: "ok" }>, now: number): boolean {
  const readAt = usage.readAt ?? now
  if (readAt <= cooldown.refusedAt) return false
  if (spentUntil(usage, now, modelOf(cooldown.scope)) !== undefined) return false
  return cooldown.seen?.spent === true || (cooldown.seen?.resets ?? []).some((reset) => reset <= readAt) || (cooldown.until !== undefined && cooldown.until <= readAt)
}

/**
 * A live turn's end on `account`, as the account's cooldown hears it: one refused on a rate limit steps it (with the
 * reading Mako holds of the account), one that ran ends it. Its failure is logged, never thrown: a turn's end is told
 * from a host event.
 */
export async function noteTurnEnd(accounts: { cooldowns: AccountCooldowns; usage: Pick<AccountUsageReadings, "heldOf"> }, harness: string, account: string, model: string | undefined, end: TurnEnd): Promise<void> {
  try {
    if (end.limited) await accounts.cooldowns.refused(harness, account, { ...(end.error !== undefined && { message: end.error }), ...(end.evidence && { evidence: end.evidence }), ...(model && { model }) }, accounts.usage.heldOf(harness, account)?.usage)
    else if (end.status === "ready") await accounts.cooldowns.cleared(harness, account, model)
  } catch (error) {
    hostWarn("accounts", "a turn's end couldn't be held against its account's cooldown", { harness, error: errorMessage({ error }) })
  }
}
