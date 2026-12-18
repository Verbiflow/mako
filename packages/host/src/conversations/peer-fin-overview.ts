import { createHash } from "node:crypto"
import { z } from "zod"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { maskWritten } from "../base/written-mask.js"
import { NATIVE_AGENT_LIMIT } from "../contracts/native-agents.js"

// Even after a restart an overflow entry can say only its name and standing. A lookup never supplies
// this evidence. Only a complete parent page can bind these entries to the same compact roster.
const standing = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("idle") }),
  z.object({ kind: z.literal("working") }),
  z.object({ kind: z.literal("starting"), step: z.enum(["placing", "preparing", "booting", "launching"]) }),
  z.object({ kind: z.literal("blocked"), on: z.enum(["lead", "person", "approval"]) }),
  z.object({ kind: z.literal("ended"), outcome: z.enum(["done", "failed", "stopped"]), unfinished: z.literal(true).optional() }),
]))
export const FinStanding = z.lazy(() => z.object({ name: z.string().min(1).max(200), state: standing }))
export const OverflowProof = z.lazy(() => z.object({
  scope: z.string().length(64).optional(), listing: z.string().length(64).optional(), compact: z.string().length(64), total: z.int().positive().max(NATIVE_AGENT_LIMIT), display: FinStanding.optional(),
}))

// Older owners can prove the route even when they have no name or no standing to display.
export const FinDisplay = z.lazy(() => z.object({ child: z.object({ name: z.string().max(512), state: standing }) })
  .transform(({ child }) => {
    const name = maskWritten(child.name).trim().slice(0, 200)
    if (name) return { name, state: child.state }
  }).catch(undefined))

const fingerprints = new WeakMap<ListedSession, string>()

/** A device may replace a member without advancing the listing clock. */
export function compactRoster(row: ListedSession): string {
  let fingerprint = fingerprints.get(row)
  if (!fingerprint) {
    fingerprint = createHash("sha256").update(JSON.stringify(row.fins?.map(fin => [fin.thread, fin.harness, fin.startedAt]))).digest("hex")
    fingerprints.set(row, fingerprint)
  }
  return fingerprint
}

const scopes = new WeakMap<ListedSession, string>()

/** Only for keeping inaccessible copies. A parent transcript revision says nothing about
 * its Fins. A complete owner roster must still confirm each one against the new listing. */
export function overflowScope(row: ListedSession): string {
  let scope = scopes.get(row)
  if (!scope) {
    scope = listingFingerprint({ ...row, displayRevision: undefined })
    scopes.set(row, scope)
  }
  return scope
}

const listings = new WeakMap<ListedSession, string>()

/** Active routes stay bound to the exact listing and separately to its publication time. */
export function listingFingerprint(row: ListedSession): string {
  let fingerprint = listings.get(row)
  if (!fingerprint) {
    fingerprint = createHash("sha256").update(JSON.stringify({ ...row, listedAt: undefined })).digest("hex")
    listings.set(row, fingerprint)
  }
  return fingerprint
}
