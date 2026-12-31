import { readerPhase } from "../base/worker-evidence.js"
import { open, readdir, stat } from "node:fs/promises"
import { join } from "node:path"
import { oneFilePerRecord, plainRecordPath, recordChunks, recordEncoding, statRecord } from "@mako/sessions/record-files"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import { objectValue, stringValue } from "../base/json-values.js"
import type { HarnessTokens } from "@mako/sessions/harnesses"
import type { UsageTokenCounts } from "./pricing.js"
import type { CostEstimate, UnitSpend } from "../contracts/usage-ledger.js"

/**
 * What every reader of a harness's usage records shares: which files it
 * reads, from where the last read stopped, and one event per model call,
 * keyed so a call read twice counts once.
 */

/** The days a usage summary covers, today included: its longest window, which is what the ledger keeps. */
export const DAYS = 90

/** A line longer than this is reported unread rather than held in memory. */
export const MAX_LINE_BYTES = 64 * 1024 * 1024

const NEWLINE = 0x0a

export interface FileCandidate {
  path: string
  /** The file's identity on disk: a replaced file is read from its start, a moved one from where it stopped. */
  identity: string
  mtimeMs: number
  size: number
}

export interface UsageEvent extends UsageTokenCounts {
  /** Presence survives normalization to zero. Positive counts are always evidence, even in older ledgers. */
  readKnown?: boolean
  writeKnown?: boolean
  /** A store's own modification time for this record, where available. */
  revision?: number
  key: string
  source: string
  session: string
  timestamp: string
  model: string
  cwd: string
  reportedCost?: number
  /** Mako's estimate made when the call was recorded, kept so a newer price table never reprices it. */
  estimate?: CostEstimate
  /** What the harness billed the call in a unit of its own (Devin's credits), never money. */
  billed?: UnitSpend
  /** The harness says its own record of this usage misses some calls, so the counts may be low. */
  incomplete?: boolean
}

/** Which lines are worth decoding. */
interface LineScreen {
  /** Lines holding none of these strings are skipped without being decoded. */
  needles: readonly string[]
  /**
   * The needles sit in a line's first this many bytes, where the format puts
   * the record's type, so the rest of a long line is never searched: lines
   * are found by their newlines alone. A needle further in is not seen.
   */
  within?: number
}

/**
 * One append-only JSONL format. A file is read once and then from where the
 * last read stopped, so its state is kept between reads and must be JSON.
 */
export interface JsonlReader<State extends JsonValue> extends LineScreen {
  /** The state the file's first line starts from. */
  start(file: FileCandidate): State
  /** Validates a persisted cursor's state before this reader continues from it. */
  restore(state: JsonValue): State
  /** One line's events; it may change `state`, which the file's next line and next read continue from. */
  line(line: string, state: State, file: FileCandidate): UsageEvent | UsageEvent[] | null | undefined
}

/** What one harness's records add to a usage summary; see `ProviderUsageHistory`. */
export interface UsageScan {
  /** The user's home, under which each harness keeps its own store. */
  homeRoot: string
  /** The environment Mako launches harnesses with: a store moved by the harness's own variable is read where it moved. */
  env: NodeJS.ProcessEnv
  /** Mako's own folder for the user (`HostEnvironment.userRoot`), where Mako places a harness's store: Cursor's SDK agents. An isolated host's is its data root. */
  userRoot: string
  /** The harness's name as the usage table shows it; keys start with it. */
  source: string
  /** Epoch ms of the summary's first day: older records are not read. */
  since: number
  /** One model call's usage; a key read again keeps the larger counts. */
  record(event: UsageEvent): void
  /** Reads every `.jsonl` file under `roots` (named `name`, when given) changed since `since`. */
  jsonl<State extends JsonValue>(roots: readonly string[], reader: JsonlReader<State>, name?: string): Promise<void>
  /**
   * A store read by query rather than by file. `read` gets where its last
   * read stopped and returns where this one did; records it repeats merge.
   */
  store(id: string, read: (cursor: number | undefined) => Promise<number | undefined>): Promise<void>
  /** Records that could not be read; the summary says some are missing. */
  unreadable(path: string, reason: string): void
}

/**
 * Reads what a harness's own store says its sessions spent. A harness whose
 * store keeps no token counts declares none; the usage table then shows
 * what Mako measured while running it.
 */
export interface ProviderUsageHistory {
  provider: string
  /** Records its calls since `scan.since`, through `scan.jsonl` or `scan.store` so a summary reads only what changed. */
  scan(scan: UsageScan): Promise<void>
}

/**
 * Every `.jsonl` record under `roots` modified at or after `since`, in any
 * encoding (`record-files.ts`) and sized in plain bytes, newest first; a
 * hard-linked file once.
 */
export async function discover(roots: readonly string[], since: number, name?: string): Promise<FileCandidate[]> {
  const files: FileCandidate[] = []
  const seen = new Set<string>()
  const walk = async (root: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      return
    }
    const records: string[] = []
    for (const entry of entries) {
      const path = join(root, entry.name)
      if (entry.isDirectory()) {
        await walk(path)
        continue
      }
      const plain = plainRecordPath(entry.name)
      if (entry.isFile() && plain.endsWith(".jsonl") && (!name || plain === name)) records.push(path)
    }
    for (const path of oneFilePerRecord(records)) {
      try {
        const info = await stat(path)
        if (info.mtimeMs < since) continue
        const identity = info.ino === 0 ? `path:${path}` : `${info.dev}:${info.ino}:${info.birthtimeMs}`
        if (seen.has(identity)) continue
        seen.add(identity)
        const record = await statRecord(path, info)
        if (record) files.push({ path, identity, mtimeMs: info.mtimeMs, size: record.bytes })
      } catch {
        // One unreadable transcript must not hide the rest of local history.
      }
    }
  }
  for (const root of roots) await walk(root)
  return files.sort((left, right) => right.mtimeMs - left.mtimeMs || right.path.localeCompare(left.path))
}

interface AppendedRead {
  /** The offset after the last complete line read; the next read starts here. */
  end: number
  /** Lines over `MAX_LINE_BYTES` holding a needle, skipped: usage left unread. */
  oversized: number
}

/**
 * A line that runs past the chunk it began in. Its pieces are joined only
 * if it holds a needle; past `MAX_LINE_BYTES` they are dropped and only
 * whether it held one is kept. Screened by its head alone, a line whose
 * head holds no needle keeps none of its pieces.
 */
class LongLine {
  private pieces: Buffer[] = []
  private bytes = 0
  private tail: Buffer = Buffer.alloc(0)
  private head: Buffer = Buffer.alloc(0)
  private readonly patterns: readonly Buffer[]
  private readonly overlap: number
  private readonly within: number | undefined
  matches = false
  overlong = false

  constructor(patterns: readonly Buffer[], overlap: number, within: number | undefined) {
    this.patterns = patterns
    this.overlap = overlap
    this.within = within
  }

  get empty(): boolean {
    return this.bytes === 0 && !this.overlong
  }

  add(piece: Buffer): void {
    if (this.within !== undefined) this.screenHead(piece, this.within)
    else this.screen(piece)
    if (this.overlong) return
    if (this.within !== undefined && this.head.length >= this.within && !this.matches) {
      this.bytes += piece.length
      this.pieces = []
      return
    }
    this.bytes += piece.length
    if (this.bytes > MAX_LINE_BYTES) {
      this.overlong = true
      this.pieces = []
    } else this.pieces.push(Buffer.from(piece))
  }

  private screenHead(piece: Buffer, within: number): void {
    if (this.head.length >= within) return
    this.head = Buffer.concat([this.head, piece.subarray(0, within - this.head.length)])
    this.matches = holds(this.head, this.patterns)
  }

  private screen(piece: Buffer): void {
    if (!this.matches) {
      const seam = this.tail.length ? Buffer.concat([this.tail, piece.subarray(0, this.overlap)]) : undefined
      this.matches = holds(piece, this.patterns) || (seam !== undefined && holds(seam, this.patterns))
    }
    if (this.overlap) {
      const joined = piece.length >= this.overlap ? piece : Buffer.concat([this.tail, piece])
      this.tail = Buffer.from(joined.subarray(Math.max(joined.length - this.overlap, 0)))
    }
  }

  text(): string {
    readerPhase("join", this.bytes)
    const joined = Buffer.concat(this.pieces, this.bytes)
    readerPhase("decode", this.bytes)
    const text = joined.toString("utf8")
    readerPhase("parse", this.bytes)
    return text
  }
}

function holds(data: Buffer, patterns: readonly Buffer[]): boolean {
  return patterns.some((pattern) => data.includes(pattern))
}

/**
 * Visits each complete line from `start` holding one of `needles`, in file
 * order, decoding only those. A last line without its newline is still
 * being written unless it parses, so it is left for the next read.
 */
export async function readAppended(
  path: string,
  start: number,
  { needles, within }: LineScreen,
  visit: (line: string) => void
): Promise<AppendedRead> {
  const patterns = needles.map((needle) => Buffer.from(needle))
  const overlap = Math.max(0, ...patterns.map((pattern) => pattern.length - 1))
  const handle = recordEncoding(path) === "plain" ? await open(path, "r") : undefined
  let position = start
  let end = start
  let oversized = 0
  let line = new LongLine(patterns, overlap, within)
  try {
    for await (const chunk of recordChunks(path, start, Number.MAX_SAFE_INTEGER, handle)) {
      const data = chunk.bytes
      const bytesRead = data.length
      position = chunk.at + bytesRead
      const first = data.indexOf(NEWLINE)
      if (first < 0) {
        line.add(data)
        continue
      }
      let from = 0
      if (!line.empty) {
        line.add(data.subarray(0, first))
        if (line.matches && line.overlong) oversized += 1
        else if (line.matches) visit(line.text())
        line = new LongLine(patterns, overlap, within)
        from = first + 1
      }
      const last = data.lastIndexOf(NEWLINE)
      if (within === undefined) matchingLines(data, from, last + 1, patterns, visit)
      else headedLines(data, from, last + 1, patterns, within, visit)
      end = position - (bytesRead - last - 1)
      if (last + 1 < bytesRead) line.add(data.subarray(last + 1))
    }
    if (!line.empty && line.matches && !line.overlong) {
      const text = line.text()
      if (parseObject(text)) {
        visit(text)
        end = position
      }
    }
  } finally {
    await handle?.close()
  }
  return { end, oversized }
}

/** The lines in `data[from, to)` holding a pattern, in order; `to` follows a newline. */
function matchingLines(data: Buffer, from: number, to: number, patterns: readonly Buffer[], visit: (line: string) => void): void {
  const next = patterns.map((pattern) => data.indexOf(pattern, from))
  let cursor = from
  for (;;) {
    let at = -1
    for (let index = 0; index < patterns.length; index += 1) {
      if (next[index] >= 0 && next[index] < cursor) next[index] = data.indexOf(patterns[index], cursor)
      if (next[index] >= 0 && next[index] < to && (at < 0 || next[index] < at)) at = next[index]
    }
    if (at < 0) return
    const lineStart = data.lastIndexOf(NEWLINE, at) + 1
    const lineEnd = data.indexOf(NEWLINE, at)
    visit(data.toString("utf8", lineStart, lineEnd))
    cursor = lineEnd + 1
  }
}

/** The lines in `data[from, to)` whose first `within` bytes hold a pattern, in order; `to` follows a newline. */
function headedLines(data: Buffer, from: number, to: number, patterns: readonly Buffer[], within: number, visit: (line: string) => void): void {
  for (let start = from; start < to;) {
    const end = data.indexOf(NEWLINE, start)
    if (holds(data.subarray(start, Math.min(end, start + within)), patterns)) visit(data.toString("utf8", start, end))
    start = end + 1
  }
}

export function parseObject(line: string): JsonObject | undefined {
  try {
    const value: JsonValue = JSON.parse(line)
    return objectValue(value)
  } catch {
    return undefined
  }
}

/** A harness's tokens as a usage record counts them, which keeps no reasoning split. */
export function usageCounts(tokens: HarnessTokens, read?: number | null, write?: number | null): UsageTokenCounts & Pick<UsageEvent, "readKnown" | "writeKnown"> {
  return {
    input: tokens.input, output: tokens.output, cacheRead: tokens.cacheRead, cacheWrite: tokens.cacheWrite,
    ...read != null && { readKnown: true },
    ...write != null && { writeKnown: true },
  }
}

export function fingerprint(
  timestamp: string,
  model: string | undefined,
  usage: UsageTokenCounts
): string {
  return `${timestamp}:${model ?? "unknown"}:${usage.input},${usage.output},${usage.cacheRead},${usage.cacheWrite}`
}

export function tokenTotal(usage: UsageTokenCounts): number {
  return usage.input + usage.output + usage.cacheRead + usage.cacheWrite
}

export function validTimestamp(
  value: JsonValue | undefined,
  fallbackTime: number
): string {
  const timestamp = stringValue(value)
  if (timestamp && !Number.isNaN(Date.parse(timestamp)))
    return new Date(timestamp).toISOString()
  return new Date(fallbackTime).toISOString()
}

export async function yieldToMain(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}
