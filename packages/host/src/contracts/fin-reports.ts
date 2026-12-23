import { z } from "zod"
import { ArtifactSchema, ReportStatusSchema } from "./agents.js"
import { ASK_OPTIONS, AskOptionSchema } from "./native-agents.js"

/**
 * One Fin's report as its Apex's wake carried it, for the person to read: the record the digest's line was written
 * from, never the digest's words. Which Fin (its Thread, name and harness), what it did, the line the digest gave
 * it, and for an ask its question, options and recommendation; for a finished one what it made.
 */
const FinReportCardSchema = z.lazy(() => z.object({
  /** The report's own ID, which a Fin's open ask for the person carries too (`FinAsk.id`). */
  report: z.string().min(1).max(600),
  fin: z.string().min(1).max(200),
  name: z.string().min(1).max(400),
  harness: z.string().min(1).max(100).optional(),
  /** Another top-level Thread's reply to a message this one sent it, not a Fin's report. */
  apex: z.literal(true).optional(),
  status: ReportStatusSchema,
  /** Its turn ended without a result (`Report.unfinished`); its status is `failed`. A build before this reads the words. */
  unfinished: z.literal(true).optional(),
  /** What it said, as one paragraph: the question for an ask, the first paragraph of its summary for the rest. */
  line: z.string().max(4_000),
  options: z.array(AskOptionSchema).max(ASK_OPTIONS).optional(),
  recommended: z.number().int().nonnegative().optional(),
  artifacts: z.array(ArtifactSchema).max(64).optional(),
  /** Its Apex left the question to the person, or it was the person's from the start. */
  forPerson: z.literal(true).optional(),
  /** A done report's question: who decides it (`decisionOn`), so the card reads "finished · needs you" for the person's. */
  decides: z.enum(["lead", "person"]).optional(),
  /** What it waits on outside its tree, in words (`waitingWords`): "waiting on #412 checks". */
  waiting: z.string().max(1_000).optional(),
}).strict())
export type FinReportCard = z.infer<typeof FinReportCardSchema>

/** The most cards one wake carries; a digest of more notices than this goes as wakes of this many (`nextBatch`). */
export const FIN_REPORTS_MAX = 64
const BlockSchema = z.lazy(() => z.object({ version: z.literal(1), reports: z.array(FinReportCardSchema).min(1).max(FIN_REPORTS_MAX) }).strict())
const OPEN = "\n\n<mako-reports>\n"
const CLOSE = "\n</mako-reports>"
const MAX_BLOCK = 256 * 1024

/**
 * The digest with its reports as data after it, the way a prompt carries its attachments (`appendPromptAttachments`):
 * the person's cards of them. The words stand whole without it, which is what the harness is sent (`withoutFinReports`).
 */
export function appendFinReports(text: string, reports: readonly FinReportCard[]): string {
  const cards = reports.flatMap((report) => {
    const read = FinReportCardSchema.safeParse(report)
    return read.success ? [read.data] : []
  }).slice(0, FIN_REPORTS_MAX)
  if (!cards.length) return text
  const block = JSON.stringify({ version: 1, reports: cards }).replaceAll("<", "\\u003c")
  if (block.length > MAX_BLOCK) return text
  return `${text}${OPEN}${block}${CLOSE}`
}

/**
 * What a harness is sent of a message: its words without the reports' block, which is the person's cards of them and
 * says nothing the words above it don't (`digest` writes every report's words and IDs in full). The block was 57% of
 * the characters of 2,612 wakes leads' models read (2026-12-22). A block folded into another message's words, so not
 * at the very end, goes too: each is one JSON line between its own tags, its `<` escaped.
 */
export function withoutFinReports(text: string): string {
  if (!text.includes(OPEN)) return text
  let out = ""
  let from = 0
  for (let start = text.indexOf(OPEN); start >= 0; start = text.indexOf(OPEN, from)) {
    const end = text.indexOf(CLOSE, start + OPEN.length)
    if (end < 0) break
    out += text.slice(from, isBlock(text.slice(start + OPEN.length, end)) ? start : end + CLOSE.length)
    from = end + CLOSE.length
  }
  return out + text.slice(from)
}

/** Whether these are a block's own JSON line. */
function isBlock(json: string): boolean {
  if (json.includes("\n")) return false
  try {
    return BlockSchema.safeParse(JSON.parse(json)).success
  } catch {
    return false
  }
}

/** A wake's words and the reports it carried as data. */
interface FinReportsRead {
  text: string
  reports: FinReportCard[]
}

/** Only a complete, valid block at the very end is data; anything else stays words. */
export function readFinReports(text: string): FinReportsRead {
  const unchanged = { text, reports: [] }
  if (!text.endsWith(CLOSE)) return unchanged
  const start = text.lastIndexOf(OPEN)
  if (start < 0) return unchanged
  const json = text.slice(start + OPEN.length, -CLOSE.length)
  if (json.length > MAX_BLOCK) return unchanged
  try {
    const parsed = BlockSchema.safeParse(JSON.parse(json))
    return parsed.success ? { text: text.slice(0, start), reports: parsed.data.reports } : unchanged
  } catch {
    return unchanged
  }
}
