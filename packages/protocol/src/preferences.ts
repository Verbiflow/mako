import { z } from "zod"

/**
 * The person's preferences that follow their account (`/v1/preferences`), as against those each device keeps for
 * itself. The account is the one owner: every device reads them from it, a Mac keeps the last it heard so it works
 * offline, and a change made where the account can't be reached is sent once it can.
 *
 * Each key is one preference, and holds its value with when the person made that edit (`at`, the editing device's
 * clock, in milliseconds) and the edit's own ID (`op`). Two devices that edit the same key, one of them offline, are
 * settled by the edit made last: the account keeps a write only if its `(at, op)` is after the one it holds, so the
 * same edit sent twice changes nothing and an older one that arrives late never replaces a newer one. A value of
 * `null` is the preference cleared, back to Mako's default. Values are whatever the key's owner says they are
 * (`PreferenceValues` in the host's contracts); the account keeps them as JSON and never reads them.
 */

/** A preference's name: dotted words (`theme`, `fins.rules`). */
export const PreferenceKeySchema = z.string().regex(/^[a-z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*){0,3}$/).max(64)
export type PreferenceKey = z.infer<typeof PreferenceKeySchema>

/** The most preferences an account keeps, and the most bytes one value's JSON may take. */
export const PREFERENCES_MAX = 64
export const PREFERENCE_VALUE_BYTES = 16 * 1024

/** How many bytes `value` takes as the account keeps it: its JSON, UTF-8. */
export function preferenceValueBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value) ?? "").byteLength
}

/**
 * Why the account wouldn't keep `value` for one preference, in words a person reads, or undefined when it would. Asked
 * where the edit is made, so an oversized value is refused there and never waits to be sent with the rest.
 */
export function preferenceValueProblem(value: unknown): string | undefined {
  const bytes = preferenceValueBytes(value)
  if (bytes <= PREFERENCE_VALUE_BYTES) return undefined
  return `It's ${kilobytes(bytes)} KB, and one setting holds at most ${kilobytes(PREFERENCE_VALUE_BYTES)} KB`
}

const kilobytes = (bytes: number) => Math.ceil((bytes / 1024) * 10) / 10

const BoundedJsonSchema = z.json().refine((value) => preferenceValueProblem(value) === undefined, `A preference's value is at most ${PREFERENCE_VALUE_BYTES} bytes of JSON`)

/** One preference as the account keeps it: its value, when it was edited, and the edit. */
export const PreferenceEntrySchema = z.lazy(() => z.object({
  value: BoundedJsonSchema.nullable(),
  at: z.number().int().nonnegative(),
  op: z.string().min(1).max(64),
}))
export type PreferenceEntry = z.infer<typeof PreferenceEntrySchema>

export const PreferencesSchema = z.lazy(() => z
  .record(PreferenceKeySchema, PreferenceEntrySchema)
  .refine((preferences) => Object.keys(preferences).length <= PREFERENCES_MAX, `At most ${PREFERENCES_MAX} preferences`))
export type Preferences = z.infer<typeof PreferencesSchema>

/** Where they're read and changed: `GET` answers them all, `PATCH` writes those it names and answers them all. */
export const PREFERENCES_PATH = "/v1/preferences"

/**
 * What a cloud machine may write of its person's preferences, on its own credential (`PATCH` on its machine's
 * preferences path, the account answering as `PATCH /v1/preferences` does): the look, which an agent in a cloud Thread
 * changes for the person as one on a Mac does (`appearance_set`). Every other preference a machine reads only; a write
 * that names one is refused whole.
 */
export const MACHINE_PREFERENCES: readonly string[] = ["appearance", "appearance.saved"]

/**
 * `GET /v1/preferences`, and what a `PATCH` answers: every preference the account keeps, and their revision, which each
 * change raises by one. A device keeps the highest revision it heard: an answer or an event older than that changes
 * nothing.
 */
export const PreferencesAnswerSchema = z.lazy(() => z.object({
  preferences: PreferencesSchema,
  revision: z.number().int().nonnegative(),
  /**
   * A `PATCH`'s edits the account refused, each by the name it was sent under, with why: the rest were applied as
   * usual. A reader from before this field drops it unread and keeps the answer.
   */
  rejected: PreferenceRejectionsSchema.optional(),
}))
export type PreferencesAnswer = z.infer<typeof PreferencesAnswerSchema>

/** Refused edits by name, with why; a name the account can't keep is cut to its first 64 characters. */
export const PreferenceRejectionsSchema = z.record(z.string().max(64), z.string().max(200))
  .refine((rejected) => Object.keys(rejected).length <= PREFERENCES_MAX, `At most ${PREFERENCES_MAX} refused edits`)
export type PreferenceRejections = z.infer<typeof PreferenceRejectionsSchema>

/** `PATCH /v1/preferences`: each edit named is kept where it's newer than the account's, the rest left as they are. */
export const PreferenceWritesSchema = z.lazy(() => z.object({ preferences: PreferencesSchema }).strict())
export type PreferenceWrites = z.infer<typeof PreferenceWritesSchema>

/** A `PATCH` body as it arrives: each edit read on its own (`splitPreferenceWrites`), so one bad edit refuses only itself. */
export const PreferenceWritesBodySchema = z.object({
  preferences: z.record(z.string(), z.unknown()).refine((preferences) => Object.keys(preferences).length <= PREFERENCES_MAX, `At most ${PREFERENCES_MAX} preferences`),
}).strict()

/** The edits of a `PATCH` the account can keep, and the rest refused by name with why. */
export interface SplitPreferenceWrites {
  writes: Preferences
  rejected: PreferenceRejections
}

/**
 * The edits in `body` read one by one: each with a preference's name and an entry the account keeps goes in `writes`,
 * each other one in `rejected`, with why. Before this, one value over `PREFERENCE_VALUE_BYTES` refused the whole
 * request, and a device that resends every unsent edit together never got any of them through again.
 */
export function splitPreferenceWrites(body: z.infer<typeof PreferenceWritesBodySchema>): SplitPreferenceWrites {
  const writes: Preferences = {}
  const rejected: PreferenceRejections = {}
  for (const [key, entry] of Object.entries(body.preferences)) {
    if (!PreferenceKeySchema.safeParse(key).success) {
      rejected[key.slice(0, 64)] = "It isn't a preference's name"
      continue
    }
    const parsed = PreferenceEntrySchema.safeParse(entry)
    if (parsed.success) writes[key] = parsed.data
    else rejected[key] = entryProblem(entry)
  }
  return { writes, rejected }
}

/**
 * `writes` split at the account's room: an edit of a preference it holds nothing for is refused once it holds
 * `PREFERENCES_MAX`, and every other edit kept, rather than the whole request refused as it was before.
 */
export function withinPreferenceRoom(held: Preferences, writes: Preferences): SplitPreferenceWrites {
  const kept: Preferences = {}
  const rejected: PreferenceRejections = {}
  let count = Object.keys(held).length
  for (const [key, entry] of Object.entries(writes)) {
    if (!Object.hasOwn(held, key)) {
      if (count >= PREFERENCES_MAX) {
        rejected[key] = `The account keeps at most ${PREFERENCES_MAX} preferences`
        continue
      }
      count++
    }
    kept[key] = entry
  }
  return { writes: kept, rejected }
}

/** Why `entry` isn't one the account keeps, in a person's words. */
function entryProblem(entry: unknown): string {
  const value = typeof entry === "object" && entry !== null && "value" in entry ? entry.value : undefined
  return preferenceValueProblem(value) ?? "It isn't a value, an edit time and an edit ID"
}

/**
 * Whether edit `next` was made after `held`: later by the clock, or at the same moment, by its ID. An edit at 0 is one
 * whose time isn't known (what a device kept before the account kept them, with no record of when it was chosen): it
 * fills a preference the account holds nothing for, and never replaces one it holds, however that was made.
 */
export function laterEdit(next: Pick<PreferenceEntry, "at" | "op">, held: Pick<PreferenceEntry, "at" | "op"> | undefined): boolean {
  if (!held) return true
  if (next.at === 0) return false
  return next.at > held.at || (next.at === held.at && next.op > held.op)
}

/** What `applyPreferenceWrites` makes of the held preferences: all of them after, and those the writes changed. */
export interface AppliedPreferenceWrites {
  preferences: Preferences
  changed: Preferences
}

/**
 * `held` with `writes` applied as the account applies them: each kept only where it's a later edit than the one held.
 * An edit stamped after `now` (a device whose clock runs ahead) is kept at `now`, or just after the edit held when
 * that's later still, so it can't outlast edits the person makes after it elsewhere, while an edit a device stamped just
 * after the one it saw (`at` = the held edit's + 1, its clock behind) still follows it. Answers what changed, which is
 * empty when nothing did.
 */
export function applyPreferenceWrites(held: Preferences, writes: Preferences, now: number): AppliedPreferenceWrites {
  const preferences: Preferences = { ...held }
  const changed: Preferences = {}
  for (const [key, write] of Object.entries(writes)) {
    const entry: PreferenceEntry = { ...write, at: Math.min(write.at, Math.max(now, (preferences[key]?.at ?? 0) + 1)) }
    if (!laterEdit(entry, preferences[key])) continue
    preferences[key] = entry
    changed[key] = entry
  }
  return { preferences, changed }
}
