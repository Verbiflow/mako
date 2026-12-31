import type { LiveAction } from "@/lib/types"
import type { LiveAcpConversation } from "./acp-state"
import { ProjectDraftSchema } from "./project-draft"
import { RecoverySchema } from "./send-recovery"
import { z } from "zod"
import { clientStorageScope } from "@/lib/client-storage-scope"
import { SessionSettingsSchema } from "@mako/sessions/settings"
import { PromptAttachmentSchema } from "@mako/host/contracts/prompt-attachments"
import type { HostArguments } from "@mako/host/contracts/host-call-inputs"

/**
 * A kept start's arguments, as far as the outbox reads them: the harness, the folder and the start's IDs. The host
 * checks the whole call when it's sent again (`host-call-inputs.ts`); reading that table here put every host call's
 * schema, about 94 KB, in what the desk loads before it draws.
 */
const StartArgsRead = z.tuple([z.string(), z.string(), z.looseObject({ conversationId: z.string(), initialRequest: z.looseObject({ id: z.string() }).optional() })])
  .rest(z.unknown())
const StartArgsSchema = z.custom<HostArguments<"mako:live-start">>((value) => StartArgsRead.safeParse(value).success)
const QueuedSchema = z.object({ kind: z.literal("queued"), startId: z.string(), requestId: z.string(),
  text: z.string(), attachments: z.array(PromptAttachmentSchema), tuning: SessionSettingsSchema.optional() })
const CommandSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("prompt"), conversationId: z.string(), requestId: z.string(), destination: z.string().optional(),
    project: z.string().optional(), queueOnly: z.literal(true).optional(), text: z.string(), attachments: z.array(PromptAttachmentSchema), bindingId: z.string().optional(),
    tuning: SessionSettingsSchema.optional() }),
  z.object({ kind: z.literal("start"), args: StartArgsSchema, draftKey: z.string(),
    projectDraft: ProjectDraftSchema.optional(), recovery: RecoverySchema.optional() }),
  QueuedSchema,
  // A message into the running turn, under the composer's request ID (`steerTo`): the steer's action takes that ID.
  z.object({ kind: z.literal("steer"), conversationId: z.string(), requestId: z.string(), destination: z.string().optional(),
    text: z.string(), attachments: z.array(PromptAttachmentSchema) }),
])
const EntrySchema = z.object({ version: z.literal(1), createdAt: z.number(), command: CommandSchema, delivery: z.enum(["ready", "checking"]).optional(), refused: z.literal(true).optional() })
export type OutboxCommand = z.infer<typeof CommandSchema>

// The composer makes one fresh file list per submit, even for text alone. Carry its recovery ID
// through routing to the one call that mints a request, without putting local metadata on a file.
type MessageFiles = readonly z.infer<typeof PromptAttachmentSchema>[]
const composerRequests = new WeakMap<MessageFiles, string>()
export function identifyMessage(files: MessageFiles, id: string): void {
  composerRequests.set(files, id)
}

export function messageRequestId(files: MessageFiles): string {
  return composerRequests.get(files) ?? crypto.randomUUID()
}

/**
 * A steer the host has answered and kept (`steerTo`): its words reached the turn, or may have. One still on its way
 * stays in the outbox until it's answered, and one refused goes on as a message, kept until that is taken.
 */
export function steerTaken(action: LiveAction): boolean {
  return action.state.kind !== "dispatching" && action.state.kind !== "not-accepted"
}

/** The same receipt settles both the transport and any notes in its recovery copy. */
export function hasMessageReceipt(live: Pick<LiveAcpConversation, "requests" | "control" | "history" | "releasedReceipts">, id: string): boolean {
  return Boolean(live.releasedReceipts?.includes(id) || (live.history?.pagedRequests && live.history.earlierRequests.includes(id)) ||
    live.requests?.some(request => request.id === id) ||
    live.control?.transfers.some(entry => entry.input.id === id) ||
    live.control?.actions?.some(action => action.input.id === id && steerTaken(action)))
}

export function durableAttachments(attachments: z.infer<typeof PromptAttachmentSchema>[]) {
  return attachments.map((attachment) => attachment.path ? { ...attachment, data: undefined } : attachment)
}

const known = new Set<string>()
let lastCreatedAt = 0

// One storage entry per command: simultaneous tabs cannot overwrite each other's
// pending messages by saving competing copies of one array. Origins isolate web
// servers; profiles isolate maintainer hosts sharing a development origin.
function prefix(): string {
  const profile = clientStorageScope()
  return `mako.message-outbox.v1.${encodeURIComponent(profile)}.`
}
export function commandId(command: OutboxCommand): string {
  return command.kind !== "start" ? command.requestId : command.args[2].initialRequest?.id ?? command.args[2].conversationId
}
export function saveMessage(command: OutboxCommand): void {
  const key = prefix() + commandId(command)
  const previous = globalThis.localStorage?.getItem(key)
  if (previous) {
    const entry = EntrySchema.parse(JSON.parse(previous))
    // A message waiting for its conversation to start, or a steer with no turn left to steer, goes on as the prompt
    // of the same ID and words.
    if ((entry.command.kind === "queued" || entry.command.kind === "steer") && command.kind === "prompt" &&
        entry.command.requestId === command.requestId && entry.command.text === command.text &&
        JSON.stringify(entry.command.attachments) === JSON.stringify(command.attachments) &&
        (entry.command.kind === "steer" ? entry.command.destination === command.destination : JSON.stringify(entry.command.tuning) === JSON.stringify(command.tuning))) {
      globalThis.localStorage.setItem(key, JSON.stringify({ ...entry, delivery: "ready", command: CommandSchema.parse(command) }))
      known.add(commandId(command))
      return
    }
    if (JSON.stringify(entry.command) !== JSON.stringify(CommandSchema.parse(command)))
      throw new Error("A pending message already uses this request ID")
    known.add(commandId(command))
    return
  }
  if (!globalThis.localStorage) throw new Error("Message storage is unavailable. Your draft has not been sent.")
  // Storage enumerates keys in arbitrary order, even when the desk queued several messages in one tick.
  lastCreatedAt = Math.max(Date.now(), lastCreatedAt + 1)
  globalThis.localStorage.setItem(key, JSON.stringify({ version: 1, createdAt: lastCreatedAt, delivery: "ready", command: CommandSchema.parse(command) }))
  known.add(commandId(command))
}
/** A crash after handing a message to the bridge is indistinguishable from a lost reply. Write the fence
 * first. Older outboxes have no proof a message was never sent, so those check their receipts too. */
function stored(id: string) {
  const value = globalThis.localStorage?.getItem(prefix() + id)
  return value ? EntrySchema.parse(JSON.parse(value)) : undefined
}

export function deliveryState(id: string): "checking" | "ready" | "refused" | undefined {
  const entry = stored(id)
  if (entry) return entry.refused ? "refused" : entry.delivery ?? "checking"
}

export async function beginDelivery(id: string): Promise<boolean> {
  const key = prefix() + id
  const begin = () => {
    const entry = stored(id)
    if (entry?.delivery !== "ready") return false
    globalThis.localStorage.setItem(key, JSON.stringify({ ...entry, delivery: "checking" }))
    return true
  }
  // Two desks may observe the same storage event. Hold the origin lock only for the read and write.
  return globalThis.navigator?.locks ? navigator.locks.request(key, begin) : begin()
}

/** A temporary refusal releases the same command. An explicit hold leaves it fenced even for older desks. */
export function refusedDelivery(id: string, kind: OutboxCommand["kind"], held = false): void {
  const entry = stored(id)
  if (entry?.command.kind === kind) globalThis.localStorage.setItem(prefix() + id,
    JSON.stringify({ ...entry, delivery: held ? "checking" : "ready", refused: held || undefined }))
}

/** Only an explicit Send now can change where a definitively unsent message goes. */
export function retryRefusedDelivery(id: string, queueOnly: boolean): void {
  const entry = stored(id)
  if (!entry?.refused) return
  if (entry.command.kind === "prompt") entry.command.queueOnly = queueOnly || undefined
  globalThis.localStorage.setItem(prefix() + id, JSON.stringify({ ...entry, delivery: "ready", refused: undefined }))
}

export function startRecovery(id: string) {
  const command = stored(id)?.command
  return command?.kind === "start" ? command.recovery : undefined
}

export function settleMessage(id: string, receiptOnly = false): void {
  if (!known.has(id)) return
  // A failed removal leaves the command in receipt-only recovery.
  try {
    if (receiptOnly) {
      const entry = EntrySchema.parse(JSON.parse(globalThis.localStorage?.getItem(prefix() + id) ?? "null"))
      if (entry.command.kind !== "prompt" && entry.command.kind !== "steer") return
    }
    globalThis.localStorage?.removeItem(prefix() + id)
    known.delete(id)
  } catch { /* Retry receipt cleanup after reopening. */ }
}
export function pendingMessages(): OutboxCommand[] {
  const storage = globalThis.localStorage
  if (!storage) return []
  const entries: z.infer<typeof EntrySchema>[] = []
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index)
    if (!key?.startsWith(prefix())) continue
    let value: unknown
    try { value = JSON.parse(storage.getItem(key) ?? "null") } catch { continue }
    const entry = EntrySchema.safeParse(value)
    if (entry.success) { entries.push(entry.data); known.add(commandId(entry.data.command)) }
  }
  return entries.sort((a, b) => a.createdAt - b.createdAt).map((entry) => entry.command)
}

/** Storage events are delivered to other tabs, so a surviving client can recover. */
export function watchPendingMessages(recover: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const changed = (event: StorageEvent) => {
    if (!event.newValue || !event.key?.startsWith(prefix())) return
    if (timer) return
    timer = setTimeout(() => { timer = undefined; recover() }, 100)
  }
  window.addEventListener("storage", changed)
  return () => { clearTimeout(timer); window.removeEventListener("storage", changed) }
}
