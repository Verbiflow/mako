import { z } from "zod"
import type { JsonValue } from "./json.js"

/** A harness's id, as its definition names it; one whose adapter can export its sign-in can hand it to cloud machines. */
export const CloudSignInHarnessSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/)
export type CloudSignInHarness = z.infer<typeof CloudSignInHarnessSchema>
/** More harnesses than Mako has: a machine is never given more sign-ins than this. */
export const CLOUD_SIGN_IN_MAX_HARNESSES = 32

/** Big enough for any harness's credential file; a payload over it is refused, never cut. */
const CLOUD_SIGN_IN_MAX_BYTES = 64 * 1024

/**
 * One harness's sign-in as a cloud machine is given it: read from the Mac's
 * native store by that harness's adapter, and written back by the same
 * adapter on the machine. Mako Cloud stores and forwards it without reading
 * `payload`.
 *
 * A machine never holds a refresh token: a harness that rotates its sign-in
 * and refreshed there would sign out every other holder. For those harnesses
 * the cloud keeps the whole pair (`CloudSharedChainSchema`) and is its one
 * refresher; machines get the access alone.
 */
export const CloudSignInSchema = z.lazy(() => z
  .object({
    harness: CloudSignInHarnessSchema,
    /** Who it signs in as, for Settings: an email or account name, never a secret. */
    label: z.string().max(200).nullable(),
    /** When the access it carries lapses unless the Mac sends a fresh one; `null` for a key that doesn't. */
    expiresAt: z.iso.datetime().nullable(),
    /** The adapter's own shape of the credential, refresh token withheld. */
    payload: z.record(z.string(), z.json()),
    /**
     * The version of the harness a device of the account runs: accepted from an older cloud, read by nothing. A
     * machine runs Mako's own pinned builds (`PinnedBuilds`); a device never sends it with a sign-in.
     */
    version: z.string().min(1).max(64).nullable().optional(),
  })
  .strict()
  .refine((signIn) => new TextEncoder().encode(JSON.stringify(signIn.payload)).length <= CLOUD_SIGN_IN_MAX_BYTES, {
    message: `A sign-in is at most ${CLOUD_SIGN_IN_MAX_BYTES} bytes`,
  }))
export type CloudSignIn = z.infer<typeof CloudSignInSchema>
/** A whole sign-in, refresh token included, for Mako Cloud to keep: who it is, and the harness's own shape of it. */
export type CloudSignInChain = Pick<CloudSignIn, "label" | "payload">

/**
 * A device's name for one of its accounts of a harness (`personal`, `work`, `key.<uuid>`): what a Thread is pinned to,
 * and what its machine asks Mako Cloud for. Never an email.
 */
const CloudAccountNameSchema = z.string().regex(/^[a-z0-9][a-z0-9@._+-]{0,159}$/)

/** An account a machine's Thread is pinned to, as the machine asks for it and Mako Cloud tells devices. */
export const CloudWantedAccountSchema = z.lazy(() => z.object({ harness: CloudSignInHarnessSchema, account: CloudAccountNameSchema }))
export type CloudWantedAccount = z.infer<typeof CloudWantedAccountSchema>

/**
 * What a machine is given of an account its Thread is pinned to (protocol 14): the account's sign-in by name, which it
 * runs that harness on instead of the account's one per harness; or that no device sent it yet, and whether any of
 * the account's devices is there to (`away`: none is).
 */
export const CloudAccountSignInSchema = z.lazy(() => z.union([
  z.object({ harness: CloudSignInHarnessSchema, account: CloudAccountNameSchema, label: z.string().max(200).nullable(), expiresAt: z.iso.datetime().nullable(), payload: z.record(z.string(), z.json()) }).strict(),
  z.object({ harness: CloudSignInHarnessSchema, account: CloudAccountNameSchema, missing: z.literal(true), away: z.boolean() }).strict(),
]))
export type CloudAccountSignIn = z.infer<typeof CloudAccountSignInSchema>

/** One of this account's devices' account sign-ins as Mako Cloud lists it: never its value. */
export const CloudAccountListingSchema = z.lazy(() => z.object({
  harness: CloudSignInHarnessSchema,
  account: CloudAccountNameSchema,
  label: z.string().nullable(),
  expiresAt: z.string().nullable(),
  savedAt: z.string(),
  mine: z.boolean(),
}))
export type CloudAccountListing = z.infer<typeof CloudAccountListingSchema>

/** A sign-in as Mako Cloud lists it, for Settings: never its value. */
export const CloudSignInListingSchema = z.lazy(() => z.object({
  harness: CloudSignInHarnessSchema,
  label: z.string().nullable(),
  expiresAt: z.string().nullable(),
  /** When it was last sent. */
  savedAt: z.string(),
  /** Sent by the device asking; another of the account's Macs may have sent the rest. */
  mine: z.boolean(),
}))
export type CloudSignInListing = z.infer<typeof CloudSignInListingSchema>

/**
 * A sign-in Mako Cloud keeps and refreshes, so it lasts while every Mac sleeps: `shared` is a Mac's own, seeded once
 * and mirrored back to it after every refresh; `own` was signed in once more for the cloud alone. `retrying` still
 * serves machines; `needs-reconnect` is a refresh token the provider refused, signed in again on the Mac.
 */
export const CloudKeptSignInSchema = z.lazy(() => z.object({
  harness: CloudSignInHarnessSchema,
  label: z.string().nullable(),
  state: z.enum(["connected", "refreshing", "retrying", "needs-reconnect"]),
  expiresAt: z.string().nullable(),
  connectedAt: z.string(),
  refreshedAt: z.string().nullable(),
  problem: z.object({ reason: z.enum(["revoked", "interrupted", "unavailable"]), detail: z.string(), at: z.string() }).nullable(),
  /** The refresh token in use, by the first 8 characters of its SHA-256: compared, never a value. */
  token: z.string().optional(),
  source: z.enum(["shared", "own"]).optional(),
  /** Shared from the device asking. */
  mine: z.boolean().optional(),
  /**
   * Why the cloud last refreshed it: on its schedule while this Mac was there, as this Mac came back to a refresh
   * held for it, for cloud Threads while it was away, by an operator, or because it was lapsing when shared. A reason
   * a newer cloud gives that this build doesn't know reads as none.
   */
  refreshedBecause: z.enum(["schedule", "returned", "machines", "operator", "lapsing", "device-removed"]).nullable().optional().catch(undefined),
  /** Since when that refresh had waited for this Mac to come back. */
  waitedFrom: z.string().nullable().optional(),
  /** A refresh that came due waits for its Mac to come back, since then. */
  waitingSince: z.string().nullable().optional(),
  /** Its refresh is due and waits for this Mac to ask for it, holding its harness's own refresh lock. */
  refreshDue: z.boolean().optional(),
}))
export type CloudKeptSignIn = z.infer<typeof CloudKeptSignInSchema>

/** The whole pair of a sign-in this Mac shares, as the cloud last refreshed it, for its harness to run on here. */
export const CloudSharedChainSchema = z.lazy(() => z.object({
  harness: CloudSignInHarnessSchema,
  label: z.string().nullable(),
  token: z.string(),
  expiresAt: z.string().nullable(),
  payload: z.record(z.string(), z.json()),
}))
export type CloudSharedChain = z.infer<typeof CloudSharedChainSchema>

/** What sharing a sign-in did: the cloud took it (`seeded`, `adopted`), had it (`current`), or has a newer one (`stale`). */
export const CloudShareOutcomeSchema = z.lazy(() => z.object({
  outcome: z.enum(["seeded", "adopted", "current", "stale"]),
  signIn: CloudKeptSignInSchema,
}))
export type CloudShareOutcome = z.infer<typeof CloudShareOutcomeSchema>

/**
 * A key the account gives this Mac to keep (`POST …/sign-ins/:harness/take`): a key account's key, kept as a key
 * account here, or a harness's own key that doesn't rotate (Cursor's API key, Devin's credentials file), which its
 * adapter writes where the harness reads it (`CloudSignInCapability.adopt`).
 */
export type TakenKey = { kind: "saved"; key: string } | { kind: "native"; payload: Record<string, JsonValue> }

/** One harness's row in Settings: what this Mac reads, and what it last sent. */
export type CloudSignInRow = {
  harness: CloudSignInHarness
  /**
   * `sent`: Mako Cloud has what this Mac reads now. `signed-out`: nothing to send, and nothing is left there.
   * `offered`: signed out here by the person, while the account keeps a sign-in another device shares, which this Mac
   * takes when asked (`kept` says whose).
   */
  status: "sent" | "signed-out" | "failed" | "waiting" | "offered"
  label: string | null
  expiresAt: string | null
  sentAt?: string
  /**
   * When another device shared the sign-in Mako Cloud runs on for this harness: newer than the one here, so it stays.
   * This device sends its own again once its sign-in changes.
   */
  elsewhere?: string
  /** Why it failed, in words for people. */
  problem?: string
  /** Signed out for the cloud only: the sign-in this Mac has stays here, said in words for people, and what goes instead. */
  note?: string
  /** This harness's sign-in rotates, so it's one sign-in for this Mac and the cloud, which refreshes it for both. */
  rotates?: boolean
  /** The sign-in Mako Cloud keeps for it, which machines run with instead of this Mac's. */
  kept?: CloudKeptSignIn
  /** When this Mac's own sign-in and the one Mako Cloud refreshes for it were last the same, for a shared one. */
  inStepAt?: string
}

/** Whether this Mac shares its sign-ins with Mako Cloud, and how each harness stands. */
export type CloudSignInsState = {
  /** Settings echoes this enrollment when approving device sharing. */
  enrollment?: string
  deviceSharing?: boolean
  offlineRenewals?: { harness: string; account: string; approval: string; enabled: boolean; reconnect: boolean; pending?: "enable" | "disable" }[]
  /** The person's choice, kept on this Mac. */
  sharing: boolean
  /** Why nothing is sent while sharing is on. */
  blocked?: "signed-out" | "no-cloud"
  /** When this Mac last read every harness. */
  checkedAt?: string
  harnesses: CloudSignInRow[]
}

/** What became of one harness's sign-in on a machine, for the agent's state page. Never a secret. */
export type CloudSignInInstall =
  | { harness: CloudSignInHarness; status: "installed"; at: string; expiresAt: string | null }
  | { harness: CloudSignInHarness; status: "failed"; at: string; reason: string }
  /** No longer in the account's set: signed out on the device that sent it, or no longer shared. */
  | { harness: CloudSignInHarness; status: "removed"; at: string }
