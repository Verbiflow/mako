import { win32 } from "node:path"
import { readMessage, writeMessage, type WireItem } from "@mako/sessions/context-wire"
import { REATTACH, safeStagedName, stagedName } from "../base/staged-attachments.js"
import { AdmissionRefusedError } from "../contracts/host-connection.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"

export type PromptMessage = { text: string; attachments?: PromptAttachment[]; displayText?: string }
const reference = (index: number) => `mako:attachment:${index + 1}`

/** Older local requests kept the composer path in the chip after retaining the file. Match only an
 * unambiguous staged name. The path in the chip never grants a read, even if the original still exists. */
function stagedReference(path: string, item: WireItem, files: readonly PromptAttachment[]): string {
  const name = stagedName(win32.basename(path))
  if (!name) throw new AdmissionRefusedError(REATTACH)
  const { attrs } = item
  let match: string | undefined
  for (const [index, file] of files.entries()) {
    if (item.kind === "file") {
      if (attrs.name && attrs.name !== file.name) continue
      if (attrs.type && attrs.type !== file.mimeType) continue
      if (attrs.size && file.size !== undefined && attrs.size !== String(file.size)) continue
    }
    if (name !== file.name && name !== safeStagedName(file.name)) continue
    if (match) throw new AdmissionRefusedError(REATTACH)
    match = reference(index)
  }
  if (!match) throw new AdmissionRefusedError(REATTACH)
  return match
}

/** Only the structured attachment fields and their generated prose change. The person's words stay intact. */
function replacePaths(text: string, paths: Map<string, string>, outgoing?: readonly PromptAttachment[]): string {
  const message = readMessage(text)
  let changed = false
  let position = 0
  for (const item of message.items) {
    if (item.kind !== "file" && item.kind !== "element") continue
    for (const key of item.kind === "file" ? ["path", "window-text"] : ["screenshot"]) {
      const path = item.attrs[key]
      if (!path) continue
      // The composer emits files in chip order. Identical files can share a retained path.
      const index = key === "window-text" ? -1 : position++
      let to = outgoing?.[index]?.path === path ? reference(index) : paths.get(path)
      if (!to && outgoing) {
        if (key === "window-text") {
          // The window outline can already be inline. Its local cache isn't an attached file.
          delete item.attrs[key]
          item.body = item.body.replaceAll(path, "the sending device")
          changed = true
          continue
        }
        to = stagedReference(path, item, outgoing)
      }
      if (!to || to === path) continue
      item.attrs[key] = to
      if (item.kind === "file") item.body = item.body.replaceAll(path, () => to)
      changed = true
    }
  }
  return changed ? writeMessage(message) : text
}

/** A new send and each move use the same attachment numbers before measuring the call. */
export function portableChips(files: readonly PromptAttachment[]) {
  if (!files.length) return (text: string) => text
  const paths = new Map<string, string>()
  files.forEach(({ path }, index) => {
    const ref = reference(index)
    paths.set(ref, ref)
    if (path) paths.set(path, ref)
  })
  return (text: string) => replacePaths(text, paths, files)
}

/** Bind only after fingerprinting the original input. Local senders supplied paths, remote senders numbers. */
export function bindAttachments(message: PromptMessage, sources?: readonly PromptAttachment[]): void {
  if (!message.attachments?.length) return
  const paths = new Map<string, string>()
  message.attachments.forEach(({ path }, index) => {
    if (!path) return
    paths.set(reference(index), path)
    const source = sources?.[index]?.path
    if (source) paths.set(source, path)
  })
  message.text = replacePaths(message.text, paths)
  if (message.displayText) message.displayText = replacePaths(message.displayText, paths)
}
