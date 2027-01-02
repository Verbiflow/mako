import { z } from "zod"
import { UsageBindingSchema } from "./account-usage.js"

/** Separate from machine sign-ins. Only the enrollment that owns a set may replace it. */
export function deviceSignInsPath(account: string): string {
  return `/v1/accounts/${encodeURIComponent(account)}/device-sign-ins`
}

const Entry = z.lazy(() => z.strictObject({
  id: z.string().min(1).max(256),
  kind: z.enum(["chain", "key", "native"]),
  account: z.string().regex(/^[a-z0-9][a-z0-9@._+-]{0,159}$/).refine((name) => name !== "default"),
  signIn: z.strictObject({
    harness: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/),
    label: z.string().max(200).nullable(),
    expiresAt: z.iso.datetime().nullable(),
    payload: z.record(z.string(), z.json()),
  }),
}))

// A staged grant cannot rotate until its owner has removed the local refresh token.
// Subsequent publications retain it by id alone. Omitting it withdraws the grant.
const Renewal = z.lazy(() => z.strictObject({
  index: z.int().nonnegative(),
  grant: z.uuid(),
  stage: z.string().min(1).max(16384).optional(),
}))

export const DeviceSignInsWriteSchema = z.lazy(() => z.strictObject({
  expected: z.uuid().nullable(),
  revision: z.uuid(),
  entries: z.array(Entry).max(128),
  renewals: z.array(Renewal).max(128).optional(),
}).refine(({ expected, revision, entries, renewals = [] }) =>
  new Set(renewals.map(row => row.index)).size === renewals.length &&
  new Set(renewals.map(row => row.grant)).size === renewals.length &&
  renewals.every(row => entries[row.index]?.kind === "chain") &&
  expected !== revision && new Set(entries.map(({ account, signIn }) => `${signIn.harness}:${account}`)).size === entries.length,
))
export type DeviceSignInsWrite = z.infer<typeof DeviceSignInsWriteSchema>

/** A missing peers field means the caller already has this revision. An empty array withdraws all imports. */
export const DeviceSignInsReadSchema = z.lazy(() => z.strictObject({
  mine: z.uuid().nullable(),
  revision: z.uuid().nullable(),
  peers: z.array(Entry).optional(),
  /** Aligned to peers only when the caller requests usage provenance. */
  origins: z.array(UsageBindingSchema.nullable()).optional(),
  // Only in response to renewals=1. An older gateway cannot accept grants.
  renewals: z.array(z.strictObject({
    grant: z.uuid(),
    state: z.enum(["staged", "active", "held"]),
    entry: Entry,
  })).optional(),
}))
export type DeviceSignInsRead = z.infer<typeof DeviceSignInsReadSchema>
