import { readMessage } from "@mako/sessions/context-wire"
import { portableChips, type PromptMessage } from "./prompt-chips.js"
import { REATTACH } from "../base/staged-attachments.js"
import { AdmissionRefusedError } from "../contracts/host-connection.js"
import type { HostCallInputs } from "../contracts/host-call-inputs.js"
import { hostCallInput } from "../contracts/host-operations.js"
import { INLINE_PROMPT_BYTES } from "../contracts/prompt-attachments.js"
import { prepareFiles, reserveFiles, type UploadCall } from "./prompt-files.js"

/** Keep the outbox and the local host's arguments as references. Only the outgoing call gets a bounded copy. */
export async function remotePromptArgs(inputs: HostCallInputs, channel: string, args: readonly unknown[], root?: string, upload?: UploadCall): Promise<readonly unknown[]> {
  let message: PromptMessage | undefined
  let editing: Set<string> | undefined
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
    if (parsed[1].change.kind === "edit") {
      message = parsed[1].change
      editing = new Set()
      for (const item of readMessage(parsed[1].expectedText).items) {
        const path = item.kind === "file" ? item.attrs.path : item.kind === "element" ? item.attrs.screenshot : undefined
        if (path) editing.add(path)
      }
    }
  } else return args
  const files = message?.attachments
  if (!message || !files?.length) return args
  if (files.length > 100) throw new AdmissionRefusedError("Send up to 100 files at a time.")
  const portable = portableChips(files)
  message.text = portable(message.text)
  if (message.displayText) message.displayText = portable(message.displayText)
  if (display?.displayPrompt) display.displayPrompt = portable(display.displayPrompt)
  if (carried?.displayText) carried.displayText = portable(carried.displayText)
  if (channel === "mako:live-prompt") outgoing[2] = message.text
  if (channel === "mako:live-continue") outgoing[3] = message.text
  const sources = files.splice(0)
  reserveFiles(files, sources)
  const metadata = hostCallInput(outgoing, true).text
  // A stale appendix or a malformed chip must not smuggle the staging folder into another field.
  if (root && metadata.includes(JSON.stringify(root).slice(1, -1))) throw new AdmissionRefusedError(REATTACH)
  await prepareFiles(files, sources, INLINE_PROMPT_BYTES - Buffer.byteLength(metadata), { staged: root, upload, editing })
  if (editing && Buffer.byteLength(hostCallInput(outgoing, true).text) > INLINE_PROMPT_BYTES)
    throw new AdmissionRefusedError("This message is too large. Shorten the text and try again.")
  return outgoing
}
