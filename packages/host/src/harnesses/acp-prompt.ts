import { pathToFileURL } from "node:url"
import type { ContentBlock, PromptCapabilities } from "@agentclientprotocol/sdk"
import type { PromptAttachment } from "../contracts/providers-acp.js"

/** A prompt as ACP content: an image inline where the agent reads images, any other staged file as a link to it. */
export function acpPromptBlocks(text: string, attachments: readonly PromptAttachment[], capabilities: Pick<PromptCapabilities, "image">): ContentBlock[] {
  const prompt: ContentBlock[] = [{ type: "text", text }]
  for (const attachment of attachments) {
    if (attachment.data && attachment.mimeType.startsWith("image/") && capabilities.image) {
      prompt.push({ type: "image", data: attachment.data, mimeType: attachment.mimeType })
    } else if (attachment.path) {
      prompt.push({
        type: "resource_link", name: attachment.name, uri: pathToFileURL(attachment.path).href,
        mimeType: attachment.mimeType, size: attachment.size,
      })
    }
  }
  return prompt
}

/** Any other file, as an ACP agent takes it: a `resource_link` to the staged file (`acpPromptBlocks`). */
export const ACP_FILE_LINKS = { kind: "link", via: "A `resource_link` to the staged file, which the agent opens with its own tools." } as const

/** Images as an ACP agent takes them inline: an `image` block, `seen` saying where the agent's reading of one was shown. */
export function acpInlineImages(seen: string) {
  return { kind: "inline", via: `An ACP \`image\` block with the image's bytes (\`acpPromptBlocks\`): ${seen}` } as const
}
