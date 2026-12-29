import { z } from "zod"
import { ProjectKeySchema } from "./account-rules.js"
import { GenerationSchema, ThreadIdSchema } from "./ids.js"

const placement = { thread: z.uuid(), session: z.uuid(), generation: GenerationSchema }

/** The cloud Thread that hosts a Session and the Thread in that Session have distinct IDs. */
export const MachineContactSchema = z.lazy(() => z.strictObject({
  account: z.uuid(),
  project: ProjectKeySchema,
  enrollment: z.uuid(),
  desktop: z.strictObject({ ...placement, device: z.uuid() }),
  cloud: z.strictObject({
    ...placement, host: ThreadIdSchema, machine: z.string().regex(/^m-[0-9a-f]{16}$/),
    runtimeGeneration: GenerationSchema, assignment: GenerationSchema,
  }),
  sender: z.enum(["desktop", "cloud"]),
  expires: z.number().int().positive(),
}))
export type MachineContact = z.infer<typeof MachineContactSchema>

const line = z.string().min(1).refine(value => value === value.trim() && !value.includes("\0"))
const message = z.lazy(() => z.strictObject({
  to: z.uuid(), topic: line.max(512), kind: z.enum(["progress", "blocker", "evidence", "resolved"]), text: line.max(16_384), clientKey: line.max(256),
}))
const receipt = z.lazy(() => z.union([
  z.enum(["access", "stored", "conflict", "replay", "coalesced", "full", "too_large", "unknown"]),
  z.string().regex(/^retired:[0-9a-f]{32}$/),
]))
const ticket = z.uuid()

/** A ticket belongs to one live receive call. Neither a ticket nor a placement grants contact. */
export const MachinePeerAskSchema = z.lazy(() => z.strictObject({
  contact: MachineContactSchema,
  action: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("listen") }),
    z.strictObject({ kind: z.literal("probe") }),
    z.strictObject({ kind: z.literal("take"), ticket }),
    z.strictObject({ kind: z.literal("send"), ticket, message }),
    z.strictObject({ kind: z.literal("receipt"), ticket, result: receipt }),
  ]),
}))
export type MachinePeerAsk = z.infer<typeof MachinePeerAskSchema>
export const MachinePeerReplySchema = z.lazy(() => z.union([
  z.strictObject({ ticket, message }), z.strictObject({ ticket }), receipt, z.literal("idle"),
]))
export type MachinePeerReply = z.infer<typeof MachinePeerReplySchema>
export function machinePeerPath(contact: MachineContact, side: "desktop" | "cloud") {
  const route = side === "desktop" ? "accounts/" + contact.account : "machines/" + contact.cloud.machine
  return "/v1/" + route + "/project-peer"
}
