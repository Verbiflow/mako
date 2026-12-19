import { appendFileSync, createReadStream, createWriteStream, mkdirSync, renameSync, statSync } from "node:fs"
import { appendFile, mkdir, readdir, rename, rm, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { pipeline } from "node:stream/promises"
import { createGzip } from "node:zlib"
import { makoUserRoot } from "./mako-root.js"

/**
 * A detached process's durable record of what it did, one line each:
 * `ISO level scope message key=value…`.
 *
 * The host (`@mako/host/base/host-log`) and the shared sync reader
 * (`daemon-main.ts`) are both spawned with their stdio ignored, so this is
 * the only place either can say why it stopped. Both write through here, so
 * the format, the bound and the scrub are one.
 *
 * Kept by days, bounded by size: when the file passes `maxBytes` it becomes
 * `<path>.<UTC stamp>` and is then compressed to `<path>.<UTC stamp>.gz` off the
 * writer's path. Rotations older than `keepDays` go, and the oldest go first
 * while all of them together pass `keepBytes`. With one 4 MB backup a busy Mac
 * kept six hours and a Windows PC three, so nothing from yesterday could be
 * read (`docs/tracing.md`). Writes are serialized and never throw; a logging
 * failure must not fail the process.
 *
 * Nothing secret belongs here. Callers pass explicit fields, never an
 * environment, a header list or a request body; messages and fields are
 * scrubbed of bearer tokens and `token=` style values before they are written.
 */
export type LogLevel = "info" | "warn" | "error"
export type LogFieldValue = string | number | boolean | null | undefined
export type LogFields = Record<string, LogFieldValue>

export interface ProcessLog {
  readonly path: string
  write(level: LogLevel, scope: string, message: string, fields?: LogFields): void
  /**
   * Writes the line now, synchronously, with every line still queued before
   * it: a process's last words, from an `exit` or `uncaughtException`
   * handler where nothing awaited would run.
   */
  writeNow(level: LogLevel, scope: string, message: string, fields?: LogFields): void
  /** Resolves once every line written so far is on disk. */
  flush(): Promise<void>
}

export const LOG_MAX_BYTES = 4 * 1024 * 1024
/** How long rotations are kept: a week at least, so yesterday and last week's evening can be read. */
export const LOG_KEEP_DAYS = 14
/**
 * What every compressed rotation of one log may take together. A busy Mac wrote about 30 MB of lines a day, which
 * compress to about 3 MB, so 14 days fit with room for a bad day; a flood stops at this and drops the oldest first.
 */
export const LOG_KEEP_BYTES = 96 * 1024 * 1024
const FIELD_LIMIT = 1_200

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g,
  /\b(token|key|secret|password|authorization)=([^\s&"']+)/gi,
]

/** Provider stderr can echo a launch header; keep the shape, drop the value. */
export function scrubSecrets(text: string): string {
  return text
    .replace(SECRET_PATTERNS[0]!, "Bearer …")
    .replace(SECRET_PATTERNS[1]!, (_match, name: string) => `${name}=…`)
}

/** A field named for a secret is written as `…` whatever it holds: a caller that passed one by mistake leaks nothing. */
const SECRET_FIELD = /^(token|accessToken|refreshToken|idToken|secret|clientSecret|password|apiKey|cookie|credentials?|privateKey|bearer)$/i

function fieldText(value: LogFieldValue): string {
  if (value === undefined || value === null) return "-"
  const text = scrubSecrets(String(value)).replace(/\s+/g, " ").trim()
  const bounded = text.length > FIELD_LIMIT ? `${text.slice(0, FIELD_LIMIT)}…` : text
  return /[\s"=]/.test(bounded) || bounded === "" ? JSON.stringify(bounded) : bounded
}

export function formatLogLine(
  at: Date,
  level: LogLevel,
  scope: string,
  message: string,
  fields?: LogFields
): string {
  const head = `${at.toISOString()} ${level.padEnd(5)} ${scope} ${scrubSecrets(message).replace(/\s+/g, " ").trim()}`
  const tail = Object.entries(fields ?? {})
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${SECRET_FIELD.test(key) ? "…" : fieldText(value)}`)
  return `${[head, ...tail].join(" ")}\n`
}

export interface ProcessLogOptions {
  /** The current file's size at which it rotates. */
  maxBytes?: number
  /** How many days of rotations are kept. */
  keepDays?: number
  /** What the compressed rotations may take together. */
  keepBytes?: number
  now?: () => Date
}

export function openProcessLog(path: string, options: ProcessLogOptions = {}): ProcessLog {
  const maxBytes = options.maxBytes ?? LOG_MAX_BYTES
  const now = options.now ?? (() => new Date())
  const keep = { days: options.keepDays ?? LOG_KEEP_DAYS, bytes: options.keepBytes ?? LOG_KEEP_BYTES }
  /** Compressing and pruning, one pass at a time, never on a write's path; a pass asked for while one runs runs after. */
  let tidying: Promise<void> | undefined
  let tidyAgain = false
  const tidy = () => {
    if (tidying) {
      tidyAgain = true
      return
    }
    tidying = tidyRotations(path, now().getTime(), keep).catch(() => undefined).finally(() => {
      tidying = undefined
      if (!tidyAgain) return
      tidyAgain = false
      tidy()
    })
  }
  /** The name the current file takes as it rotates, unique even for two rotations in one millisecond. */
  const rotatedName = () => `${path}.${rotationStamp(now())}`
  /** Lines written but not yet appended, oldest first: `writeNow` takes them along. */
  const pending: string[] = []
  let queue: Promise<void> = Promise.resolve()

  const appendNow = (text: string) => {
    let size = 0
    try {
      size = statSync(path).size
    } catch {
      // No file yet.
    }
    if (size > 0 && size + text.length > maxBytes) rotateNow()
    appendFileSync(path, text, "utf8")
  }
  const rotateNow = () => {
    try {
      renameSync(path, uniqueName(rotatedName()))
    } catch {
      // Held by another program on Windows: the lines go on into the current file, which rotates at the next write.
    }
  }

  /** Moves each time `writeNow` takes every pending line: an append under way then leaves `pending` alone. */
  let taken = 0

  const appendNext = async () => {
    if (!pending.length) return
    await mkdir(dirname(path), { recursive: true })
    // Every line pending goes as one append, off the caller's thread: appended a line at a time on it, each was a
    // stat and a write the host's loop waited on, 100 to 280 ms on a busy disk. The lines stay pending until they're
    // written, so `writeNow` takes any still under way: an exit can write a line twice, never lose one.
    if (!pending.length) return
    const before = taken
    let lines = 0
    try {
      let size = await stat(path).then((found) => found.size, () => 0)
      if (taken !== before || !pending.length) return
      if (size > 0 && size + pending[0]!.length > maxBytes) {
        // A rename refused (a reader holding the file on Windows) leaves the lines going to the current file, past its
        // bound for a moment; the next append tries again. Nothing waits for the compression.
        const rotated = await rename(path, uniqueName(rotatedName())).then(() => true, () => false)
        if (rotated) {
          size = 0
          tidy()
        }
      }
      if (taken !== before) return
      // As many lines as the file has room for, and one at least: the rest go with the next append, after its rotation.
      let length = 0
      while (lines < pending.length && (lines === 0 || size + length + pending[lines]!.length <= maxBytes)) length += pending[lines++]!.length
      await appendFile(path, pending.slice(0, lines).join(""), "utf8")
    } finally {
      // Written or not, they are done with: lines a failing disk refuses aren't kept to be tried forever.
      if (taken === before) pending.splice(0, lines)
    }
  }

  // A rotation the last process left uncompressed, a legacy `.1`, and days past keeping, from before this start.
  tidy()

  return {
    path,
    write(level, scope, message, fields) {
      pending.push(formatLogLine(now(), level, scope, message, fields))
      queue = queue.then(appendNext).catch(() => undefined)
    },
    writeNow(level, scope, message, fields) {
      pending.push(formatLogLine(now(), level, scope, message, fields))
      const text = pending.splice(0).join("")
      taken += 1
      try {
        mkdirSync(dirname(path), { recursive: true })
        appendNow(text)
      } catch {
        // Last words that can't be written are lost, never thrown.
      }
    },
    flush: async () => {
      await queue
      while (tidying) await tidying
    },
  }
}

/** `2026-12-18T18:16:24.116Z` as `20261218T181624116Z`: sorts as time does, and is a file name on Windows too. */
export function rotationStamp(at: Date): string {
  return at.toISOString().replace(/[-:.]/g, "")
}

const STAMP = /^(\d{8}T\d{9}Z)(?:-(\d+))?(\.gz)?$/

/** When a rotation's stamp says it was rotated, in ms; its last line is no later. */
function stampTime(stamp: string): number {
  const [, y, mo, d, h, mi, s, ms] = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/.exec(stamp) ?? []
  return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), Number(ms))
}

/** `name`, or `name-<n>` when two rotations land in one millisecond. */
function uniqueName(name: string): string {
  const taken = (candidate: string) => [candidate, `${candidate}.gz`].some((each) => {
    try {
      statSync(each)
      return true
    } catch {
      return false
    }
  })
  let candidate = name
  for (let count = 1; taken(candidate); count += 1) candidate = `${name}-${count}`
  return candidate
}

/** One file of a log: the current one, or a rotation, with when its last line was written at the latest. */
export interface LogSegment {
  file: string
  /** When it was rotated, so no line in it is later; absent for the current file. */
  endsAt?: number
  compressed: boolean
  bytes: number
}

/** Every file of the log at `path`, oldest first, the current file last: what a reader of its days reads. */
export async function logSegments(path: string): Promise<LogSegment[]> {
  const folder = dirname(path)
  const name = basename(path)
  const entries = await readdir(folder).catch((): string[] => [])
  const rotations: LogSegment[] = []
  for (const entry of entries) {
    if (!entry.startsWith(`${name}.`)) continue
    const rest = entry.slice(name.length + 1)
    const found = STAMP.exec(rest)
    const legacy = rest === "1"
    if (!found && !legacy) continue
    const file = join(folder, entry)
    const facts = await stat(file).catch(() => undefined)
    if (!facts) continue
    rotations.push({ file, endsAt: found ? stampTime(found[1]!) : facts.mtimeMs, compressed: !!found?.[3], bytes: facts.size })
  }
  rotations.sort((left, right) => left.endsAt! - right.endsAt! || left.file.localeCompare(right.file))
  const current = await stat(path).catch(() => undefined)
  return current ? [...rotations, { file: path, compressed: false, bytes: current.size }] : rotations
}

/**
 * Compresses every rotation still plain (one this process just made, one an exit left, a legacy `.1`), then drops
 * those past `keep.days` and, oldest first, those past `keep.bytes` together.
 */
async function tidyRotations(path: string, now: number, keep: { days: number; bytes: number }): Promise<void> {
  for (const segment of await logSegments(path)) {
    if (segment.compressed || segment.endsAt === undefined) continue
    let plain = segment.file
    if (plain === `${path}.1`) {
      // The one backup older builds kept: named for when it was last written, then compressed like the rest.
      const named = uniqueName(`${path}.${rotationStamp(new Date(segment.endsAt))}`)
      if (!(await rename(plain, named).then(() => true, () => false))) continue
      plain = named
    }
    const partial = `${plain}.gz.partial`
    try {
      await pipeline(createReadStream(plain), createGzip(), createWriteStream(partial))
      await rename(partial, `${plain}.gz`)
      await rm(plain, { force: true })
    } catch {
      await rm(partial, { force: true })
    }
  }
  const rotations = (await logSegments(path)).filter((segment) => segment.compressed)
  const oldest = now - keep.days * 86_400_000
  let total = rotations.reduce((sum, segment) => sum + segment.bytes, 0)
  for (const segment of rotations) {
    if (segment.endsAt! >= oldest && total <= keep.bytes) break
    await rm(segment.file, { force: true })
    total -= segment.bytes
  }
}

/**
 * The shared sync reader's log: one reader per user, serving every profile's
 * host, so it lives with the user's other shared state rather than in any
 * profile's data root. Its fatal-error reports go to `syncdReportsPath`.
 */
export function syncdLogPath(userRoot = makoUserRoot()): string {
  return join(userRoot, "logs", "syncd.log")
}

/** Where the reader's Node diagnostic reports go when V8 or Node aborts it (out of memory, a fatal error). */
export function syncdReportsPath(userRoot = makoUserRoot()): string {
  return join(userRoot, "logs", "syncd-reports")
}
