import type { JsonObject } from "../../contracts/json.js"
import type { AttachmentContent } from "@mako/sessions"
import { codexLocalPath } from "@mako/sessions/codex-presentation"
import { z } from "zod"

const Source = z.lazy(() => z.object({
  type: z.string().optional(),
  path: z.string().optional(),
  imageUrl: z.string().optional(),
  url: z.string().optional(),
  result: z.string().optional(),
  mimeType: z.string().optional(),
  filename: z.string().optional(),
}))

export function attachmentFromCodexContent(
  value: JsonObject
): AttachmentContent {
  const parsed = Source.parse(value)
  // Codex records viewed images as `file://` URLs in some item shapes.
  const source = parsed.path
    ? { ...parsed, path: codexLocalPath(parsed.path) }
    : parsed
  const mimeType =
    source.mimeType ??
    (source.type?.toLowerCase().includes("audio") ? "audio/wav" : "image/png")
  const url = source.imageUrl ?? source.url
  const data = url ? /^data:([^;,]+);base64,([\s\S]*)$/.exec(url) : null
  return {
    type: "attachment",
    name:
      source.filename ??
      source.path?.split("/").at(-1) ??
      source.type ??
      "Attachment",
    mimeType: data?.[1] ?? mimeType,
    source: source.path
      ? { kind: "file", path: source.path }
      : data
        ? { kind: "inline", data: data[2] ?? "" }
        : url
          ? { kind: "url", url }
          : source.result
            ? { kind: "inline", data: source.result }
            : {
                kind: "unavailable",
                reason:
                  "The provider did not retain a readable attachment source",
              },
  }
}
