import { readFileSync } from "node:fs"
import { z } from "zod"
import { withFileLockSync } from "../base/file-lock.js"
import { hostWarn } from "../base/host-log.js"
import { publishFileSync } from "../base/published-files.js"
import { newsBatch, sharedBlock, SHARED_HEAD } from "../contracts/shared-notes.js"
import { namedUuid } from "./cloud-moves.js"
import type { LeadNotes } from "./lead-notes.js"

// A timestamp alone cannot acknowledge part of a tie, or two requests taken out of order.
// Keep identities, never another copy of the words. The file holds at most 150 eligible
// lines across the three sections. Old attempts falling out can only cause a repeat.
const LIMIT = 300
const Receipts = z.object({
  heard: z.array(z.string()),
  pending: z.array(z.object({ request: z.string(), block: z.string(), ids: z.array(z.string()) })),
})
type Receipts = z.infer<typeof Receipts>

function read(path: string): Receipts {
  try {
    return Receipts.parse(JSON.parse(readFileSync(path, "utf8")))
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return { heard: [], pending: [] }
    throw error
  }
}

/** The host running the Fin owns its receipts. An unreadable record never gets replaced by an empty one. */
function update(notes: LeadNotes, child: string, change: (receipts: Receipts) => boolean): void {
  try {
    const path = `${notes.path(child)}.receipts`
    withFileLockSync(`${path}.lock`, () => {
      const receipts = read(path)
      if (change(receipts)) publishFileSync(path, JSON.stringify(receipts), { foreignFolder: true })
    })
  } catch {
    hostWarn("agents", "couldn't keep shared note receipts", { child })
  }
}

export function prepareNews(notes: LeadNotes, parent: string, child: string, request: string, fresh: readonly { at: number; line: string }[]): string {
  if (!fresh.length) return ""
  const candidates = fresh.map(({ at, line }) => ({ line, id: namedUuid(JSON.stringify([parent, at, line])) }))
  let block = ""
  update(notes, child, receipts => {
    const heard = new Set(receipts.heard)
    const batch = newsBatch(candidates.filter(note => !heard.has(note.id)))
    block = sharedBlock(batch.map(note => note.line))
    if (!block || receipts.pending.some(item => item.request === request)) return false
    receipts.pending.push({ request, block: namedUuid(block), ids: batch.map(note => note.id) })
    receipts.pending = receipts.pending.slice(-LIMIT)
    return true
  })
  return block
}

/** Only a block actually taken on this request counts. Editing it out or canceling leaves every line eligible. */
export function hearNews(notes: LeadNotes, child: string, request: string, text: string): void {
  if (!text.includes(SHARED_HEAD)) return
  update(notes, child, receipts => {
    const attempt = receipts.pending.find(item => item.request === request)
    if (!attempt || !text.split("\n\n").some(part => namedUuid(part) === attempt.block)) return false
    receipts.pending = receipts.pending.filter(item => item !== attempt)
    receipts.heard = [...new Set([...receipts.heard, ...attempt.ids])].slice(-LIMIT)
    return true
  })
}
