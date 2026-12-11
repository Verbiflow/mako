import { fileURLToPath } from "node:url"
import { z } from "zod"
import type { AttachmentContent } from "../content.js"

/**
 * Devin's reference markup as Devin 3000.17.16 streams it to its client,
 * outside code: `<ref_file file="P" />` becomes `[name](file://P)` and
 * `<ref_snippet file="P" lines="2-4" />` becomes `[name:2-4](file://P#L2-L4)`.
 * Its store keeps the model's tags. Builds before 3000.17.16 streamed the
 * lines in the label only; the desk reads both alike (`citation-markdown.ts`).
 */
export function devinReferences(text: string): string {
  return text
    .split(/(`{3,}[\s\S]*?`{3,}|~{3,}[\s\S]*?~{3,}|`[^`\n]*`)/g)
    .map((part, index) =>
      index % 2
        ? part
        : part.replace(
            /<ref_(?:file\s+file="([^"\n]+)"|snippet\s+file="([^"\n]+)"\s+lines="([^"\n]+)")\s*\/>/g,
            (_match, file: string | undefined, snippet: string | undefined, lines: string | undefined) => {
              const path = file ?? snippet ?? ""
              const name = path.split("/").at(-1) ?? path
              const range = lines === undefined ? null : /^(\d+)(?:-(\d+))?$/.exec(lines)
              const fragment = range ? `#L${range[1]}${range[2] ? `-L${range[2]}` : ""}` : ""
              return `[${lines ? `${name}:${lines}` : name}](file://${path}${fragment})`
            }
          )
    )
    .join("")
}

/**
 * What history calls an image a prompt carried: its file's name, unless the
 * file is Devin's own copy of an image a client sent it inline, which Devin
 * 3000.11.205 names for when and which process pasted it
 * (`devin-pasted-images/<time>-<pid>-<n>-pasted.png`), not for the image.
 */
export function devinImageName(path: string): string {
  return path.split("/").at(-2) === "devin-pasted-images" ? "Image" : path.split("/").at(-1) || "Image"
}

export function devinPromptImages(text: string) {
  const attachments: AttachmentContent[] = []
  const body = text
    .split(/(`{3,}[\s\S]*?`{3,}|~{3,}[\s\S]*?~{3,}|`[^`\n]*`)/g)
    .map((part, index) =>
      index % 2
        ? part
        : part.replace(
            /\[Image\s+\d+:\s*(\/[^\]\n]+\.(png|jpe?g|webp|gif))\]/gi,
            (_match, path: string, extension: string) => {
              attachments.push({
                type: "attachment",
                name: devinImageName(path),
                mimeType: `image/${/^jpe?g$/i.test(extension) ? "jpeg" : extension.toLowerCase()}`,
                source: { kind: "file", path },
              })
              return ""
            }
          )
    )
    .join("")
  return { text: body.trim(), attachments }
}

/** A prompt that attached no file. */
const NO_FILES: readonly AttachmentContent[] = []

/** Where a link Devin's CLI writes for an attached file turns from its name to its URL: `[name](file://…)`. */
const LINK_TURN = "](file://"

/**
 * The files a prompt attached, which Devin's CLI (3000.16.11) keeps in its store as words: each `resource_link` it was
 * sent becomes `[name](file:///path)`, written straight after the prompt's words and the link before it. A link the
 * person typed is apart from the words before it, and stays. The store names no file's type. Read from the end, one
 * link at a time, so no text makes it read any part twice.
 */
export function devinPromptFiles(text: string) {
  const attachments: AttachmentContent[] = []
  let end = text.length
  while (end > 0 && text[end - 1] === ")") {
    const turn = text.lastIndexOf(LINK_TURN, end - 1)
    const start = turn < 0 ? -1 : text.lastIndexOf("[", turn)
    const name = text.slice(start + 1, turn)
    const url = text.slice(turn + 2, end - 1)
    if (start < 0 || !name || /[\]\n]/.test(name) || /\s/.test(url)) break
    let path: string
    try {
      path = fileURLToPath(url)
    } catch {
      break
    }
    attachments.unshift({ type: "attachment", name, mimeType: "application/octet-stream", source: { kind: "file", path } })
    end = start
  }
  if (!attachments.length || (end > 0 && /\s/.test(text[end - 1]!))) return { text, attachments: NO_FILES }
  return { text: text.slice(0, end), attachments }
}

const McpCall = z.lazy(() => z.object({
  server_name: z.string(),
  tool_name: z.string(),
  arguments: z.record(z.string(), z.json()),
}))
export function devinMcpCall(
  input: string | undefined
): { name: string; input: string } | undefined {
  if (!input) return undefined
  try {
    const parsed = McpCall.safeParse(JSON.parse(input))
    return parsed.success
      ? {
          name: `${parsed.data.server_name}.${parsed.data.tool_name}`,
          input: JSON.stringify(parsed.data.arguments),
        }
      : undefined
  } catch {
    return undefined
  }
}
