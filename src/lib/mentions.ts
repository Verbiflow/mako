/**
 * Composer references.
 *
 * Two sigils, each one gesture. `@` points at something: `@path/to/file`,
 * `@thread:…`. `/` invokes something: a command at the start of the draft,
 * and `/skill-name` or `/mcp:server` anywhere, the way every agent CLI's
 * slash invocation reads. `$skill` and `$mcp:server` are how drafts and
 * prompts before October 12 spelled the second; they still read, and
 * nothing offers them. The tokenizer lets the same string render as chips in
 * the composer and in the transcript.
 */

export { parseThreadToken, threadReferenceId, threadToken } from "@mako/sessions/thread-references"
import { parseThreadToken, threadToken } from "@mako/sessions/thread-references"

export type Segment =
  | { kind: "text"; text: string }
  | { kind: "file"; path: string; raw: string }
  | { kind: "thread"; harness: string; id: string; raw: string }
  | { kind: "skill"; name: string; raw: string }
  | { kind: "mcp"; name: string; raw: string }
  /** A record in the draft's context bucket, placed by its anchor (`contextAnchor`). */
  | { kind: "context"; id: string; raw: string }

export type CapabilityKind = "skill" | "mcp"
type CapabilitySigil = "$" | "/"

/** Keep workspace references as names in the prompt. Quote a path that
 * would split into several tokens or be mistaken for a different kind. */
export function fileToken(path: string): string {
  return "@" + (/[\s"\\]|^(?:ctx|thread):/.test(path) ? JSON.stringify(path) : path)
}

// Recognize a complete JSON string before the ordinary single-word form.
const TOKEN = /(^|\s)(?:@("(?:[^"\\\r\n]|\\.)*")|([@$/])([^\s]+))/g

/**
 * A `/` later in a sentence invokes only a skill-shaped name or an MCP
 * server: `/tmp/x` and `/Users/me` stay paths, and `and/or` never starts one
 * because a sigil needs a word boundary.
 */
const INLINE_SLASH = /^(?:mcp:)?[a-z0-9][a-z0-9._-]*$/

/**
 * A slash invocation only counts at the very start of the draft and only
 * with a skill-shaped name, so `/Users/me/file.ts` stays a path and `/` alone
 * stays a character the user is still typing.
 */
const LEADING_SLASH = /^\/((?:mcp:)?[a-z0-9][\w.-]*)(?=\s|$)/i

const MCP_PREFIX = "mcp:"

function capabilitySegment(sigil: string, body: string): Segment {
  const raw = `${sigil}${body}`
  return body.startsWith(MCP_PREFIX)
    ? { kind: "mcp", name: body.slice(MCP_PREFIX.length), raw }
    : { kind: "skill", name: body, raw }
}

/** Split text into prose and reference segments. `leading` is false for a slice that does not start the draft. */
export function tokenize(text: string, leading = true): Segment[] {
  const segments: Segment[] = []
  let cursor = 0

  const slash = leading ? LEADING_SLASH.exec(text) : null
  if (slash?.[1]) {
    segments.push(capabilitySegment("/", slash[1]))
    cursor = slash[0].length
  }

  for (const match of text.matchAll(TOKEN)) {
    const [, lead, quoted, sigil, matchedBody] = match
    const start = (match.index ?? 0) + lead.length
    if (start < cursor) continue
    if (quoted) {
      let path: string
      try {
        path = JSON.parse(quoted)
      } catch {
        // A pasted phrase with an invalid escape stays prose.
        continue
      }
      if (start > cursor) segments.push({ kind: "text", text: text.slice(cursor, start) })
      segments.push({ kind: "file", path, raw: "@" + quoted })
      cursor = start + 1 + quoted.length
      continue
    }
    if (!matchedBody) continue

    // A thread token or a `$skill` is commonly followed by sentence
    // punctuation ("use $grilling, then…"). Keep that punctuation as prose
    // rather than folding it into the id or the name; a file path keeps its
    // dots, and a half-typed `$mcp:` keeps its colon so the menu still
    // narrows to servers. A `$` left with nothing after the trim is prose too.
    const body =
      sigil !== "@" || matchedBody.startsWith("thread:") || matchedBody.startsWith(CONTEXT_PREFIX)
        ? matchedBody.replace(/[),.;!?]+$/, "")
        : matchedBody
    if (!body) continue
    if (sigil === "/" && !INLINE_SLASH.test(body)) continue

    if (start > cursor) segments.push({ kind: "text", text: text.slice(cursor, start) })

    const raw = `${sigil}${body}`
    const thread = sigil === "@" ? parseThreadToken(body) : null
    const context = sigil === "@" ? parseContextAnchor(body) : null
    segments.push(
      thread
        ? { kind: "thread", ...thread, raw }
        : context !== null
          ? { kind: "context", id: context, raw }
          : sigil === "@"
            ? { kind: "file", path: body, raw }
            : capabilitySegment(sigil, body)
    )
    cursor = start + raw.length
  }

  if (cursor === 0) return [{ kind: "text", text }]
  if (cursor < text.length) segments.push({ kind: "text", text: text.slice(cursor) })
  return segments
}

const CONTEXT_PREFIX = "ctx:"

/**
 * Where a context record (a file, a snapshot, a comment, a picked element…)
 * sits in a draft: `@ctx:<id>`. The textarea shows the record's label in its
 * place (`draftView`), and the prompt gets the record's marker and item, so
 * the anchor itself is never read by a person or an agent. Its id is
 * encoded so a sentence's punctuation after it stays prose.
 */
export function contextAnchor(id: string): string {
  return `@${CONTEXT_PREFIX}${encodeURIComponent(id).replace(/[!'()*.~]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`
}

function parseContextAnchor(body: string): string | null {
  if (!body.startsWith(CONTEXT_PREFIX) || body.length === CONTEXT_PREFIX.length) return null
  try {
    return decodeURIComponent(body.slice(CONTEXT_PREFIX.length))
  } catch {
    return null
  }
}

export function hasThreadToken(text: string, harness: string, id: string): boolean {
  return tokenize(text).some((segment) => segment.kind === "thread" && segment.harness === harness && segment.id === id)
}

/** `text` with a token for this conversation added at the end, or, when it has one, without any. */
export function toggleThreadToken(text: string, harness: string, id: string): string {
  if (!hasThreadToken(text, harness, id)) {
    const gap = text === "" || /\s$/.test(text) ? "" : " "
    return `${text}${gap}${threadToken(harness, id)} `
  }
  let next = ""
  let dropSpace = false
  for (const segment of tokenize(text)) {
    if (segment.kind === "thread" && segment.harness === harness && segment.id === id) {
      dropSpace = true
      continue
    }
    const piece = segment.kind === "text" ? segment.text : segment.raw
    next += dropSpace && piece.startsWith(" ") ? piece.slice(1) : piece
    dropSpace = false
  }
  return next
}

/** The text a picked skill or MCP server inserts, in the sigil the user typed. */
export function capabilityToken(
  sigil: CapabilitySigil,
  kind: CapabilityKind,
  name: string
): string {
  return `${sigil}${kind === "mcp" ? MCP_PREFIX : ""}${name}`
}

/** The reference being typed at the caret, if any. */
export interface ActiveMention {
  /** `@` points at context, `/` invokes, `#` names a numbered thing such as a pull request. */
  sigil: "@" | "/" | "#"
  query: string
  /** Offsets of the token in the source string, for replacement. */
  start: number
  end: number
}

export function mentionAt(text: string, caret: number, matchesName?: (query: string) => boolean): ActiveMention | null {
  // Bound the lookbehind by the host's title limit. Only the latest standalone
  // trigger on this line owns the query. An embedded issue number can be a name.
  const from = Math.max(0, caret - 401)
  const line = text.slice(from, caret)
  let start = -1
  let hash = -1
  for (const match of line.matchAll(/[@/#]/g)) {
    const at = from + match.index
    if (at && !/\s/.test(text[at - 1]!)) continue
    if (match[0] === "#") hash = at
    else start = at
  }
  if (hash > start && (text[start] !== "@" || (matchesName && !matchesName(text.slice(start + 1, caret))))) start = hash
  const sigil = text[start]
  if (sigil !== "@" && sigil !== "/" && sigil !== "#") return null
  const query = text.slice(start + 1, caret)
  if (sigil === "#") return /\s/.test(query) ? null : { sigil, query, start, end: caret }
  if (/[\r\n\t@$"]| {2}|[!?,;()[\]{}]|:\/\/|^(?:thread:|ctx:)/.test(query)) return null
  if (sigil === "/" && query.includes("/")) return null
  // A spaced slash in a sentence ("yes / no") is usually punctuation. A leading
  // slash may start a command, and an inline /skill can still grow a second word.
  if (query.startsWith(" ") && start && text.slice(0, start).trim()) {
    if (sigil === "/" || /^ [0-9:]+$/.test(query)) return null
  }
  if (query.endsWith(".") || query.includes(". ")) return null
  return { sigil, query, start, end: caret }
}

export function browsingModels(query: string) {
  return /^(model|harness):/i.test(query)
}

export function replaceMention(text: string, mention: ActiveMention, value: string) {
  // An edit in the middle of a word replaces its unfinished suffix too,
  // without consuming punctuation or the following words.
  const tail = text.slice(mention.end)
  const browse = browsingModels(mention.query) && mention.sigil === "@"
  const right = !browse && mention.query && !mention.query.endsWith(" ") ? tail.replace(/^[\p{L}\p{N}_-]+/u, "") : tail
  const file = value.startsWith("@") && !value.startsWith("@thread:") && !value.startsWith("@ctx:")
  const gap = /^\s/.test(right) || (!file && /^[,.;!?)]/.test(right)) ? "" : " "
  const inserted = value + gap
  return {
    text: text.slice(0, mention.start) + inserted + right,
    caret: mention.start + inserted.length,
  }
}

/** Map a file extension to a coarse kind, for the chip glyph. */
export function fileKind(path: string): "code" | "style" | "config" | "doc" | "image" | "file" {
  const ext = path.split(".").pop()?.toLowerCase() ?? ""
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rs", "go", "rb", "java", "c", "h", "cpp", "swift", "kt", "sh"].includes(ext)) {
    return "code"
  }
  if (["css", "scss", "less", "pcss"].includes(ext)) return "style"
  if (["json", "yaml", "yml", "toml", "ini", "env", "lock"].includes(ext)) return "config"
  if (["md", "mdx", "txt", "rst"].includes(ext)) return "doc"
  if (["png", "jpg", "jpeg", "gif", "svg", "webp", "avif"].includes(ext)) return "image"
  return "file"
}
