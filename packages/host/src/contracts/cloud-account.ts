import { z } from "zod"
import { QuietWhySchema } from "@mako/protocol/thread-listing"
import { WakeFactsSchema } from "@mako/protocol/wake-facts"

/**
 * This Mac's Mako account: who it is signed in as, and its live connection to
 * the cloud. The host answers with public account facts and never the device
 * credential or a connection token.
 */
export const CloudDeviceKindSchema = z.enum(["desktop", "runtime", "cli", "browser"])

export const CloudDeviceSchema = z.lazy(() => z.object({
  id: z.string(),
  kind: CloudDeviceKindSchema,
  name: z.string(),
  platform: z.string(),
  appVersion: z.string().nullable(),
  enrolledBy: z.enum(["browser", "device-code"]),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  /** Where it joined the account from, as the cloud read its address: never the address. Absent from older clouds. */
  enrolledFrom: z.object({ city: z.string().nullable(), region: z.string().nullable(), country: z.string().nullable() }).nullish(),
  /**
   * Its runtime link as the account holds it now: up, or down since `at` (`quiet` once the account said so). Absent
   * from older clouds, and for a device whose link the account hasn't heard of; then `lastSeenAt` is all there is.
   * `threads`: on a machine of the person's that runs cloud Threads in its slots, whether they have that on, as said on
   * the link it's on now (Settings › Devices' "Run cloud Threads here"); absent where it runs none. `why`: on a link
   * that's down, why its device said it went (`going-quiet`: asleep, Mako quit, signed out); none when it said nothing.
   */
  link: z.object({ up: z.boolean(), at: z.string(), quiet: z.boolean(), threads: z.enum(["on", "off"]).optional().catch(undefined), why: QuietWhySchema }).optional().catch(undefined),
  /**
   * How it could be woken from another of the account's devices, as it last said while awake (`@mako/protocol/wake`):
   * a capability of the device, whatever its kind. Absent from older clouds, and for a device that never said.
   */
  wake: WakeFactsSchema.nullish().catch(undefined),
  /**
   * "Accept API runs" on a device that runs Mako's host (a Mac, a machine of the person's own): whether runs the
   * public run API starts may go there, for a key that names it. Off by default. Absent from older clouds, and for a
   * device that runs no host.
   */
  apiRuns: z.boolean().optional().catch(undefined),
}))
export type CloudDevice = z.infer<typeof CloudDeviceSchema>

/** Where a request came from, as the cloud read its address: never the address. */
const CloudPlaceSchema = z.lazy(() => z.object({ city: z.string().nullable(), region: z.string().nullable(), country: z.string().nullable() }))

/**
 * A browser signed in to the account on the cloud's pages, where it can connect new devices: how and where it signed
 * in, and when and where it was last used. `browser` and `os` are named by the cloud ("Chrome", "macOS"), null when it
 * couldn't tell.
 */
export const CloudBrowserSessionSchema = z.lazy(() => z.object({
  id: z.string(),
  method: z.enum(["github", "google", "local"]).nullable().catch(null),
  browser: z.string().nullable(),
  os: z.string().nullable(),
  signedInAt: z.string(),
  signedInFrom: CloudPlaceSchema.nullable(),
  lastSeenAt: z.string(),
  lastSeenFrom: CloudPlaceSchema.nullable(),
  expiresAt: z.string(),
}))
export type CloudBrowserSession = z.infer<typeof CloudBrowserSessionSchema>

/**
 * `signedInWith` is how the person last signed in, and `githubId` GitHub's numeric ID for them when a GitHub identity
 * is linked. Both are missing from accounts kept before the cloud sent them, and a method this build doesn't know
 * reads as none, so neither ever signs the Mac out.
 */
export const CloudPersonSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  image: z.string().nullable(),
  signedInWith: z.enum(["github", "google", "local"]).nullish().catch(null),
  githubId: z.string().regex(/^\d{1,20}$/).nullish().catch(null),
  entitlements: z.array(z.string()),
})
export type CloudPerson = z.infer<typeof CloudPersonSchema>

/** Why this Mac is signed out, when something other than the person did it. */
export const CloudSignedOutNoticeSchema = z.lazy(() => z.object({
  /** `reused`: the cloud saw this Mac's sign-in used from somewhere else, and signed it out to keep the account safe. */
  kind: z.enum(["removed", "reused", "timed-out", "failed"]),
  message: z.string(),
}))
export type CloudSignedOutNotice = z.infer<typeof CloudSignedOutNoticeSchema>

export const CloudAccountStateSchema = z.lazy(() => z.discriminatedUnion("status", [
  /** No cloud is configured for this build, or this host may not reach it. */
  z.object({ status: z.literal("unavailable"), message: z.string() }),
  /**
   * `finishing`: this Mac signed out, but the cloud hasn't heard yet (it was unreachable). Its credential is kept,
   * sealed, only to remove this device there, and the host keeps asking until it has.
   */
  z.object({ status: z.literal("signed-out"), notice: CloudSignedOutNoticeSchema.optional(), finishing: z.literal(true).optional() }),
  /**
   * The browser is open at `url`; the host finishes by itself when it returns. `code`: a device with no browser of its
   * own signs in with a code (RFC 8628) that its person confirms at `url` on another device.
   */
  z.object({ status: z.literal("signing-in"), url: z.string(), startedAt: z.string(), code: z.string().optional() }),
  z.object({
    status: z.literal("signed-in"),
    account: CloudPersonSchema,
    device: CloudDeviceSchema,
    connection: z.enum(["connecting", "connected", "offline"]),
    /**
     * The runtime's link (`d-<device>`), by which the account's other devices reach this one: `off` while the account
     * doesn't include it or this host serves none. Absent from older hosts.
     */
    runtime: z.enum(["connecting", "connected", "offline", "off"]).optional(),
    /** False when the system keychain was unavailable: the sign-in lasts until Mako quits. */
    /** Where the sign-in is kept: the keychain, or memory until Mako quits (no keychain, or a fixture desk that writes nothing). */
    kept: z.enum(["keychain", "memory", "fixture"]),
  }),
]))
export type CloudAccountState = z.infer<typeof CloudAccountStateSchema>

export const CloudAccountSchema = z.lazy(() => z.object({
  /** The cloud's address as people read it, such as `cloud.example.com` or `127.0.0.1:8787`. */
  cloud: z.string().nullable(),
  state: CloudAccountStateSchema,
}))
export type CloudAccount = z.infer<typeof CloudAccountSchema>
