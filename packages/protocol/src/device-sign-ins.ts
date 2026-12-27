import { z } from "zod"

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

export const DeviceSignInsWriteSchema = z.lazy(() => z.strictObject({
  expected: z.uuid().nullable(),
  revision: z.uuid(),
  entries: z.array(Entry).max(128),
}).refine(({ expected, revision, entries }) =>
  expected !== revision && new Set(entries.map(({ account, signIn }) => `${signIn.harness}:${account}`)).size === entries.length,
))
export type DeviceSignInsWrite = z.infer<typeof DeviceSignInsWriteSchema>

/** A missing peers field means the caller already has this revision. An empty array withdraws all imports. */
export const DeviceSignInsReadSchema = z.lazy(() => z.strictObject({
  mine: z.uuid().nullable(),
  revision: z.uuid().nullable(),
  peers: z.array(Entry).optional(),
}))
export type DeviceSignInsRead = z.infer<typeof DeviceSignInsReadSchema>
