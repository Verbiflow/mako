import { randomUUID } from "node:crypto"
import { z } from "zod"
import { fitsReply, RETAINED_PREVIEW, saveOutput } from "./retained-output.js"

const Rows = z.lazy(() => z.array(z.record(z.string(), z.unknown())))
type Row = z.infer<typeof Rows>[number]

function priority(row: Row): number {
  const state = row.state
  const standing = state && typeof state === "object" && "kind" in state ? state : undefined
  if (row.pendingQuestions || row.pendingActions || row.custodyActions || row.owes || row.held || (standing && "decision" in standing && standing.decision) || standing?.kind === "blocked") return 0
  if (row.unconfirmed) return 1
  return 2
}

/** Even a single report can exceed the preview. Identify its source and leave its words in the complete file. */
function reference(row: Row) {
  const state = row.state
  const kind = state && typeof state === "object" && "kind" in state ? state.kind : undefined
  const { child, name, under, thread, handle, ref, pendingQuestions, pendingActions, custodyActions, owes, held } = row
  return { child, name, under, thread, handle, ref, pendingQuestions, pendingActions, custodyActions, owes, held, state: kind && { kind }, truncated: true }
}

interface Snapshot {
  owner: string
  expires: number
  chars: number
  pages: Map<string, string>
}

/** One grant, including its stateless HTTP requests. No cursor ever opens a caller-supplied file or runs another list. */
export class AgentListPages {
  private readonly snapshots: Snapshot[] = []
  private readonly folder: () => string | undefined

  constructor(folder: () => string | undefined) {
    this.folder = folder
  }

  read(owner: string, cursor: string): string {
    const text = this.snapshots.find(snapshot => snapshot.expires > Date.now() && snapshot.owner === owner && snapshot.pages.has(cursor))?.pages.get(cursor)
    if (!text) throw new Error("Invalid or expired agents_list cursor. Read the original overflow file or list again without cursor or since.")
    return text
  }

  async first(owner: string, text: string): Promise<string> {
    if (fitsReply(text)) return text
    const reply = z.record(z.string(), z.unknown()).parse(JSON.parse(text))
    const field = ["children", "shiver", "apexes", "threads"].find(key => Array.isArray(reply[key]))
    if (!field) return text
    const rows = Rows.safeParse(reply[field]).data
    if (!rows?.length) return text
    const saved = await saveOutput(text, this.folder(), "agents_list")
    const uncertain = rows.filter(row => row.unconfirmed)
    const counts = { [field]: rows.length, ...(uncertain.length && { unconfirmed: uncertain.length }) }
    const { mark, unchanged, tree, folded, you, apex, next } = reply
    const envelope = {
      overflow: { chars: text.length, ...saved, counts },
      mark, unchanged, tree, folded, you, apex,
      ...("unkept" in saved && uncertain.length && { unconfirmedExample: { name: uncertain[0]!.name, unconfirmed: uncertain[0]!.unconfirmed } }),
    }
    const snapshot: Snapshot = { owner, expires: Date.now() + 30 * 60_000, chars: 0, pages: new Map() }
    const ordered = rows.sort((a, b) => priority(a) - priority(b))
    const referencesOnly = text.length > 1_500_000
    const follow = mark ? "Pass more alone to agents_list before using mark as since." : "Pass more alone to agents_list."
    const reserved = Math.max(JSON.stringify(next ?? "").length, JSON.stringify(follow).length)
    let cursor = ""
    let first = ""
    let offset = 0
    while (offset < ordered.length) {
      const more = { cursor: randomUUID() }
      const header = { ...envelope, offset }
      let room = RETAINED_PREVIEW - reserved - JSON.stringify({ ...header, more, next: "", [field]: [] }).length
      const page = []
      while (offset < ordered.length) {
        const row = referencesOnly ? reference(ordered[offset]!) : ordered[offset]!
        const size = JSON.stringify(row).length + 1
        if (size > room) {
          if (page.length) break
          const short = reference(ordered[offset]!)
          if (JSON.stringify(short).length > room) return text
          page.push(short)
          offset++
          break
        }
        page.push(row)
        room -= size
        offset++
      }
      const output = JSON.stringify({ ...header, [field]: page, ...(offset < ordered.length ? { more, next: follow } : { next }) })
      if (cursor) {
        snapshot.pages.set(cursor, output)
        snapshot.chars += output.length
      } else first = output
      cursor = more.cursor
    }
    // Bound memory even on a resident grant. A displaced cursor fails explicitly, never resuming against newer rows.
    if (snapshot.chars > 2_000_000) return text
    this.snapshots.push(snapshot)
    let chars = this.snapshots.reduce((sum, held) => sum + held.chars, 0)
    while (this.snapshots.length && (chars > 2_000_000 || this.snapshots.length > 8 || this.snapshots[0]!.expires <= Date.now()))
      chars -= this.snapshots.shift()!.chars
    return first
  }
}
