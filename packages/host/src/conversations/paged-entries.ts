import { DatabaseSync, type StatementSync } from "node:sqlite"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import type { Entry } from "@mako/sessions/entries"
import type { LiveRequest } from "../contracts/live-conversations.js"
import type { Measured } from "../contracts/residency.js"

/**
 * A conversation's entries whose content the host reads back from its
 * journal instead of holding.
 *
 * The journal keeps every one of Mako's live blocks as a row (`blocks`) and,
 * when it needs a copy, every entry of its history (`base_entries`). A
 * sweep can also page restored entries into temporary rows until then.
 * A finished turn's entry is paged:
 * the host's arrays hold a copy of it whose short fields (its type, id,
 * request, status, a call's name, a stream's place) stay, and whose long
 * ones (text, a call's input and output) are read back from its row when
 * something reads them. A paged entry is an entry: JSON, spreads, deep
 * equality and every reader see the same fields with the same values, so
 * nothing that reads the history needs to know. What memory holds of a
 * conversation of 150MB is then its last turns and about a hundred bytes an
 * entry.
 *
 * A row a paged entry reads is never written over under it: before the
 * journal writes or drops a row, the entry paged from it takes its content
 * back (`detach`). Once the journal closes, its paged entries still read
 * through a read-only connection until the last is collected; only then are
 * the rows written ahead dropped and the file compacted.
 *
 * A finished request is paged the same way, by its row in `requests`: its
 * words (`text`, `displayText`), most of what a long Thread's thousands of
 * requests hold, are read back, and the first `HEAD_CHARS` of its text stay
 * for the passes that read every request's opening (`textStartsWith`).
 */

/** The journal table a paged entry is read back from: Mako's live blocks, or the history's entries. */
export type PagedTable = "blocks" | "base"

/** Where a pager reads rows: the journal's own connection while it is open. */
export interface PagedRows {
  /** Row `row` of `table` as the entry it holds now, as JSON; undefined when there is none. */
  read(table: PagedTable, row: number): string | undefined
  /** Request `id`'s row in `requests` as the request it holds now, as JSON; undefined when there is none. */
  readRequest(id: string): string | undefined
  /** Ordered history rows for one synchronous comparison slice. */
  baseRange?(ids: readonly number[]): Iterable<unknown>
  close?(): void
}

/** What a pager pages: an entry, or a finished request. */
type Pageable = Entry | LiveRequest

/** A field at most this long, as JSON, stays on a paged entry: kinds, ids, statuses, names, a stream's or a record's place. */
const INLINE_CHARS = 160
/** Fields that stay whatever they hold: a paged entry is checked against its row by them. */
const ALWAYS_INLINE = new Set(["type", "id"])
/** Rows a pager keeps parsed, by characters: an entry's fields read one after another, or a page read twice, parse once. */
const READ_CACHE_CHARS = 2 * 1024 * 1024
/** About what a paged entry's object and its slots weigh, beside the fields it keeps. */
const PAGED_OVERHEAD = 96
/** A request's fields read back from its row: its words. Every other field stays, as the passes over all of a Thread's requests read them. */
const REQUEST_PAGED = new Set(["text", "displayText"])
/** A request's words at most this long stay as they are. */
const REQUEST_INLINE_CHARS = 512
/** How much of a paged request's text stays, for `textStartsWith`. */
const HEAD_CHARS = 64

interface TemporaryRows {
  db: DatabaseSync
  write: StatementSync
  read: StatementSync
}

const ComparisonRowSchema = z.lazy(() => z.object({ id: z.number().int().nonnegative(), value: z.string() }))
const TemporaryRowSchema = z.lazy(() => z.object({ value: z.string() }))

/** What every entry a pager pages holds while it is paged (`EntryPager.token`). */
interface PagerToken {
  readonly paged: true
}

/** A paged entry's row: its place among Mako's blocks or the history's entries, or a paged request's, by its ID. */
type PagedRow = { readonly table: PagedTable; readonly row: number; readonly temporary?: TemporaryRows } | { readonly table: "requests"; readonly row: string }

type Source = PagedRow & {
  readonly pager: EntryPager
  readonly weight: number
  /** The pager's token, which this entry keeps from being collected while it is paged. */
  readonly token: PagerToken
}

/** Where each paged entry is read back from; an entry not in it holds its own content. */
const sources = new WeakMap<Measured, Source>()
/**
 * A row as written from an entry, every field kept as it is: it is read back
 * for the fields of the entry paged from it, whatever they are, and checked
 * to be that entry by its type and id.
 */
const RowEntrySchema = z.lazy(() => z.looseObject({ type: z.string(), id: z.string().optional() }))
type RowEntry = z.infer<typeof RowEntrySchema>
/** A request's row, checked to be that request by its ID. */
const RowRequestSchema = z.lazy(() => z.looseObject({ id: z.string() }))
type RowRequest = z.infer<typeof RowRequestSchema>
/** The paged entry each warm one became, for whoever still holds the warm one: a view of an earlier revision. */
const pagedFrom = new WeakMap<Pageable, Pageable>()
/** Entries looked at and kept as they are, nothing of them long enough to page: a sweep passes them by. */
const short = new WeakSet<Pageable>()
/** The opening of each paged request's text (`HEAD_CHARS`). */
const heads = new WeakMap<Pageable, string>()

function sourceOf(value: Measured): Source | undefined {
  return sources.get(value)
}

/** Whether `value`'s content is read back from its journal. */
export function isPaged(value: Pageable): boolean {
  return sources.has(value)
}

/**
 * Whether `request`'s text begins with `prefix`, reading a paged request's
 * row only when its first `HEAD_CHARS` do: for a pass over every request
 * that looks only at how each begins.
 */
export function textStartsWith(request: LiveRequest, prefix: string): boolean {
  // Only while its text is still read from its row: a write gave it its own.
  const head = Object.getOwnPropertyDescriptor(request, "text")?.get ? heads.get(request) : undefined
  if (head === undefined) return request.text.startsWith(prefix)
  if (prefix.length <= head.length) return head.startsWith(prefix)
  return prefix.startsWith(head) && request.text.startsWith(prefix)
}

/** What a paged entry keeps in memory; undefined for anything else (`ContentWeights`). */
export function pagedWeight(value: Measured): number | undefined {
  return sourceOf(value)?.weight
}

/** The paged entry or request `value` became, while it is still paged; undefined when it never was. */
export function pagedOf<Value extends Pageable>(value: Value): Value | undefined {
  const paged = pagedFrom.get(value)
  // SAFETY: `pagedFrom` maps each value only to the one paged from it, which has its fields.
  return paged && isPaged(paged) ? paged as Value : undefined
}

/** Keep the common dense scan sequential. Skip gaps rather than reading unrequested, possibly huge rows. */
export function comparisonRows(db: DatabaseSync, table: "entries" | "base_entries", ids: readonly number[]) {
  const first = ids[0]
  const last = ids[ids.length - 1]
  if (last - first + 1 === ids.length)
    return db.prepare(`SELECT id, value FROM ${table} WHERE id BETWEEN ? AND ? ORDER BY id`).iterate(first, last)
  return db.prepare(`SELECT id, value FROM ${table} WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`).iterate(JSON.stringify(ids))
}

/** Compare consecutive saved rows under one SQLite read lock. Never hold the cursor across a yield. */
export function comparePagedRun(previous: readonly Entry[], next: Entry[], start: number, until: number,
  reuse: (index: number) => void): number {
  const first = sourceOf(previous[start])
  if (first?.table !== "base") return start
  // Bound the list of keys. SQLite steps one row at a time, even for large tool outputs.
  const end = Math.min(previous.length, next.length, start + 256)
  const ids: number[] = []
  for (let index = start; index < end; index++) {
    if (previous[index] === next[index]) continue
    const other = sourceOf(previous[index])
    if (!other) continue
    if (other.table !== "base" || other.pager !== first.pager || other.temporary !== first.temporary ||
        other.row !== first.row + index - start) break
    ids.push(other.row)
  }
  if (ids.length < 2) return start
  const rows = first.pager.baseRange(first.temporary, ids)
  if (!rows) return start
  let index = start
  let position = 0
  // A missing or unexpected row leaves that index to the ordinary getters.
  for (const stored of rows) {
    const row = ComparisonRowSchema.safeParse(stored).data
    if (!row || row.id !== ids[position++]) break
    const at = start + row.id - first.row
    while (index < at) {
      if (previous[index] !== next[index] && isDeepStrictEqual(previous[index], next[index])) reuse(index)
      index++
      if (performance.now() >= until) return index
    }
    if (first.pager.equalFromRow(previous[index], next[index], row.value)) reuse(index)
    index++
    if (performance.now() >= until) break
  }
  return index
}

/** How long `readBack` reads before it lets other work run. */
const READ_BACK_SLICE_MS = 8

/**
 * `entries` with each paged one read back into an entry of its own, a slice
 * at a time: for a pass that reads them all at once (a merge), which would
 * otherwise read each back inside its one stretch of the loop. The copies
 * live as long as the caller holds them.
 */
export async function readBack(entries: readonly Entry[]): Promise<readonly Entry[]> {
  let read: Entry[] | undefined
  let until = performance.now() + READ_BACK_SLICE_MS
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (isPaged(entry)) (read ??= [...entries])[index] = { ...entry }
    if (performance.now() >= until) {
      await new Promise((resolve) => setImmediate(resolve))
      until = performance.now() + READ_BACK_SLICE_MS
    }
  }
  return read ?? entries
}

/** One journal's paged entries: makes them, reads them back, and gives each its content again before its row changes. */
export class EntryPager {
  /** SQLite deletes this anonymous database on close. Only a sweep of long restored entries opens one. */
  private temporary?: TemporaryRows
  private readonly rows = { blocks: new Map<number, WeakRef<Entry>>(), base: new Map<number, WeakRef<Entry>>() }
  private readonly requestRows = new Map<string, WeakRef<LiveRequest>>()
  /** One getter a field name, shared by every entry this pager pages. */
  private readonly accessors = new Map<string, PropertyDescriptor>()
  /**
   * What every entry this pager pages holds, through its source. Once the journal closed the pager lets go of it, and
   * it is collected with the last of them: then the closed journal's rows go (`free`). One registration a journal, not
   * one an entry: the registry's cells weighed more than many of the entries they watched.
   */
  private token?: PagerToken = { paged: true }
  private readonly collected = new FinalizationRegistry<undefined>(() => this.free())
  /**
   * What was read back last, by entry, while the journal is open (its resident holds those entries anyway), until the
   * sweep's next pass (`forgetReads`): what a window read an hour ago doesn't stay with each of the host's dozens of
   * conversations. Keyed by the entries themselves, so it must hold none once the journal closed: an entry it held
   * could never be collected, and the journal, its connection and this cache stayed for the host's life (`release`).
   */
  private readonly cache = new Map<Pageable, { value: RowEntry | RowRequest; chars: number }>()
  private comparing?: { entry: Entry; text: string; parsed?: RowEntry | RowRequest }
  private cachedChars = 0
  private rowsSource: PagedRows
  /** Resolves `freed` once the journal closed and none of its paged entries is left. */
  private released?: () => void

  constructor(rows: PagedRows) {
    this.rowsSource = rows
  }

  /**
   * `entry`, which row `row` of `table` holds now, as a paged entry; `entry`
   * itself when it is paged already or keeps nothing long. The caller puts
   * it where `entry` was.
   */
  page(entry: Entry, target: PagedTable | "temporary", row: number, inlineChars = INLINE_CHARS): Entry {
    const table = target === "temporary" ? "base" : target
    if (!this.token || isPaged(entry) || (inlineChars === INLINE_CHARS && short.has(entry))) return entry
    // Paged before, where another array still held it warm: the same paged entry, so every array holds one object.
    const known = this.known(entry, table, row)
    if (known) return known
    const made = this.made(entry, (key, size) => !ALWAYS_INLINE.has(key) && size > inlineChars)
    if (!made) {
      if (inlineChars === INLINE_CHARS) short.add(entry)
      return entry
    }
    const source: Source = { pager: this, table, row, weight: made.weight, token: this.token, ...target === "temporary" && { temporary: this.spill(row, entry) } }
    this.rows[table].set(row, new WeakRef(made.paged))
    return this.track(entry, made.paged, source)
  }

  /**
   * `request`, which its row in `requests` holds now, as a paged request
   * whose long words are read back from that row; `request` itself when it
   * is paged already or its words are short. The caller puts it where
   * `request` was.
   */
  pageRequest(request: LiveRequest, inlineChars = REQUEST_INLINE_CHARS): LiveRequest {
    if (!this.token || isPaged(request) || (inlineChars === REQUEST_INLINE_CHARS && short.has(request))) return request
    const known = this.known(request, "requests", request.id)
    if (known) return known
    const made = this.made(request, (key, size) => REQUEST_PAGED.has(key) && size > inlineChars)
    if (!made) {
      if (inlineChars === REQUEST_INLINE_CHARS) short.add(request)
      return request
    }
    // A string of its own: a slice would point into the whole text and keep it.
    heads.set(made.paged, Buffer.from(request.text.slice(0, HEAD_CHARS), "utf16le").toString("utf16le"))
    this.requestRows.set(request.id, new WeakRef(made.paged))
    return this.track(request, made.paged, { pager: this, table: "requests", row: request.id, weight: made.weight + 16 + HEAD_CHARS * 2, token: this.token })
  }

  /** The paged copy of `value` this pager already made from the same row, which every array holding `value` takes. */
  private known<Value extends Pageable>(value: Value, table: Source["table"], row: Source["row"]): Value | undefined {
    const known = pagedOf(value)
    const source = known && sourceOf(known)
    return known && source?.pager === this && source.table === table && source.row === row ? known : undefined
  }

  /** A copy of `value` whose fields `pages` names are read back; undefined when it names none. */
  private made<Value extends Pageable>(value: Value, pages: (key: string, size: number) => boolean): { paged: Value; weight: number } | undefined {
    const paged = {}
    let weight = PAGED_OVERHEAD
    let long = false
    for (const [key, field] of Object.entries(value)) {
      const size = field === undefined ? 0 : JSON.stringify(field).length
      if (!pages(key, size)) {
        Object.defineProperty(paged, key, { value: field, writable: true, enumerable: true, configurable: true })
        weight += 16 + size * 2
      } else {
        Object.defineProperty(paged, key, this.accessor(key))
        weight += 16
        long = true
      }
    }
    // SAFETY: `paged` has every field `value` has, each reading the value the row holds for it.
    return long ? { paged: paged as Value, weight } : undefined
  }

  private track<Value extends Pageable>(value: Value, paged: Value, source: Source): Value {
    sources.set(paged, source)
    pagedFrom.set(value, paged)
    return paged
  }

  /** Give the sweep disk backing without putting a disposable copy in the journal and its WAL. */
  private spill(row: number, entry: Entry): TemporaryRows {
    if (!this.temporary) {
      const db = new DatabaseSync("")
      try {
        db.exec("PRAGMA cache_size=-64; CREATE TABLE entries (id INTEGER PRIMARY KEY, value TEXT NOT NULL)")
        this.temporary = {
          db,
          write: db.prepare("INSERT OR REPLACE INTO entries VALUES (?, ?)"),
          read: db.prepare("SELECT value FROM entries WHERE id=?"),
        }
      } catch (error) {
        db.close()
        throw error
      }
    }
    this.detach("base", row)
    this.temporary.write.run(row, JSON.stringify(entry))
    return this.temporary
  }

  /**
   * The journal has committed the whole base. Every changed or removed row was detached before the write,
   * so the remaining paged entries now read the same values from the journal. Also called on final release.
   */
  baseWritten(): void {
    this.temporary?.db.close()
    this.temporary = undefined
  }

  /**
   * Row `row` of `table` is about to be written over or dropped: the entry
   * paged from it takes its content back first, unless it is `keeps`, which
   * the write gives the row again.
   */
  detach(table: PagedTable, row: number, keeps?: Entry): void {
    const paged = this.rows[table].get(row)?.deref()
    if (!paged || paged === keeps) return
    this.rows[table].delete(row)
    this.materialize(paged)
  }

  /** Every row of `table` from `from` on is about to be dropped. */
  detachFrom(table: PagedTable, from: number): void {
    const rows = this.rows[table]
    for (const row of Array.from(rows.keys())) if (row >= from) this.detach(table, row)
  }

  /** Request `id`'s row is about to be written over or dropped, as `detach`. */
  detachRequest(id: string, keeps?: LiveRequest): void {
    const paged = this.requestRows.get(id)?.deref()
    if (!paged || paged === keeps) return
    this.requestRows.delete(id)
    this.materialize(paged)
  }

  /** Every request's row but those `kept` names is about to be dropped. */
  detachRequestsBut(kept: ReadonlySet<string>): void {
    for (const id of Array.from(this.requestRows.keys())) if (!kept.has(id)) this.detachRequest(id)
  }

  /** How many entries this pager made are still paged and not yet collected; it forgets the rows of those that aren't. */
  pagedCount(): number {
    return this.alive(this.rows.blocks) + this.alive(this.rows.base) + this.alive(this.requestRows)
  }

  private alive<Row, Value extends Pageable>(rows: Map<Row, WeakRef<Value>>): number {
    let count = 0
    for (const [row, held] of rows) {
      const paged = held.deref()
      if (paged && sourceOf(paged)?.pager === this) count++
      else rows.delete(row)
    }
    return count
  }

  /** The sweep's pass: what was read back since the last stays parsed no longer. */
  forgetReads(): void {
    this.cache.clear()
    this.cachedChars = 0
  }

  /**
   * The journal closed: its paged entries read through `rows` from now on.
   * Resolves once none is left, which needs this pager kept reachable
   * meanwhile (`LiveRecords` holds the journal): an unreachable registry
   * hears of nothing collected.
   */
  release(rows: PagedRows): Promise<void> {
    this.rowsSource = rows
    this.forgetReads()
    const freed = new Promise<void>((resolve) => { this.released = resolve })
    const token = this.token
    this.token = undefined
    if (this.pagedCount() <= 0) this.free()
    else if (token) this.collected.register(token, undefined)
    return freed
  }

  /** The closed journal's paged entries are all gone. */
  private free(): void {
    const released = this.released
    if (!released) return
    this.released = undefined
    this.forgetReads()
    this.baseWritten()
    this.rowsSource.close?.()
    released()
  }

  baseRange(temporary: TemporaryRows | undefined, ids: readonly number[]): Iterable<unknown> | undefined {
    if (temporary && temporary === this.temporary) {
      return comparisonRows(temporary.db, "entries", ids)
    }
    return this.rowsSource.baseRange?.(ids)
  }

  /** Use the entry's real fields, including local writes, with the cursor supplying any getter reads. */
  equalFromRow(paged: Entry, entry: Entry, text: string): boolean {
    this.comparing = { entry: paged, text }
    try {
      return isDeepStrictEqual(paged, entry)
    } finally {
      this.comparing = undefined
    }
  }

  /** The row `source` names, as JSON. */
  private text(source: Source): string {
    const text = source.table === "requests"
      ? this.rowsSource.readRequest(source.row)
      : source.temporary && source.temporary === this.temporary
        ? TemporaryRowSchema.parse(source.temporary.read.get(source.row)).value
        : this.rowsSource.read(source.table, source.row)
    if (text === undefined) throw new Error(`Mako's journal no longer has row ${source.row} of ${source.table} to read back`)
    return text
  }

  private accessor(key: string): PropertyDescriptor {
    let descriptor = this.accessors.get(key)
    if (!descriptor) {
      const read = (paged: Pageable) => this.content(paged)[key]
      descriptor = {
        get(this: Pageable) {
          return read(this)
        },
        // A write gives the entry its own value for the field, as on any other entry.
        set(value) {
          Object.defineProperty(this, key, { value, writable: true, enumerable: true, configurable: true })
        },
        enumerable: true,
        configurable: true,
      }
      this.accessors.set(key, descriptor)
    }
    return descriptor
  }

  private content(paged: Pageable): RowEntry | RowRequest {
    const hit = this.cache.get(paged)
    if (hit) {
      this.cache.delete(paged)
      this.cache.set(paged, hit)
      return hit.value
    }
    const comparing = this.comparing?.entry === paged ? this.comparing : undefined
    if (comparing?.parsed) return comparing.parsed
    const source = sourceOf(paged)
    if (!source) throw new Error("This entry is not paged")
    const text = comparing?.text ?? this.text(source)
    const json = JSON.parse(text)
    const parsed = source.table === "requests" ? sameRequest(paged, RowRequestSchema.parse(json)) : sameEntry(paged, RowEntrySchema.parse(json))
    if (!parsed) throw new Error(`Mako's journal row ${source.row} of ${source.table} holds another entry than the one paged from it`)
    // A scan should neither fill the window cache nor evict a page it might still need.
    if (comparing) {
      comparing.parsed = parsed
      return parsed
    }
    // Closed: read straight from the rows, holding nothing that would keep the entry from being collected.
    if (this.released) return parsed
    this.cache.set(paged, { value: parsed, chars: text.length })
    this.cachedChars += text.length
    for (const [key, cached] of this.cache) {
      if (this.cachedChars <= READ_CACHE_CHARS || key === paged) break
      this.cache.delete(key)
      this.cachedChars -= cached.chars
    }
    return parsed
  }

  /** Gives a paged entry its content back as its own fields: it is an entry like any other from then on. */
  private materialize(paged: Pageable): void {
    const content = this.content(paged)
    const cached = this.cache.get(paged)
    if (cached) {
      this.cache.delete(paged)
      this.cachedChars -= cached.chars
    }
    for (const key of Object.keys(paged)) {
      if (Object.getOwnPropertyDescriptor(paged, key)?.get)
        Object.defineProperty(paged, key, { value: content[key], writable: true, enumerable: true, configurable: true })
    }
    sources.delete(paged)
    heads.delete(paged)
    if (this.released && this.pagedCount() <= 0) this.free()
  }
}

/** `row` when it holds the request `paged` was paged from, by its ID. */
function sameRequest(paged: Pageable, row: RowRequest): RowRequest | undefined {
  return "id" in paged && row.id === paged.id ? row : undefined
}

/** `row` when it holds the entry `paged` was paged from, by its type and ID. */
function sameEntry(paged: Pageable, row: RowEntry): RowEntry | undefined {
  return "type" in paged && row.type === paged.type && row.id === ("id" in paged ? paged.id : undefined) ? row : undefined
}
