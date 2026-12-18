import { z } from "zod"
import { ReportedSessionSchema, type ListedSession } from "./thread-listing.js"

/** A separate HTTP resource. Older clients never opt in and a 404 means unsupported. */
export const RETAINED_HISTORY_PATH = "/v1/sessions/retained"
export const RETAINED_BYTES = 96 * 1024
export const RETAINED_PAGES = 4
export const RETAINED_SESSIONS = 128
export const RETAINED_MS = 168 * 60 * 60 * 1000

const Target = ReportedSessionSchema.pick({
  session: true, thread: true, conversation: true, harness: true, nativeId: true,
  generation: true, activityAt: true, changedAt: true, displayRevision: true,
}).extend({ owner: z.uuid(), listedAt: z.iso.datetime() })
export type RetainedTarget = z.infer<typeof Target>

export function retainedTarget(row: ListedSession): RetainedTarget | undefined {
  if (row.runsOn.kind !== "device" || row.move || row.capture || (row.state !== "idle" && row.state !== "failed")) return
  const { session, thread, conversation, harness, nativeId, generation, activityAt, changedAt, displayRevision, listedAt } = row
  return { session, thread, conversation, harness, nativeId, generation, activityAt, changedAt, displayRevision, owner: row.runsOn.deviceId, listedAt }
}

// Only visible messages can carry text. Other entries preserve their position without their contents.
const Line = z.lazy(() => z.discriminatedUnion("type", [
  z.strictObject({ type: z.enum(["user", "text"]), text: z.string().max(RETAINED_BYTES) }),
  z.strictObject({ type: z.literal("omitted") }),
]))
const Page = z.lazy(() => z.strictObject({ start: z.int().nonnegative(), entries: z.array(Line).min(1).max(80) }))
export const RetainedBodySchema = z.lazy(() => z.strictObject({
  target: Target, epoch: z.string().min(1).max(512), revision: z.int().nonnegative(),
  pages: z.array(Page).min(1).max(RETAINED_PAGES),
}).refine(({ target, revision, pages }) =>
  (target.displayRevision === undefined || revision === target.displayRevision) &&
  pages.every((page, i) => !i || page.start + page.entries.length === pages[i - 1]?.start)))
export type RetainedBody = z.infer<typeof RetainedBodySchema>

const Device = z.strictObject({ account: z.string().min(1).max(160), device: z.uuid() })
const Digest = z.string().regex(/^[a-f0-9]{64}$/)
const Receipt = z.strictObject({ session: z.uuid(), listedAt: z.iso.datetime(), digest: Digest, at: z.int().nonnegative() })
export const RetainedRequestSchema = z.lazy(() => z.discriminatedUnion("kind", [
  Device.extend({ kind: z.literal("status") }),
  Device.extend({ kind: z.literal("choose"), previous: z.uuid().nullable(), on: z.boolean() }),
  Device.extend({ kind: z.literal("put"), consent: z.uuid(), previous: Digest.nullable(), body: RetainedBodySchema }),
  Device.extend({ kind: z.literal("get"), target: Target }),
]))
export type RetainedRequest = z.infer<typeof RetainedRequestSchema>
export const RetainedAnswerSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("status"), version: z.uuid().nullable(), on: z.boolean(), held: z.array(Receipt).max(RETAINED_SESSIONS) }),
  Receipt.extend({ kind: z.literal("saved") }),
  z.strictObject({ kind: z.literal("copy"), at: z.int().nonnegative(), digest: Digest, body: RetainedBodySchema }),
  z.strictObject({ kind: z.enum(["unavailable", "changed", "full"]) }),
]))
export type RetainedAnswer = z.infer<typeof RetainedAnswerSchema>
