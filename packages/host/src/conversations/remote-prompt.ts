import { readMessage, writeMessage } from "@mako/sessions/context-wire"
import { openStaged, REATTACH } from "../base/staged-attachments.js"
import { AdmissionRefusedError } from "../contracts/host-connection.js"
import type { HostCallInputs } from "../contracts/host-call-inputs.js"
import { hostCallInput } from "../contracts/host-operations.js"
import { REMOTE_PROMPT_BYTES } from "../contracts/prompt-attachments.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"

const TOO_LARGE = "These attachments and the message are too large to send together. Send a smaller file or split the message."

async function inline(file: PromptAttachment, root: string | undefined, left: number): Promise<PromptAttachment & { data: string }> {
  const { name, mimeType, data, path, size } = file
  if (data !== undefined) {
    if (data.length > left) throw new AdmissionRefusedError(TOO_LARGE)
    const bytes = Buffer.from(data, "base64")
    if (bytes.toString("base64") !== data || size !== undefined && size !== bytes.length) throw new AdmissionRefusedError(REATTACH)
    return { name, mimeType, size: bytes.length, data }
  }
  if (!root || !path) throw new AdmissionRefusedError(REATTACH)
  const held = await openStaged(root, path)
  try {
    const before = await held.stat()
    if (4 * Math.ceil(before.size / 3) > left) throw new AdmissionRefusedError(TOO_LARGE)
    if (size !== undefined && size !== before.size) throw new AdmissionRefusedError(REATTACH)
    const bytes = Buffer.alloc(before.size)
    for (let at = 0; at < bytes.length;) {
      const { bytesRead } = await held.read(bytes, at, bytes.length - at, at)
      if (!bytesRead) throw new AdmissionRefusedError(REATTACH)
      at += bytesRead
    }
    const after = await held.stat()
    if (after.size !== before.size || after.ctimeMs !== before.ctimeMs || after.mtimeMs !== before.mtimeMs)
      throw new AdmissionRefusedError(REATTACH)
    return { name, mimeType, size: bytes.length, data: bytes.toString("base64") }
  } finally {
    await held.close()
  }
}

type Message = { text: string; attachments?: PromptAttachment[]; displayText?: string }
const reference = (index: number) => `mako:attachment:${index + 1}`

/** File chips name a path twice, in their attributes and their prose. Neither is authority to read a file. */
function replacePaths(text: string, paths: Map<string, string>): string {
  const message = readMessage(text)
  if (!message.items.length) return text
  for (const item of message.items) {
    for (const key of ["path", "screenshot", "window-text"]) {
      const path = item.attrs[key]
      if (!path) continue
      const to = paths.get(path)
      if (to) {
        item.attrs[key] = to
        item.body = item.body.replaceAll(path, () => to)
      } else if (key === "window-text") {
        // A window outline can already be inline. Its separate local cache isn't an attached file.
        delete item.attrs[key]
        item.body = item.body.replaceAll(path, "the sending device")
      }
    }
  }
  return writeMessage(message)
}

/** After admission, the transcript and the harness see the owner's retained files. The digest still covers the input. */
export function bindAttachments(message: Message): void {
  if (!message.attachments?.length || !message.text.includes("mako:attachment:") && !message.displayText?.includes("mako:attachment:")) return
  const paths = new Map<string, string>()
  message.attachments.forEach(({ path }, index) => { if (path) paths.set(reference(index), path) })
  message.text = replacePaths(message.text, paths)
  if (message.displayText) message.displayText = replacePaths(message.displayText, paths)
}

/** Keep the outbox and the local host's arguments as references. Only the outgoing call gets a bounded copy. */
export async function remotePromptArgs(inputs: HostCallInputs, channel: string, args: readonly unknown[], root?: string): Promise<readonly unknown[]> {
  let message: Message | undefined
  let outgoing: unknown[]
  let display: { displayPrompt?: string } | undefined
  let carried: { displayText?: string } | undefined
  if (channel === "mako:live-prompt") {
    const parsed = inputs.of(channel).parse(args)
    outgoing = parsed
    carried = parsed[6]
    message = { text: parsed[2], attachments: parsed[3] }
  } else if (channel === "mako:live-continue") {
    const parsed = inputs.of(channel).parse(args)
    outgoing = parsed
    message = { text: parsed[3], attachments: parsed[4] }
  } else if (channel === "mako:live-start") {
    const parsed = inputs.of(channel).parse(args)
    outgoing = parsed
    display = parsed[2]
    message = parsed[2].initialRequest
  } else if (channel === "mako:live-transfer" || channel === "mako:live-action") {
    const parsed = inputs.of(channel).parse(args)
    outgoing = parsed
    const input = parsed[1]
    // A queued steer compares its existing owner-side request exactly, including its retained file names.
    if ("kind" in input && input.kind !== "steer") return args
    message = input
  } else if (channel === "mako:live-edit-queued") {
    const parsed = inputs.of(channel).parse(args)
    outgoing = parsed
    if (parsed[1].change.kind === "edit") message = parsed[1].change
  } else return args
  const files = message?.attachments
  if (!message || !files?.length) return args
  if (files.length > 100) throw new AdmissionRefusedError(TOO_LARGE)
  const paths = new Map<string, string>()
  files.forEach(({ path }, index) => { if (path) paths.set(path, reference(index)) })
  if (paths.size) {
    message.text = replacePaths(message.text, paths)
    if (message.displayText) message.displayText = replacePaths(message.displayText, paths)
    if (display?.displayPrompt) display.displayPrompt = replacePaths(display.displayPrompt, paths)
    if (carried?.displayText) carried.displayText = replacePaths(carried.displayText, paths)
    if (channel === "mako:live-prompt") outgoing[2] = message.text
    if (channel === "mako:live-continue") outgoing[3] = message.text
  }
  const sources = files.splice(0)
  for (const { name, mimeType } of sources) files.push({ name, mimeType, size: REMOTE_PROMPT_BYTES, data: "" })
  const metadata = hostCallInput(outgoing, true).text
  // A stale appendix or a malformed chip must not smuggle the staging folder into another field.
  if (root && metadata.includes(JSON.stringify(root).slice(1, -1))) throw new AdmissionRefusedError(REATTACH)
  let left = REMOTE_PROMPT_BYTES - Buffer.byteLength(metadata)
  if (left < 0) throw new AdmissionRefusedError(TOO_LARGE)
  for (const [index, source] of sources.entries()) {
    const file = await inline(source, root, left).catch((error: Error) => {
      throw error instanceof AdmissionRefusedError ? error : new AdmissionRefusedError(REATTACH)
    })
    files[index] = file
    left -= file.data.length
  }
  return outgoing
}
