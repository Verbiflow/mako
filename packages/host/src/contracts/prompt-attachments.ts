import { z } from "zod"

export const PromptAttachmentSchema = z.lazy(() => z.object({
  name: z.string(),
  mimeType: z.string(),
  size: z.number().nonnegative().optional(),
  data: z.string().optional(),
  path: z.string().optional(),
  inlineImage: z.literal(true).optional(),
}))

/** Base64 and prompt metadata leave room for the gateway operation and history envelopes. */
export const REMOTE_PROMPT_BYTES = 700 * 1024
