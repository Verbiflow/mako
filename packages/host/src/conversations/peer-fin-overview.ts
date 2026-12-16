import { createHash } from "node:crypto"
import { z } from "zod"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { maskWritten } from "../base/written-mask.js"
import { ChildStateSchema, NATIVE_AGENT_LIMIT } from "../contracts/native-agents.js"

// Even after a restart an overflow entry can say only its name and standing. A lookup never supplies
// this evidence. Only a complete parent page can bind these entries to the same compact roster.
const standing = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("idle") }),
  z.object({ kind: z.literal("working") }),
  z.object({ kind: z.literal("starting"), step: z.enum(["placing", "preparing", "booting", "launching"]) }),
  z.object({ kind: z.literal("blocked"), on: z.enum(["lead", "person", "approval"]) }),
  z.object({ kind: z.literal("ended"), outcome: z.enum(["done", "failed", "stopped"]), unfinished: z.literal(true).optional() }),
])
const display = z.object({ name: z.string().min(1).max(200), state: standing })
export const OverflowProof = z.object({
  compact: z.string().length(64), total: z.int().positive().max(NATIVE_AGENT_LIMIT), display: display.optional(),
})

const source = z.lazy(() => z.object({ child: z.object({ name: z.string().max(512), state: ChildStateSchema }) }))

export function finDisplay(value: unknown): z.infer<typeof display> | undefined {
  const child = source.safeParse(value).data?.child
  if (!child) return
  return display.safeParse({ name: maskWritten(child.name).trim().slice(0, 200), state: child.state }).data
}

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
