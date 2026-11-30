import {
  diagnosticFormat,
  isTextFile,
  previewTypeForPath,
} from "@mako/host/contracts/file-preview"
import type { AttachmentKind } from "./attachments"

/** Prompt transport policy; preview selection is a separate shared contract. */
// Only whether it's an image or text decides, which the preview's types say as the whole table does.
export function classify(file: Pick<File, "name" | "type">): AttachmentKind {
  if (diagnosticFormat(file.name)) return "binary"
  const mime =
    file.type || previewTypeForPath(file.name) || "application/octet-stream"
  if (mime.startsWith("image/") && mime !== "image/svg+xml") return "image"
  if (isTextFile(file.name, mime)) return "text"
  return "binary"
}
