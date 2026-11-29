import { z } from "zod"

/**
 * Landing on a base branch one at a time across the person's account (`pull_request_merge`): two Threads merging into
 * the same base back to back each merge a branch that was green against a base that no longer exists, wherever each
 * runs. The account holds one lease per repository and base (`landLeaseKey`), and a host takes its turn there before it
 * merges (`LAND_LEASE_PATH` on a device's sign-in, `machineLandLeasePath` on a machine's credential; link version 37,
 * `APEX_CLOUD_CONTROL_LINK_VERSION`). A host whose account has no path for it, or that isn't signed in, keeps the
 * lease on its own, as before.
 *
 * The lease is held by the Thread merging (`holder.id`, its conversation), for one merge, for `LAND_HOLD_MS` from its
 * last take: the holder takes it again (`LAND_RENEW_MS`) while its merge is under way. One not taken again within its
 * hold (a host stopped mid-merge, a machine lost) is taken back by the next lander, and its holder hears it lost on
 * its next take. The last land on a base is kept beside it (`landed`), so the next lander, on any device, brings it in
 * before it merges.
 */

/** Where a device's host takes and lets go of its turn at a base, on the device's own sign-in. */
export const LAND_LEASE_PATH = "/v1/land/lease"

/** Where a cloud machine's host does, on the machine's credential. */
export function machineLandLeasePath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/land`
}

/** The longest one take holds a base: past it without another take, the next lander takes the lease back. */
export const LAND_HOLD_MS = 15 * 60_000
/** How often a holder takes its lease again while its merge is under way. */
export const LAND_RENEW_MS = 5 * 60_000

/** The lease's key: one base of one repository, as `owner/name#base`, the repository in lower case. */
export function landLeaseKey(repository: string, base: string): string {
  return `${repository.toLowerCase()}#${base}`
}

const Key = z.string().min(3).max(400)
const Label = z.string().min(1).max(200)
const Pull = z.number().int().positive()

/** The Thread merging, as a waiting lander reads it: its conversation, its name, and the pull request it lands. */
export const LandHolderAskSchema = z.lazy(() => z.object({ id: z.string().min(1).max(200), label: Label, pull: Pull }).strict())
export type LandHolderAsk = z.infer<typeof LandHolderAskSchema>

/** A land that happened: by whom, which pull request, and the base's commit right after, as its lander fetched it. */
const Commit = z.string().regex(/^[0-9a-f]{40,64}$/)
export const LandedSchema = z.lazy(() => z.object({ id: z.string().min(1).max(200), label: Label, pull: Pull, commit: Commit.optional(), at: z.number().int().nonnegative() }).strict())
export type LandedOnBase = z.infer<typeof LandedSchema>

/**
 * An ask of the lease: `take` it (again, to keep it), or `release` it once the merge ended, with the land when it
 * merged. A take by the holder renews it; a release by anyone else changes nothing, and a land is kept whoever says it.
 */
export const LandLeaseAskSchema = z.lazy(() => z.discriminatedUnion("ask", [
  z.object({ ask: z.literal("take"), key: Key, holder: LandHolderAskSchema }).strict(),
  z.object({ ask: z.literal("release"), key: Key, id: z.string().min(1).max(200), landed: z.object({ label: Label, pull: Pull, commit: Commit.optional() }).strict().optional() }).strict(),
]))
export type LandLeaseAsk = z.infer<typeof LandLeaseAskSchema>

/** Who holds a base, as the waiting lander reads it. */
export const LandHolderSchema = z.lazy(() => z.object({ id: z.string().min(1).max(200), label: Label, pull: Pull, since: z.number().int().nonnegative() }).strict())
export type LandHolder = z.infer<typeof LandHolderSchema>

/**
 * The account's answer: the lease is the asker's (`held`, until when, and since when it held it), or someone else's
 * (`by`); either way with the base's last land, when there was one. A release is `released`.
 */
export const LandLeaseAnswerSchema = z.lazy(() => z.union([
  z.object({ held: z.literal(true), since: z.number().int().nonnegative(), until: z.number().int().nonnegative(), landed: LandedSchema.optional() }).strict(),
  z.object({ held: z.literal(false), by: LandHolderSchema, landed: LandedSchema.optional() }).strict(),
  z.object({ released: z.literal(true) }).strict(),
]))
export type LandLeaseAnswer = z.infer<typeof LandLeaseAnswerSchema>

/** What the account keeps for one base. */
export type KeptLandLease = { holder?: LandHolder & { until: number }; landed?: LandedOnBase }

/** What the account keeps for a base after an ask, nothing when nothing is left, and what it answers. */
export interface LandLeaseDecision {
  kept: KeptLandLease | undefined
  answer: LandLeaseAnswer
}

/**
 * What the account does with an ask, from what it keeps for that base (`kept`) at `now`: what it keeps after, and its
 * answer. A holder past its `until` holds nothing. Kept as nothing at all when neither a holder nor a land is left.
 */
export function decideLandLease(kept: KeptLandLease | undefined, ask: LandLeaseAsk, now: number): LandLeaseDecision {
  const standing = kept?.holder && kept.holder.until > now ? kept.holder : undefined
  const landed = kept?.landed
  if (ask.ask === "take") {
    if (standing && standing.id !== ask.holder.id) {
      const by = { id: standing.id, label: standing.label, pull: standing.pull, since: standing.since }
      return { kept, answer: { held: false, by, ...(landed && { landed }) } }
    }
    const since = standing?.id === ask.holder.id ? standing.since : now
    const holder = { ...ask.holder, since, until: now + LAND_HOLD_MS }
    return { kept: { holder, ...(landed && { landed }) }, answer: { held: true, since, until: holder.until, ...(landed && { landed }) } }
  }
  const holder = standing && standing.id !== ask.id ? standing : undefined
  const after = ask.landed ? { ...ask.landed, id: ask.id, at: now } : landed
  const next = holder || after ? { ...(holder && { holder }), ...(after && { landed: after }) } : undefined
  return { kept: next, answer: { released: true } }
}
