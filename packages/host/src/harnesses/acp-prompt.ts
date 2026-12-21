import { realpathSync } from "node:fs"
import { isAbsolute, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { ContentBlock, PromptCapabilities } from "@agentclientprotocol/sdk"
import { appendPromptAttachments } from "@mako/sessions/prompt-attachments"
import { isTextFile } from "../contracts/file-preview.js"
import { fitsPrompt } from "../contracts/prompt-attachments.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"

/**
 * A prompt as ACP content: an image inline where the agent reads images, any other staged file as a link to it. An
 * agent that reads only text through a link (`ProviderAcpSource.linksRead`), all of it into the prompt, is told of any
 * other file, and of a text too long for a prompt (`fitsPrompt`), in the prompt's words instead, its name, type and path appended to them (`appendPromptAttachments`), which its history reads back.
 */
export function acpPromptBlocks(text: string, attachments: readonly PromptAttachment[], capabilities: Pick<PromptCapabilities, "image">, linksRead: "any" | "text" = "any"): ContentBlock[] {
  const prompt: ContentBlock[] = [{ type: "text", text }]
  const named: { name: string; mimeType: string; path: string }[] = []
  for (const attachment of attachments) {
    if (attachment.data && attachment.mimeType.startsWith("image/") && capabilities.image) {
      prompt.push({ type: "image", data: attachment.data, mimeType: attachment.mimeType })
    } else if (attachment.path && linksRead === "text" && !(isTextFile(attachment.name, attachment.mimeType) && fitsPrompt(attachment))) {
      named.push({ name: attachment.name, mimeType: attachment.mimeType, path: attachment.path })
    } else if (attachment.path) {
      prompt.push({
        type: "resource_link", name: attachment.name, uri: pathToFileURL(attachment.path).href,
        mimeType: attachment.mimeType, size: attachment.size,
      })
    }
  }
  if (named.length) prompt[0] = { type: "text", text: appendPromptAttachments(text, named) }
  return prompt
}

/** Any other file, as an ACP agent takes it: a `resource_link` to the staged file (`acpPromptBlocks`). */
export const ACP_FILE_LINKS = { kind: "link", via: "A `resource_link` to the staged file, which the agent opens with its own tools." } as const

/** Images as an ACP agent takes them inline: an `image` block, `seen` saying where the agent's reading of one was shown. */
export function acpInlineImages(seen: string) {
  return { kind: "inline", via: `An ACP \`image\` block with the image's bytes (\`acpPromptBlocks\`): ${seen}` } as const
}

/** A path as the file system names it, symbolic links followed; as written where it doesn't exist. */
function realPath(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return resolve(path)
  }
}

/** Whether `path`, links followed, is a file in `folder` or below it. */
function within(folder: string, path: string): boolean {
  const inside = relative(realPath(folder), realPath(path))
  return Boolean(inside) && !inside.startsWith("..") && !isAbsolute(inside)
}

/**
 * The option that allows a read of files Mako staged for the prompt (`stagedAttachmentsFolder`), for an agent whose
 * own rules can't be given that folder at launch (`ProviderAcpSource.stagedReads`): a `read` call each of whose
 * locations is in the folder, links followed, asked with no more than allow and reject. Anything else is the person's.
 */
export function stagedReadOption(
  folder: string | undefined,
  call: { kind?: string | null; locations?: readonly { path: string }[] | null },
  options: readonly { optionId: string; kind: string }[]
): string | undefined {
  if (!folder || call.kind !== "read" || !call.locations?.length) return undefined
  if (!call.locations.every((location) => isAbsolute(location.path) && within(folder, location.path))) return undefined
  if (!options.every((option) => /^(allow|reject)_once$/.test(option.kind))) return undefined
  return options.find((option) => option.kind === "allow_once")?.optionId
}
