import { createReadStream } from "node:fs"
import { createInterface } from "node:readline"
import type { Readable } from "node:stream"
import { createGunzip } from "node:zlib"
import { formatLogLine, LOG_KEEP_DAYS, logSegments, scrubSecrets, type LogLevel } from "@mako/sessions/process-log"
import type { TraceDevice, TraceLine, TraceQuery } from "../contracts/log-trace.js"
import { followHostLog, type HostLogLine } from "./host-log.js"
import { maskWritten } from "./written-mask.js"

/** How many lines one device answers at most: a trace is read by a person, and crosses the account's link. */
export const TRACE_LINE_LIMIT = 5_000
/** An area's window when none is given: the last hour. An id's is every day kept. */
const AREA_WINDOW_MS = 60 * 60_000

const LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) (info|warn|error)\s+(\S+) /

/** A line as it was said, with when: what `RecentLines` holds, written to disk or summarized. */
export interface HeldLogLine extends HostLogLine {
  at: number
}

/** How many of the latest lines a host holds: about the last quarter hour of a busy one. */
export const RECENT_LINES = 5_000

/**
 * The latest lines a host said, held in memory whether its log wrote them or summarized them (`LogBudget`), so a
 * trace here still finds a request's every line for a while. The host makes one and keeps it while it runs.
 */
export class RecentLines {
  readonly #lines: HeldLogLine[] = []
  #start = 0
  readonly #most: number
  readonly #now: () => number

  constructor(options: { most?: number; now?: () => number } = {}) {
    this.#most = options.most ?? RECENT_LINES
    this.#now = options.now ?? Date.now
  }

  /** Holds every line published from now on; returns what stops holding them. */
  follow(): () => void {
    return followHostLog((line) => this.hold({ ...line, at: this.#now() }))
  }

  hold(line: HeldLogLine): void {
    if (this.#lines.length < this.#most) {
      this.#lines.push(line)
      return
    }
    this.#lines[this.#start] = line
    this.#start = (this.#start + 1) % this.#most
  }

  /** Oldest first. */
  lines(): readonly HeldLogLine[] {
    return [...this.#lines.slice(this.#start), ...this.#lines.slice(0, this.#start)]
  }
}

/** The window a query reads, in ms. */
export interface TraceWindow {
  since: number
  until: number
}

/** The window a query reads: what it says, else an id's every kept day or an area's last hour. */
export function traceWindow(query: TraceQuery, now: number): TraceWindow {
  const until = query.until ?? now
  const since = query.since ?? (query.id ? now - LOG_KEEP_DAYS * 86_400_000 : until - AREA_WINDOW_MS)
  return { since, until }
}

/** Why a query can't be read, or undefined: an id short enough to match everything, or nothing to match by. */
export function traceRefusal(query: TraceQuery): string | undefined {
  if (query.id !== undefined && query.id.trim().length < 8) return "An id to trace has 8 characters at least."
  if (query.id === undefined && query.area === undefined) return "Trace an id (a correlation, Thread, conversation or device id) or an area."
  return undefined
}

/** Whether a written line is one the query asks for. */
function matches(text: string, scope: string, query: TraceQuery): boolean {
  if (query.area !== undefined && scope !== query.area) return false
  return query.id === undefined || text.includes(query.id)
}

function parsed(text: string, source: TraceLine["source"]): TraceLine | undefined {
  const found = LINE.exec(text)
  if (!found) return undefined
  // SAFETY: `LINE` admits only `info`, `warn` and `error` where the level goes.
  const level = found[2] as LogLevel
  return { at: Date.parse(found[1]!), level, scope: found[3]!, text, source }
}

async function* fileLines(file: string, compressed: boolean): AsyncGenerator<string> {
  const stream: Readable = compressed ? createReadStream(file).pipe(createGunzip()) : createReadStream(file)
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of lines) yield line
  } finally {
    lines.close()
    stream.destroy()
  }
}

/**
 * The lines of this device's logs a query asks for, oldest first: each log's current file and the rotations whose
 * time overlaps the window, then the lines held in memory that were summarized rather than written. Each line is
 * scrubbed and masked again as it's read, so a line written before a secret was held here leaves masked too.
 */
export async function readTrace(logs: readonly { path: string; source: TraceLine["source"] }[], query: TraceQuery, options: { now?: number; recent?: readonly HeldLogLine[] } = {}): Promise<{ lines: TraceLine[]; truncated: boolean }> {
  const now = options.now ?? Date.now()
  const { since, until } = traceWindow(query, now)
  const limit = Math.min(query.limit ?? TRACE_LINE_LIMIT, TRACE_LINE_LIMIT)
  const found: TraceLine[] = []
  const seen = new Set<string>()
  let truncated = false
  const add = (line: TraceLine) => {
    if (line.at < since || line.at > until || seen.has(line.text)) return
    seen.add(line.text)
    found.push(line)
  }
  for (const log of logs) {
    let startsAt = -Infinity
    for (const segment of await logSegments(log.path)) {
      // A rotation holds lines from the one before it was rotated to its own rotation: one wholly outside is skipped.
      const endsAt = segment.endsAt ?? Infinity
      const from = startsAt
      startsAt = endsAt
      if (endsAt < since || from > until) continue
      try {
        for await (const raw of fileLines(segment.file, segment.compressed)) {
          const line = parsed(raw, log.source)
          if (line && matches(raw, line.scope, query)) add({ ...line, text: maskWritten(scrubSecrets(raw)) })
        }
      } catch {
        // A rotation removed or a compression cut short while it was read: what was read stands.
      }
    }
  }
  // A line the log wrote is in memory too, stamped a moment apart: the same words within two seconds are that line.
  const written = new Map<string, number[]>()
  for (const line of found) written.set(line.text.slice(25), [...written.get(line.text.slice(25)) ?? [], line.at])
  for (const held of options.recent ?? []) {
    const text = maskWritten(formatLogLine(new Date(held.at), held.level, held.scope, held.message, held.fields).trimEnd())
    if (!matches(text, held.scope, query) || written.get(text.slice(25))?.some((at) => Math.abs(at - held.at) < 2_000)) continue
    add({ at: held.at, level: held.level, scope: held.scope, text, source: "memory" })
  }
  found.sort((left, right) => left.at - right.at)
  if (found.length > limit) {
    // The newest are kept: what led to now is what a trace is usually for.
    found.splice(0, found.length - limit)
    truncated = true
  }
  return { lines: found, truncated }
}

/** Every device's lines in one timeline, by each device's clock, each line named for its device. */
export function mergeTraces(devices: readonly { device: string; lines: readonly TraceLine[] }[]): TraceLine[] {
  return devices
    .flatMap(({ device, lines }) => lines.map((line) => ({ ...line, device })))
    .sort((left, right) => left.at - right.at || (left.device ?? "").localeCompare(right.device ?? ""))
}

/** A merged trace as a person reads it: `<time> <device> <line after its time>`, then each device that didn't answer. */
export function formatTrace(lines: readonly TraceLine[], devices: readonly TraceDevice[] = []): string {
  const width = Math.max(4, ...lines.map((line) => (line.device ?? "").length))
  const body = lines.map((line) => `${line.text.slice(0, 24)} ${(line.device ?? "here").padEnd(width)} ${line.text.slice(25)}`)
  const notes = devices.filter((device) => device.outcome !== "read").map((device) => `# ${device.name}: ${device.outcome}${device.reason ? ` (${device.reason})` : ""}`)
  return [...body, ...notes].join("\n")
}
