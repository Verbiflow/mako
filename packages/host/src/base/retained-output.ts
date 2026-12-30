import { createHash, randomUUID } from "node:crypto"
import { mkdir, rename, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"

/**
 * How much a reply to an agent holds before it's kept in a file and the reply points there: `chars`, and `lines` where
 * a reply is read by its lines (a run's output). Past it, the whole text is a file the agent reads with its own tools,
 * and the reply holds what `excerpt` shows of it.
 */
export interface RetainBudget {
  chars: number
  lines?: number
}

/** Any tool's text: past 32,000 characters it goes to a file (`retainText`). */
export const RETAINED: RetainBudget = { chars: 32_000 }

/** What a reply shows of a text past its budget (`text`), and those lines in words for the note (`shows`). */
interface Excerpt {
  text: string
  shows: string
}

/** Chooses what of a text's `lines` a reply shows, within `budget`. */
export type Excerpter = (lines: readonly string[], budget: RetainBudget) => Excerpt

/** The share of a budget the start of a text takes: enough to see its shape, the rest read from its file. */
const HEAD_SHARE = 4
export const RETAINED_PREVIEW = Math.floor(RETAINED.chars / HEAD_SHARE)

/** The text's whole first lines within a quarter of the budget; the first line's start when it alone is longer. */
const headExcerpt: Excerpter = (lines, budget) => {
  const room = Math.floor(budget.chars / HEAD_SHARE)
  const first = lines[0] ?? ""
  if (first.length >= room) return { text: first.slice(0, room), shows: `shown are its first ${room} characters` }
  const most = budget.lines === undefined ? lines.length : Math.floor(budget.lines / HEAD_SHARE)
  let count = 0
  let chars = 0
  while (count < Math.min(most, lines.length) && chars + lines[count]!.length + 1 <= room) chars += lines[count++]!.length + 1
  return { text: lines.slice(0, count).join("\n"), shows: `shown are its first ${count} lines` }
}

/** Whether a text fits a reply whole. */
export function fitsReply(text: string, budget: RetainBudget = RETAINED): boolean {
  if (text.length > budget.chars) return false
  if (budget.lines === undefined) return true
  let lines = 1
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) if (++lines > budget.lines) return false
  return true
}

/**
 * A text for a reply, whole when it fits; otherwise the excerpt with a first line saying how long it is, what's
 * shown, and where all of it is (`file`). With no file, it says the rest wasn't kept and why (`unkept`).
 */
export function retainedReply(text: string, file: string | undefined, options: { budget?: RetainBudget; excerpt?: Excerpter; unkept?: string } = {}): string {
  const budget = options.budget ?? RETAINED
  if (fitsReply(text, budget)) return text
  const lines = text.split("\n")
  const excerpt = (options.excerpt ?? headExcerpt)(lines, budget)
  const where = file ? `All of it is in ${file}: read the part you need from there.` : `The rest wasn't kept: ${options.unkept ?? "there's no folder to keep it in"}.`
  return `${lines.length} lines, ${text.length} characters; ${excerpt.shows}. ${where}\n${excerpt.text}`
}

/**
 * Keeps a text past the budget in `folder` (a Thread's scratch folder) and answers `retainedReply`: whole when it
 * fits, else its excerpt and the file's path. The file is named for `name` and the text's digest, so the same answer
 * again (a retried call) is the same file. Without a folder, or one that can't be written, the reply says the rest
 * wasn't kept.
 */
export async function retainText(text: string, folder: string | undefined, name: string, options: { budget?: RetainBudget; excerpt?: Excerpter } = {}): Promise<string> {
  if (fitsReply(text, options.budget)) return text
  const saved = await saveOutput(text, folder, name)
  return "file" in saved ? retainedReply(text, saved.file, options) : retainedReply(text, undefined, { ...options, unkept: saved.unkept })
}

/** JSON and plain text have different previews but keep the same complete file. */
export async function saveOutput(text: string, folder: string | undefined, name: string): Promise<{ file: string } | { unkept: string }> {
  return publish(text, folder, name, "txt", createHash("sha256").update(text).digest("hex").slice(0, 12))
}

/** A searchable snapshot of exactly the scrubbed lines returned, including duplicates and blank lines. */
export async function retainLogLines(text: string, folder: string | undefined, excerpt: Excerpter): Promise<string> {
  if (fitsReply(text)) return text
  const lines = text.split("\n")
  const jsonl = lines.map((line, index) => JSON.stringify({ line: index + 1, text: line })).join("\n") + "\n"
  const sha256 = createHash("sha256").update(jsonl).digest("hex")
  const saved = await publish(jsonl, folder, "app_logs", "jsonl", sha256)
  if ("unkept" in saved) return retainedReply(text, undefined, { excerpt, unkept: saved.unkept })
  return JSON.stringify({ ...saved, format: "jsonl", scope: "returned log lines only", lines: lines.length, bytes: Buffer.byteLength(jsonl), sha256 })
}

async function publish(text: string, folder: string | undefined, name: string, extension: string, digest: string): Promise<{ file: string } | { unkept: string }> {
  if (!folder) return { unkept: "this conversation has no scratch folder" }
  const outputs = join(folder, "tool-output")
  const file = join(outputs, `${name.replace(/[^\w.-]+/g, "-").slice(0, 60) || "output"}-${digest}.${extension}`)
  // A concurrent reader of the same digest must never see a partial write.
  const temp = join(outputs, randomUUID())
  try {
    await mkdir(outputs, { recursive: true, mode: 0o700 })
    await writeFile(temp, text, { flag: "wx", mode: 0o600 })
    await rename(temp, file)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    return { unkept: `writing it to ${file} failed (${error instanceof Error ? error.message : String(error)})` }
  }
  return { file }
}
