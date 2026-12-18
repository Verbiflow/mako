import { misleadingPathText, windowsRemoteOrDevicePath } from "@mako/host/contracts/local-folder"
import { z } from "zod"
import { filePreviewFormat } from "@mako/host/contracts/file-preview"

export interface FileCitation {
  path: string
  line?: number
  endLine?: number
  /** A heading anchor from a `path#section` link, resolved to a line on open. */
  anchor?: string
  /** What a page's link asks of the page (`objview.html?f=chair.glb`), as written: the page reads it from its own URL. */
  query?: string
  purpose?: string
}

const CODEX_CITATION =
  /:codex-file-citation\{path=(?:"([^"]+)"|'([^']+)')(?:\s+purpose=(?:"([^"]*)"|'([^']*)'))?\}/g
const CODEX_LINE_CITATION = /【F:([^†]+)†L(\d+)(?:-L?(\d+))?】/g
const CITATION_SCHEME = "mako-citation:"
const FileCitationSchema = z.object({
  path: z.string().min(1).max(16_384),
  line: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  purpose: z.string().max(256).optional(),
  anchor: z.string().max(16_384).optional(),
})

function citationHref(citation: FileCitation): string {
  return `${CITATION_SCHEME}${encodeURIComponent(JSON.stringify(citation))}`
}

function labelFor(path: string): string {
  const label = path.split(/[\\/]/).pop() || path
  return label.replaceAll("[", "\\[").replaceAll("]", "\\]")
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

function citationMarkdown(citation: FileCitation): string {
  const suffix = citation.line
    ? `:${citation.line}${citation.endLine ? `–${citation.endLine}` : ""}`
    : ""
  return `[${labelFor(citation.path)}${suffix}](${citationHref(citation)})`
}

export function linkFileCitations(text: string): string {
  return text
    .replace(
      CODEX_CITATION,
      (_match, doublePath, singlePath, doublePurpose, singlePurpose) =>
        citationMarkdown({
          path: doublePath ?? singlePath,
          purpose: doublePurpose ?? singlePurpose,
        })
    )
    .replace(CODEX_LINE_CITATION, (_match, path, line, endLine) =>
      citationMarkdown({
        path,
        line: Number(line),
        endLine: endLine ? Number(endLine) : undefined,
      })
    )
}

export function decodeFileCitation(
  href: string | undefined
): FileCitation | null {
  if (!href?.startsWith(CITATION_SCHEME)) return null
  try {
    return FileCitationSchema.parse(
      JSON.parse(decodeURIComponent(href.slice(CITATION_SCHEME.length)))
    )
  } catch {
    return null
  }
}

export function markdownFileTarget(
  href: string | undefined
): FileCitation | null {
  if (!href) return null
  const citation = decodeFileCitation(href)
  if (citation) return citation
  let target = href
  if (/^file:\/\//i.test(target)) {
    try {
      const url = new URL(target)
      if (url.hostname && url.hostname !== "localhost") return null
      target = url.pathname + (filePreviewFormat(url.pathname) === "html" ? url.search : "") + url.hash
    } catch {
      return null
    }
  } else if (/^(?:vscode|vscode-insiders|cursor):\/\/file\//i.test(target)) {
    target = target.replace(/^(?:vscode|vscode-insiders|cursor):\/\/file/i, "")
  }
  // File URLs put a slash before the drive. Markdown can encode backslashes
  // before this pass, so recognize the drive before rejecting URL schemes.
  if (target !== href && /^\/[a-z]:[\\/]/i.test(target)) target = target.slice(1)
  const drive = /^[a-z]:(?:[\\/]|%5c|%2f)/i.test(target)
  const local = drive || (
    !/^[a-z][a-z0-9+.-]*:/i.test(target) &&
    !target.startsWith("#") &&
    (/[\\/]/.test(target) || /\.[A-Za-z0-9_-]+(?::|#|$)/.test(target))
  )
  if (local) {
    // A trailing `#fragment` that isn't the `#L<line>` form is a heading
    // anchor, not part of the filename. Peel it off so `notes.md#setup` opens
    // `notes.md` and scrolls, instead of looking for a file by that whole name.
    let anchor: string | undefined
    const hash = /#([^#]+)$/.exec(target)
    if (hash && !/^L\d+(?:-L?\d+)?$/.test(hash[1])) {
      anchor = decodePath(hash[1])
      target = target.slice(0, hash.index)
    }
    // A page's query is the page's to read, never part of its name.
    const asked = target.indexOf("?")
    const query = asked > 0 && filePreviewFormat(target.slice(0, asked)) === "html" ? target.slice(asked) : undefined
    if (query) target = target.slice(0, asked)
    const match = /^(.*?)(?:(?:#L|:)(\d+)(?:-L?(\d+)|:\d+)?)?$/.exec(target)
    if (!match?.[1]) return null
    const path = decodePath(match[1])
    if (windowsRemoteOrDevicePath(path)) return null
    if (drive && (/^[a-z]:[\\/]{2}/i.test(path) || path.slice(2).includes(":") || misleadingPathText(path))) return null
    const citation: FileCitation = {
      path: drive ? path.replaceAll("/", "\\") : path,
      line: match[2] ? Number(match[2]) : undefined,
      endLine: match[3] ? Number(match[3]) : undefined,
    }
    if (anchor && citation.line === undefined) citation.anchor = anchor
    if (query) citation.query = query
    return citation
  }
  return null
}

/**
 * The line a `path#section` anchor points at: the first Markdown heading whose
 * GitHub-style slug matches. Returns `undefined` when nothing matches, so the
 * file still opens at the top rather than failing.
 */
export async function anchorLine(contents: string, anchor: string): Promise<number | undefined> {
  // The Markdown parser (about 130 KB) loads with the first anchored link, not with the desk.
  const { markdownAnchorLine } = await import("./markdown-headings")
  return markdownAnchorLine(contents, anchor)
}

/**
 * Inline code that's a bare file name (`tracker.ts`, `notes.md:12`): a link
 * only if the host finds the one file the Thread touched by that name.
 */
export function bareFileTarget(text: string): FileCitation | null {
  if (text.length > 200 || !/^[\w@+-][\w.@+-]*\.[A-Za-z0-9]+(?::\d+(?::\d+)?)?$/.test(text)) return null
  if (/^process\.env(?::|$)/.test(text) || /^\d+(?:\.\d+)+$/.test(text)) return null
  // `name.ts:12` reads as a URL scheme to `markdownFileTarget`, so the line comes off first.
  const [, name = text, line] = /^(.*?)(?::(\d+)(?::\d+)?)?$/.exec(text) ?? []
  const target = markdownFileTarget(name)
  if (!target || !filePreviewFormat(target.path)) return null
  return line ? { ...target, line: Number(line) } : target
}

/** A file target as a link Markdown keeps: `name.ts#L12`, never `name.ts:12`. */
export function fileTargetHref(target: FileCitation): string {
  return `${target.path}${target.line ? `#L${target.line}${target.endLine ? `-L${target.endLine}` : ""}` : ""}`
}

/** Inline code needs a path, not merely a filename or known extension. Explicit
 * links/native citations are handled separately; they already carry intent.
 */
export function inlineFileTarget(text: string): FileCitation | null {
  // A bare JavaScript environment expression is code; an explicit file link
  // (or `./process.env`) can still name a file with that spelling.
  if (/^process\.env(?::|#|$)/.test(text)) return null
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /[\n\r`<>|;&=]/.test(text)) return null
  const target = markdownFileTarget(text)
  if (!target || /[*?[\]{}]/.test(target.path) || !filePreviewFormat(target.path)) return null
  if (!/[\\/]/.test(target.path)) return null
  if (!/^(?:\.{0,2}\/|~\/|[A-Za-z]:[\\/])/.test(target.path) && /\s/.test(target.path)) return null
  return target
}

/**
 * A path written as plain prose, not in backticks or a link: absolute,
 * from home (`~/`) or from the working folder (`./`, `../`). Spaces end
 * it, and so does anything a URL would carry.
 */
const PLAIN_PATH = /(?<![\w./\\~:@%+=-])(?:(?:~|\.{1,2})?\/|[A-Za-z]:[\\/])(?:[\w@%+=.~-]+[\\/])*[\w@%+=~-][\w@%+=.~-]*\.[A-Za-z0-9]+(?![\w/\\])/g

/**
 * The paths in a run of prose that name a picture, a video, audio or a
 * page: "Saved to /tmp/shots/home.png." links the file, so it previews as
 * if the agent had written it in backticks. Other paths stay prose: a
 * plain `/etc/hosts` in a sentence is no reason to show a file.
 */
export function plainMediaPaths(text: string): { index: number; path: string }[] {
  if (!text.includes("/") && !text.includes("\\")) return []
  const found: { index: number; path: string }[] = []
  for (const match of text.matchAll(PLAIN_PATH)) {
    const format = filePreviewFormat(match[0])
    if (format === "image" || format === "video" || format === "audio" || format === "html") found.push({ index: match.index, path: match[0] })
  }
  return found
}
