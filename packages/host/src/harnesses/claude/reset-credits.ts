import { z } from "zod"
import type { ResetCreditKind, ResetCreditOption, ResetCreditOutcome, UsageResetCredits, UsageWindow } from "../../contracts/accounts.js"
import type { JsonValue } from "../../contracts/json.js"
import { hostFetch } from "../../base/host-stopping.js"

/**
 * Claude's resets ("cedar_ember"), as Claude Code 2.1.346 reads and claims them: its usage API lists the account's
 * grants when asked with `cedar_ember=1`, and `POST /api/organizations/{org}/reset_rate_limits` claims one, keyed by a
 * request id so a claim sent again after a lost answer spends nothing more.
 */

const API = "https://api.anthropic.com"
/** What Claude Code itself checks a grant id and a claim's request id against before it sends one. */
const GRANT_ID = /^[a-z0-9_-]{1,40}$/
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/

const GrantSchema = z.lazy(() => z.object({
  id: z.string().regex(GRANT_ID),
  label: z.string().nullish(),
  resets_left: z.number().int().nonnegative(),
  starts_at: z.string().nullish(),
  ends_at: z.string().nullish(),
  clears: z.array(z.string()).nullish(),
  paused: z.boolean().nullish(),
  usable_now: z.boolean().nullish(),
  use_requires_limit: z.boolean().nullish(),
  type: z.string().nullish(),
  gives_back_weekly: z.boolean().nullish(),
}))
type Grant = z.infer<typeof GrantSchema>

const CedarEmberSchema = z.lazy(() => z.object({
  eligible: z.boolean(),
  at_limit: z.boolean().nullish(),
  grants: z.array(z.unknown()).nullish(),
  cooldown_until: z.string().nullish(),
}))

const NONE: UsageResetCredits = { available: 0, expiresAt: null }

const KINDS = {
  session: { label: "5-hour reset", description: "Refills the 5-hour limit." },
  weekly: { label: "Weekly reset", description: "Refills the weekly limit." },
  full: { label: "Full reset", description: "Refills the 5-hour and weekly limits." },
} satisfies Record<Exclude<ResetCreditKind, "model">, Pick<ResetCreditOption, "label" | "description">>

/** What a grant refills, as an option names it. */
type GrantKind = Pick<ResetCreditOption, "kind" | "scope">

function time(value: string | null | undefined): number | null {
  if (!value) return null
  const at = Date.parse(value)
  return Number.isFinite(at) ? at : null
}

/**
 * A grant's kind as Claude Code groups them: one that gives back what a model used of the week refills that model's
 * own cap (`model`, its window the one whose scope its label names), else its declared type, else what it clears.
 */
function grantKind(grant: Grant, scopes: readonly string[]): GrantKind {
  if (grant.gives_back_weekly) {
    const label = (grant.label ?? "").toLowerCase()
    const scope = scopes.find((each) => new RegExp(`\\b${each.toLowerCase().replace(/[^a-z0-9]+/g, "\\W*")}\\b`).test(label))
      ?? (scopes.length === 1 ? scopes[0] : undefined)
    return { kind: "model", ...scope !== undefined && { scope } }
  }
  if (grant.type === "session" || grant.type === "weekly" || grant.type === "full") return { kind: grant.type }
  const clears = grant.clears ?? []
  const session = clears.includes("five_hour")
  const other = clears.some((limit) => limit !== "five_hour")
  return { kind: session && !other ? "session" : other && !session ? "weekly" : "full" }
}

/**
 * The account's resets from the usage API's `cedar_ember` block: each grant with resets left, started, not paused and
 * not expired, that Claude takes now or would at a limit (`use_requires_limit`), grouped by kind. `windows` are the
 * reading's, whose scoped caps name what a model's reset refills. A block with none says so (`available: 0`), so a
 * reading that used the last one never keeps an earlier reading's; only a reading without the block says nothing.
 */
export function parseCedarEmber(value: JsonValue | undefined, windows: readonly UsageWindow[], now: number): UsageResetCredits | undefined {
  const block = CedarEmberSchema.safeParse(value)
  if (!block.success) return undefined
  if (!block.data.eligible) return NONE
  const scopes = [...new Set(windows.flatMap((window) => window.scope === undefined ? [] : [window.scope]))]
  const live = (block.data.grants ?? []).flatMap((raw) => {
    const grant = GrantSchema.safeParse(raw)
    if (!grant.success) return []
    const { resets_left, paused, usable_now, use_requires_limit } = grant.data
    const starts = time(grant.data.starts_at)
    const ends = time(grant.data.ends_at)
    if (resets_left === 0 || paused || (starts !== null && starts > now) || (ends !== null && ends <= now)) return []
    // Not usable now for a reason other than waiting for a limit (another grant goes first, it's held back): not offered.
    if (!usable_now && !(use_requires_limit && !block.data.at_limit)) return []
    return [grant.data]
  })
  if (live.length === 0) return NONE
  const byKind = new Map<string, GrantKind & { grants: Grant[] }>()
  for (const grant of live) {
    const kind = grantKind(grant, scopes)
    const key = `${kind.kind}:${kind.scope ?? ""}`
    byKind.set(key, { ...kind, grants: [...byKind.get(key)?.grants ?? [], grant] })
  }
  const options = [...byKind.values()].map(({ kind, scope, grants }): ResetCreditOption => {
    const soonest = [...grants].sort((a, b) => (time(a.ends_at) ?? Infinity) - (time(b.ends_at) ?? Infinity))[0]!
    const words = kind === "model"
      ? { label: `${scope ?? "Model"} reset`, description: `Refills the ${scope ?? "model's own"} limit and gives back what it used of the week. It doesn't reset the whole week.` }
      : KINDS[kind]
    return {
      id: soonest.id,
      kind,
      ...scope !== undefined && { scope },
      ...words,
      available: grants.reduce((sum, grant) => sum + grant.resets_left, 0),
      expiresAt: time(soonest.ends_at),
      ...grants.every((grant) => grant.use_requires_limit) && { atLimitOnly: true as const },
    }
  }).sort((a, b) => ["session", "model", "weekly", "full"].indexOf(a.kind) - ["session", "model", "weekly", "full"].indexOf(b.kind))
  const expiries = options.flatMap((option) => option.expiresAt === null ? [] : [option.expiresAt])
  const cooling = time(block.data.cooldown_until)
  return {
    available: options.reduce((sum, option) => sum + option.available, 0),
    expiresAt: expiries.length ? Math.min(...expiries) : null,
    options,
    ...cooling !== null && cooling > now && { coolingUntil: cooling },
  }
}

/**
 * A claim's `result`, as Claude Code answers each: `reset` spent it; `not_limited`, `already_used` and `ineligible`
 * spent nothing; `cooldown` and `max_other` (another reset going through) are for a minute later; a grant no longer
 * next or known is an out-of-date reading. `unavailable` and `stamp_indeterminate` can't say whether it was spent, so
 * the same request id is sent again (`ClaudeResetUnsettled`).
 */
const RESULTS = {
  reset: "reset",
  not_limited: "nothing-to-reset",
  already_used: "already-used",
  ineligible: "no-credit",
  cooldown: "busy",
  max_other: "busy",
  not_next_grant: "changed",
  unknown_grant: "changed",
  grant_id_required: "changed",
} satisfies Record<string, ResetCreditOutcome>

const ClaimSchema = z.lazy(() => z.object({ result: z.string() }))

/** A claim whose answer can't say whether a reset was spent: try the same attempt again. */
export class ClaudeResetUnsettled extends Error {}

/** A claim the stored sign-in can't make: Claude refreshes its token on its next run. */
export class ClaudeResetSignedOut extends Error {}

/** Claim one reset from `organization`'s account with `token`, keyed by `attempt`. */
export async function claimClaudeReset(token: string, organization: string, grant: string, attempt: string): Promise<ResetCreditOutcome> {
  if (!GRANT_ID.test(grant)) return "changed"
  if (!REQUEST_ID.test(attempt)) throw new Error("This reset's attempt can't be sent to Claude")
  let response: Response
  try {
    response = await hostFetch(`${API}/api/organizations/${encodeURIComponent(organization)}/reset_rate_limits`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        "Content-Type": "application/json",
        "User-Agent": "claude-code/2.1.0",
      },
      body: JSON.stringify({ program: "cedar_ember", grant_id: grant, request_id: attempt }),
      signal: AbortSignal.timeout(25_000),
    })
  } catch (error) {
    throw new ClaudeResetUnsettled(`Claude didn't answer the reset (${error instanceof Error ? error.message : String(error)})`)
  }
  if (response.status === 401 || response.status === 403) throw new ClaudeResetSignedOut("Claude's sign-in has to be refreshed first")
  if (response.status === 429) return "busy"
  if (!response.ok) throw new ClaudeResetUnsettled(`Claude answered the reset with HTTP ${response.status}`)
  const claim = ClaimSchema.safeParse(await response.json().catch(() => null))
  const outcome = claim.success ? Object.entries(RESULTS).find(([result]) => result === claim.data.result)?.[1] : undefined
  if (!outcome) throw new ClaudeResetUnsettled("Claude couldn't confirm the reset yet")
  return outcome
}
