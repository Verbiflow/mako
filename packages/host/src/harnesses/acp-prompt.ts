import { pathToFileURL } from "node:url"
import type { ContentBlock, PromptCapabilities } from "@agentclientprotocol/sdk"
import { appendPromptAttachments } from "@mako/sessions/prompt-attachments"
import { isTextFile } from "../contracts/file-preview.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"

/**
 * A prompt as ACP content: an image inline where the agent reads images, any other staged file as a link to it. An
 * agent that reads only text through a link (`ProviderAcpSource.linksRead`) is told of any other file in the prompt's
 * words instead, its name, type and path appended to them (`appendPromptAttachments`), which its history reads back.
 */
export function acpPromptBlocks(text: string, attachments: readonly PromptAttachment[], capabilities: Pick<PromptCapabilities, "image">, linksRead: "any" | "text" = "any"): ContentBlock[] {
  const prompt: ContentBlock[] = [{ type: "text", text }]
  const named: { name: string; mimeType: string; path: string }[] = []
  for (const attachment of attachments) {
    if (attachment.data && attachment.mimeType.startsWith("image/") && capabilities.image) {
      prompt.push({ type: "image", data: attachment.data, mimeType: attachment.mimeType })
    } else if (attachment.path && linksRead === "text" && !isTextFile(attachment.name, attachment.mimeType)) {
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
