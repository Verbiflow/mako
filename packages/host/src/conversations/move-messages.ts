import { z } from "zod"
import { hostCallInput } from "../contracts/host-operations.js"
import { portableChips } from "./prompt-chips.js"
import type { LiveAssets } from "./live-assets.js"
import type { LiveRequest, RequestWake } from "../contracts/live-conversations.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"
import { decodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"

export type WaitingPrompt = Pick<LiveRequest, "id" | "text" | "attachments" | "tuning" | "displayText"> & {
  hold?: RequestWake | "stop" | "mako"
  /** Supplied only by the local owner. A snapshot never provides a file reader. */
  assets?: Pick<LiveAssets, "readRetained">
}

/** Only the pause the handoff just imposed is released on arrival. */
export function promptDetails(prompt: WaitingPrompt, pausedHere?: readonly string[]) {
  const hold = prompt.hold === "mako" ? pausedHere?.includes(prompt.id) ? undefined : "stop" as const : prompt.hold
  if (!hold && prompt.displayText === undefined) return undefined
  return { ...hold && { hold }, ...prompt.displayText !== undefined && { displayText: prompt.displayText } }
}

export type Waiting = Array<{ conversationId: string; prompts: WaitingPrompt[] }>

export const CARRIED_FILE_BYTES = 20 * 1024 * 1024
// Reserve the call envelope. A cloud owner keeps each prompt as one operation. A device takes the batch directly.
export const MOVE_INPUT_BYTES = 32 * 1024 * 1024 - 4096
const CLOUD_PROMPT_BYTES = 2 * 1024 * 1024 - 4096
export const MOVE_SIZE_WORDS = "The waiting attachments are too large to move together. Remove a file or send it separately first."
const MISSING = "A waiting attachment is unavailable or has changed. Attach the file again before moving the Thread."

/** An extra tuple position makes an older host reject a held message before admission instead of ignoring its hold. */
export async function promptArgs(conversation: string, prompt: WaitingPrompt, options: {
  pausedHere?: readonly string[]
  budget?: number
  device?: boolean
} = {}): Promise<unknown[]> {
  const files: PromptAttachment[] = []
  const portable = portableChips(prompt.attachments)
  const args: unknown[] = [conversation, prompt.id, portable(prompt.text), files, prompt.tuning]
  const details = promptDetails(prompt, options.pausedHere)
  if (details?.displayText) details.displayText = portable(details.displayText)
  if (details) args.push(undefined, details)
  if (!prompt.attachments.length) return args

  // Even one wide character can make the entire stored string use two bytes per character.
  // Reserve the metadata for all files before opening one. Base64 takes four characters per three bytes.
  for (const { name, mimeType } of prompt.attachments)
    files.push({ name, mimeType, size: CARRIED_FILE_BYTES, data: "" })
  const metadata = hostCallInput(args, true).text
  files.length = 0
  const wire = Buffer.byteLength(metadata)
  let left = Math.min(options.budget ?? MOVE_INPUT_BYTES, MOVE_INPUT_BYTES) - wire
  if (!options.device) {
    const width = /[\u0100-\u{10ffff}]/u.test(metadata) ? 2 : 1
    left = Math.min(left, CLOUD_PROMPT_BYTES - wire, CLOUD_PROMPT_BYTES / width - metadata.length)
  }
  for (const attachment of prompt.attachments) {
    const { name, mimeType, data } = attachment
    if (left < 0 || (data !== undefined && data.length > Math.min(left, 4 * Math.ceil(CARRIED_FILE_BYTES / 3)))) throw new Error(MOVE_SIZE_WORDS)
    const limit = Math.min(CARRIED_FILE_BYTES, Math.floor(left / 4) * 3)
    const bytes = data !== undefined ? Buffer.from(data, "base64")
      : await prompt.assets?.readRetained(attachment, limit).catch(() => undefined)
    if (!bytes) throw new Error(MISSING)
    if (bytes === "too-large" || bytes.length > limit) throw new Error(MOVE_SIZE_WORDS)
    const encoded = bytes.toString("base64")
    files.push({ name, mimeType, size: bytes.length, data: encoded })
    left -= encoded.length
  }
  return args
}

/** Hand-over embeds each operation as a JSON string. Include escaping and the separators between operations. */
export function operationBytes(operation: string): number {
  return Buffer.byteLength(JSON.stringify(operation)) + 1
}

/** Keep just the encoded operations. Each prompt gets only what remains of the entire handover. */
export async function waitingOperations(
  waiting: Waiting,
  encode: (id: string, args: unknown[]) => string,
  budget: number,
  device = false,
) {
  const operations: string[] = []
  let bytes = 0
  for (const { conversationId, prompts } of waiting) {
    for (const prompt of prompts) {
      const args = await promptArgs(conversationId, prompt, { budget: budget - bytes, device })
      const operation = encode(prompt.id, args)
      bytes += operationBytes(operation)
      if (bytes > budget) throw new Error(MOVE_SIZE_WORDS)
      operations.push(operation)
    }
  }
  return { operations, bytes }
}

const ReceiptSchema = z.lazy(() => z.object({
  session: z.object({ id: z.string() }),
  requests: z.array(z.object({ id: z.string() })),
  control: z.object({ transfers: z.array(z.object({ input: z.object({ id: z.string() }) })) }).optional(),
}))

/** A replacement owner may know less than the one that took the message. Only positive evidence settles it. */
export function hasMoveReceipt(value: EncodedValue, conversationId: string, id: string): boolean {
  const snapshot = ReceiptSchema.safeParse(decodeRuntimeValue(value)).data
  return snapshot?.session.id === conversationId && (snapshot.requests.some(request => request.id === id) ||
    snapshot.control?.transfers.some(transfer => transfer.input.id === id) === true)
}
