import type { Attribution, Certainty, ContentRef, FootprintEntry } from "@mako/protocol"
import { atOnce, inSlices, StepsStopped, type Steps } from "@mako/sessions/slices"
import type { ChangeUsage, ThreadChangeSummary } from "../contracts/thread-changes.js"
import { TURN_CHANGES_VERSION, type TurnChangedFile, type TurnChangeLines, type TurnChanges, type TurnChangeShare } from "../contracts/turn-changes.js"
import { decodeText } from "./content.js"
import { wholeChange, type FileState, type JournalStore, type StatRow, type StoredEntry, type StoredRoot } from "./journal-store.js"
import { splitLines } from "./line-diff.js"
import { BASE, type Run } from "./line-map.js"
import { walkingLines } from "./line-walk.js"
import { within } from "./paths.js"
import { kept, under } from "../base/path-style.js"

/*
 * What the journal answers, as functions of what it holds: who wrote each
 * line, each hunk of a checkout's diff and by whom, what a Thread changed,
 * and how a checkout's changes divide between one Thread and everyone else.
 * The Thread is the only author these answer for; a Session is kept on an
 * entry as metadata. Every function reads a `JournalView`, which the live
 * tracker and a read-only journal both provide.
 */

export interface RootView {
  root: StoredRoot
  files: ReadonlyMap<string, FileState>
  stats?: ReadonlyMap<string, StatRow>
}

export interface JournalView {
  store: JournalStore
  roots(): Iterable<RootView>
  /** An entry's author as it stands, including one not yet settled. */
  author(seq: number): Attribution | null
}

/**
 * A read-only view of a journal no tracker is running, at one version of it. Its uncommitted files are read when a
 * root's are first asked for, once, and kept by root: most readers want only the store, and the host makes a view after every commit of the
 * journal's writer, so reading the table for each, then filtering it once per root, was every root against every file
 * on the host's thread.
 */
export function storedView(store: JournalStore): JournalView {
  let files: Map<string, Map<string, FileState>> | undefined
  const filesOf = (root: string): ReadonlyMap<string, FileState> => {
    if (!files) {
      files = new Map()
      for (const file of store.files()) {
        const held = files.get(file.root) ?? new Map<string, FileState>()
        held.set(file.path, file)
        files.set(file.root, held)
      }
    }
    return files.get(root) ?? new Map()
  }
  // The view stands for one version of the journal, so its roots are read once; a root's files only when a reader
  // asks for them: `head` and `running` read only the roots, and every file's line map was decoded for them.
  let roots: RootView[] | undefined
  const authors = new Map<number, Attribution | null>()
  return {
    store,
    roots: () => roots ??= store.roots().filter((root) => root.active).map((root) => ({ root, get files() { return filesOf(root.id) } })),
    author: (seq) => {
      if (!authors.has(seq)) authors.set(seq, store.author(seq) ?? null)
      return authors.get(seq) ?? null
    },
  }
}

/** Where a change stands with respect to one Thread: its own, possibly its own, or not. */
export type Side = "thread" | "uncertain" | "other"

/**
 * `exact` and `named` put a change on a Thread. So does `window` when it
 * happened while a call or background work of that Thread's that may write
 * was the only thing running in the checkout, on a file its work had
 * reached: every uncommitted change is the person's or an agent's, and
 * that's the agent's, which a move takes and says so (`likely`). A `window`
 * only its turn spans, heard only after the call ended, of work that runs on
 * its own (a dev server, a call minutes in), or on a file the Thread never
 * went near, and `ambiguous`, only say it might be.
 */
export function side(author: Attribution | null, thread: string): Side {
  if (!author) return "other"
  switch (author.certainty) {
    case "exact":
    case "named":
      return author.author.thread === thread ? "thread" : "other"
    case "window":
      return author.author.thread !== thread ? "other" : likely(author, thread) ? "thread" : "uncertain"
    case "ambiguous":
      return author.candidates.some((candidate) => candidate.thread === thread) ? "uncertain" : "other"
    case "person":
    case "mako":
      return "other"
  }
}

/** The Thread's on timing alone: a move takes it, lists it, and can put it back. */
export function likely(author: Attribution | null, thread: string): boolean {
  return author?.certainty === "window" && author.author.thread === thread && author.during !== "turn" && !author.trailing && !author.standing && author.reached !== undefined
}

/**
 * Where a journaled change stands for one Thread: as its author says
 * (`side`), except that what Git wrote is nobody's, and a `window` found
 * only after lost events might be the Thread's at most: a rescan finds what
 * changed in a gap of minutes or hours, and timing alone can't put it on
 * the one call that ran during part of it.
 */
export function entrySide(view: JournalView, seq: number, thread: string): Side {
  const author = view.author(seq)
  const at = side(author, thread)
  if (at === "other") return at
  const provenance = view.store.provenance(seq)
  if (provenance?.git) return "other"
  return at === "thread" && provenance?.lost && author?.certainty === "window" ? "uncertain" : at
}

/** `classOf` for a journaled change, with `likely` told apart: what Git wrote is nobody's, made for the person as Mako's writes are. */
export function entryClass(view: JournalView, seq: number, thread: string): ChangeClass | "likely" {
  const author = seq > 0 ? view.author(seq) : null
  if (seq > 0 && view.store.provenance(seq)?.git) return "person"
  const at = seq > 0 ? entrySide(view, seq, thread) : "other"
  if (at === "uncertain") return "uncertain"
  return likely(author, thread) ? "likely" : classOf(author, thread)
}

/** Nobody can be named for it: it was there when tracking began, or found after lost events with nothing running. */
export function unattributed(author: Attribution | null): boolean {
  return author?.certainty === "ambiguous" && author.candidates.length === 0
}

/**
 * Whose a change is, as a move reports it: the Thread's, another Thread's,
 * the person's (Mako's own writes are made for the person), one that might
 * be the Thread's, or one nobody can be named for.
 */
export type ChangeClass = "thread" | "others" | "person" | "uncertain" | "unattributed"

export function classOf(author: Attribution | null, thread: string): ChangeClass {
  const at = side(author, thread)
  if (at !== "other") return at
  if (unattributed(author)) return "unattributed"
  return author && "author" in author ? "others" : "person"
}

/** Who wrote something, in a word: a Thread and how sure, or the base. */
export interface Writer {
  thread?: string
  certainty: Certainty | "base"
}

/** Who an author is, in a word, for hunks and the debugging script. */
export function writerOf(author: Attribution | null): Writer {
  if (!author) return { certainty: "base" } satisfies Writer
  return "author" in author ? { thread: author.author.thread, certainty: author.certainty } : { certainty: author.certainty }
}

export const rootsIn = (view: JournalView, asked: string) => {
  const checkout = kept(asked)
  return [...view.roots()].filter((root) => within(checkout, root.root.path) || within(root.root.path, checkout))
}

export function linesOf(view: JournalView, ref: ContentRef | null): string[] | undefined {
  if (!ref) return []
  const bytes = view.store.blob(ref)
  return bytes ? splitLines(decodeText(bytes)) : undefined
}

/** A stretch of the diff against the base: base lines removed, current lines in their place. */
interface Region {
  /** Runs of the map in the region, in order. */
  runs: Run[]
  base: { start: number; length: number }
  current: { start: number; length: number }
}

/** The map's changed stretches: runs that aren't unchanged base lines, between ones that are. */
function regions(map: readonly Run[]): Region[] {
  const out: Region[] = []
  let current = 0
  let base = 0
  let open: Region | undefined
  for (const run of map) {
    const unchanged = run.ins === BASE && !run.del
    if (unchanged) {
      open = undefined
      current += run.length
      base = run.origin + run.length
      continue
    }
    if (!open) out.push((open = { runs: [], base: { start: base, length: 0 }, current: { start: current, length: 0 } }))
    open.runs.push(run)
    if (run.del) {
      open.base.length += run.length
      base = run.origin + run.length
    } else {
      open.current.length += run.length
      current += run.length
    }
  }
  return out
}

export interface CheckoutHunk {
  root: string
  path: string
  /** A whole file created, deleted or renamed, or lines changed in place. */
  kind: "lines" | "create" | "delete" | "binary"
  base: { start: number; length: number }
  current: { start: number; length: number }
  /** Every last writer in the hunk: of its new lines, and of the base lines it removed. */
  writers: { entry: number; thread?: string; certainty: Certainty | "base" }[]
}

/** The checkout's diff against its base, hunk by hunk, each with its last writers. */
export function hunks(view: JournalView, checkout: string): CheckoutHunk[] {
  const out: CheckoutHunk[] = []
  for (const { root, files } of rootsIn(view, checkout)) {
    for (const file of [...files.values()].sort((a, b) => a.path.localeCompare(b.path))) {
      const writer = (seq: number) => ({ entry: seq, ...writerOf(seq > 0 ? view.author(seq) : null) })
      const last = lastEntry(view, file)
      if (file.base === null || file.current === null || !file.text) {
        const kind = file.base === null ? "create" : file.current === null ? "delete" : "binary"
        out.push({ root: root.id, path: file.path, kind, base: { start: 0, length: 0 }, current: { start: 0, length: 0 }, writers: last ? [writer(last.seq)] : [] })
        continue
      }
      for (const region of regions(file.map)) {
        const seqs = new Set(region.runs.map((run) => (run.del ? run.del : run.ins)))
        out.push({ root: root.id, path: file.path, kind: "lines", base: region.base, current: region.current, writers: [...seqs].map(writer) })
      }
    }
  }
  return out
}

/**
 * Who made the file what it is now. A file created, deleted or binary that a
 * commit left out keeps its writer from before the base moved, and one Git
 * put back (a stash popped) the writer of the version it put back.
 */
function lastEntry(view: JournalView, file: FileState): StoredEntry | undefined {
  const last = view.store.last(file.root, file.path, wholeChange(file) ? 0 : file.baseSeq)
  if (!last?.git || last.kind === "rename") return last
  return view.store.madeVersion(file.root, file.path, last.after, last.seq) ?? last
}

/** Old paths of files renamed since their base, to their new paths. */
function renames(view: JournalView, files: ReadonlyMap<string, FileState>): Map<string, string> {
  const out = new Map<string, string>()
  for (const file of files.values()) {
    if (file.current !== null) continue
    const last = lastEntry(view, file)
    if (last?.kind === "rename" && last.from === file.path && files.get(last.path)?.base === null) out.set(file.path, last.path)
  }
  return out
}

/** What a Thread's side or the checkout's side holds of one file. */
export type FileVersion =
  | { kind: "absent" }
  | { kind: "text"; text: string }
  /** Whole content by address: in the journal when it's kept, else on disk at `path` (absolute). */
  | { kind: "content"; ref: ContentRef; path?: string }

export interface PartitionFile {
  root: string
  /** Relative to its root. */
  path: string
  /** The Thread's changes leave as the whole file (created, deleted, renamed, binary), or as some of its lines. */
  move: "whole" | "lines"
  /** What the journal holds as the file's content now, which a move checks against the disk before it writes. */
  current: ContentRef | null
  /** Base plus the Thread's last-writer lines: what its worktree or its departure commit gets. */
  thread: FileVersion
  /** Everything else: what the checkout keeps once the Thread's lines are out. */
  remaining: FileVersion
}

/** A hunk whose lines couldn't be divided, given whole to whoever last wrote most of it. */
export interface WholeHunk {
  root: string
  path: string
  base: { start: number; length: number }
  current: { start: number; length: number }
  to: "thread" | "checkout"
  reason: "line-restored-by-another-writer"
}

/** Lines the Thread might have written (a `window` only its turn spans, `ambiguous`): they stay, and a move can offer them. */
export interface UncertainChange {
  root: string
  path: string
  /** Lines of the current content, or the whole file. */
  lines?: { start: number; length: number }
  entry: number
  certainty: Certainty
}

export interface Partition {
  checkout: string
  thread: string
  /** Each repository or folder of the checkout, with the commit its base is. */
  roots: { root: string; path: string; head: string | null }[]
  files: PartitionFile[]
  whole: WholeHunk[]
  uncertain: UncertainChange[]
  /** Lines nobody can be named for (`unattributed`): they stay unless brought. */
  unattributed: UncertainChange[]
  ms: number
}

export interface PartitionOptions {
  /** Take the lines that might be the Thread's and those nobody can be named for too, as a person's "Bring these" does. */
  bring?: boolean
}

/**
 * How a checkout's uncommitted changes divide for a move: each current line
 * belongs to its last writer. Lines the Thread last wrote go with it at
 * their latest content; everything else stays. A hunk with several last
 * writers splits by line, except where splitting can't give a valid file
 * (a writer put back a base line another removed): that hunk goes whole to
 * whoever last wrote most of it, and is listed in `whole`. Created, deleted, renamed and binary files go
 * whole to their last writer. A `window` only the Thread's turn spans, and
 * `ambiguous` lines, stay and are listed in `uncertain`.
 */
export function partition(view: JournalView, checkout: string, thread: string, options: PartitionOptions = {}): Partition {
  const started = performance.now()
  const result: Partition = { checkout, thread, roots: [], files: [], whole: [], uncertain: [], unattributed: [], ms: 0 }
  const sides = new Map<number, Side>()
  // Lines nobody can be named for stay beside the uncertain ones, and a person's "Bring these" takes both.
  const sideOf = (seq: number): Side => {
    if (seq <= 0) return "other"
    let found = sides.get(seq)
    if (!found) {
      const author = view.author(seq)
      found = entrySide(view, seq, thread)
      if (found === "other" && unattributed(author)) found = "uncertain"
      if (found === "uncertain" && options.bring) found = "thread"
      sides.set(seq, found)
    }
    return found
  }
  const stays = (root: string, path: string, entry: number, lines?: { start: number; length: number }) => {
    const author = view.author(entry)!
    const change: UncertainChange = lines ? { root, path, lines, entry, certainty: author.certainty } : { root, path, entry, certainty: author.certainty }
    ;(unattributed(author) ? result.unattributed : result.uncertain).push(change)
  }
  for (const { root, files } of rootsIn(view, checkout)) {
    result.roots.push({ root: root.id, path: root.path, head: root.head })
    // A rename's old path goes or stays with its new one, so neither side keeps the file twice or loses it.
    const renamedTo = renames(view, files)
    const wholeSide = (file: FileState) => {
      const to = renamedTo.get(file.path)
      const last = lastEntry(view, to ? files.get(to)! : file)
      return last && { seq: last.seq, side: sideOf(last.seq) }
    }
    for (const file of files.values()) {
      const absolute = under(root.path, file.path)
      const content = (ref: ContentRef | null): FileVersion => (ref ? { kind: "content", ref, path: view.store.hasBlob(ref) ? undefined : absolute } : { kind: "absent" })
      if (file.base === null || file.current === null || !file.text) {
        const last = wholeSide(file)
        if (!last) continue
        if (last.side === "uncertain") stays(root.id, file.path, last.seq)
        if (last.side !== "thread") continue
        result.files.push({ root: root.id, path: file.path, move: "whole", current: file.current, thread: content(file.current), remaining: content(file.base) })
        continue
      }
      const split = splitFile(view, file, sideOf)
      if (!split) continue
      for (const lines of split.uncertain) stays(root.id, file.path, lines.entry, lines.lines)
      for (const hunk of split.whole) result.whole.push({ root: root.id, path: file.path, ...hunk })
      if (!split.moves) continue
      result.files.push({ root: root.id, path: file.path, move: "lines", current: file.current, thread: { kind: "text", text: split.thread }, remaining: { kind: "text", text: split.remaining } })
    }
  }
  result.files.sort((a, b) => a.root.localeCompare(b.root) || a.path.localeCompare(b.path))
  result.ms = performance.now() - started
  return result
}

/** One text file's two sides, line by line; undefined when its content isn't kept. */
function splitFile(view: JournalView, file: FileState, sideOf: (seq: number) => Side) {
  const changed = regions(file.map)
  if (!changed.length) return undefined
  const touches = changed.some((region) => region.runs.some((run) => sideOf(run.del || run.ins) !== "other"))
  if (!touches) return undefined
  const base = linesOf(view, file.base)
  const current = linesOf(view, file.current)
  if (!base || !current) return undefined
  const thread: string[] = []
  const remaining: string[] = []
  const whole: Omit<WholeHunk, "root" | "path">[] = []
  const uncertain: { lines: { start: number; length: number }; entry: number }[] = []
  let moves = false
  let line = 0
  /** Lines of the region, each with its text and last writer's side, in order. */
  const linesIn = (region: Region) => {
    const out: { text: string; side: Side; dead: boolean }[] = []
    let at = region.current.start
    for (const run of region.runs) {
      for (let i = 0; i < run.length; i++) {
        if (run.del) out.push({ text: base[run.origin + i] ?? "", side: sideOf(run.del), dead: true })
        else out.push({ text: current[at++] ?? "", side: sideOf(run.ins), dead: false })
      }
      if (!run.del && sideOf(run.ins) === "uncertain") uncertain.push({ lines: { start: at - run.length, length: run.length }, entry: run.ins })
    }
    return out
  }
  for (const region of changed) {
    // Unchanged lines before the region are on both sides.
    for (; line < region.current.start; line++) {
      thread.push(current[line]!)
      remaining.push(current[line]!)
    }
    const lines = linesIn(region)
    const mine = (item: { side: Side }) => item.side === "thread"
    const reason = unsafe(lines)
    if (reason) {
      const ours = lines.filter(mine).length
      const to = ours * 2 > lines.length ? "thread" : "checkout"
      if (lines.some(mine)) whole.push({ base: region.base, current: region.current, to, reason })
      for (const item of lines) {
        // Whole: the winner's side gets the region as it is now, the other the region as the base had it.
        if (to === "thread") (item.dead ? remaining : thread).push(item.text)
        else (item.dead ? thread : remaining).push(item.text)
      }
      if (to === "thread") moves = true
    } else {
      for (const item of lines) {
        if (item.dead) (mine(item) ? remaining : thread).push(item.text)
        else (mine(item) ? thread : remaining).push(item.text)
        if (mine(item)) moves = true
      }
    }
    line = region.current.start + region.current.length
  }
  for (; line < current.length; line++) {
    thread.push(current[line]!)
    remaining.push(current[line]!)
  }
  return { thread: thread.join(""), remaining: remaining.join(""), moves, whole, uncertain }
}

/**
 * Why a region can't be split line by line, if it can't: a writer put back
 * a base line another removed, so the checkout's side would hold it twice.
 * (Lines that replaced another writer's are simply theirs: the map makes
 * whoever removed a run of lines the last writer of the base lines under
 * it.)
 */
function unsafe(lines: readonly { text: string; side: Side; dead: boolean }[]): WholeHunk["reason"] | undefined {
  const mixed = (a: Side, b: Side) => a !== b && (a === "thread" || b === "thread")
  const removed = new Map<string, Set<Side>>()
  for (const item of lines) if (item.dead) removed.set(item.text, (removed.get(item.text) ?? new Set()).add(item.side))
  for (const item of lines) {
    if (item.dead) continue
    for (const by of removed.get(item.text) ?? []) if (mixed(by, item.side)) return "line-restored-by-another-writer"
  }
  return undefined
}

/** Changed files and lines of one class: lines added plus base lines removed. */
export interface Share {
  /** Absolute paths. */
  files: string[]
  lines: number
}

/** A checkout's changes by `ChangeClass`. */
export interface CheckoutShares {
  thread: Share
  /** Of the Thread's, what only timing names (`likely`): a move takes it and lists it. */
  likely: Share
  others: Share
  person: Share
  uncertain: Share
  unattributed: Share
}

/**
 * How a checkout's uncommitted changes divide by whose they are, for one
 * Thread: what a move would take, and what would stay and why. A whole file
 * (created, deleted, renamed, binary) is its last writer's; a file of lines
 * counts in each class that last wrote some of them.
 */
export function shares(view: JournalView, checkout: string, thread: string): CheckoutShares {
  const out: CheckoutShares = { thread: share(), likely: share(), others: share(), person: share(), uncertain: share(), unattributed: share() }
  const classes = new Map<number, ChangeClass | "likely">()
  /** A change's class, with the Thread's on timing alone told apart; they count as the Thread's too. */
  const classAt = (seq: number): ChangeClass | "likely" => {
    let found = classes.get(seq)
    if (!found) classes.set(seq, (found = entryClass(view, seq, thread)))
    return found
  }
  for (const { root, files } of rootsIn(view, checkout)) {
    // A renamed file's lines are counted at its new path, which keeps their writers.
    const renamed = renames(view, files)
    for (const file of files.values()) {
      const path = under(root.path, file.path)
      const counted = new Map<ChangeClass | "likely", number>()
      if (file.base === null || file.current === null || !file.text) {
        const last = lastEntry(view, file)
        if (last) counted.set(classAt(last.seq), file.text && !renamed.has(file.path) ? file.map.reduce((sum, run) => sum + (run.ins !== BASE || run.del ? run.length : 0), 0) : 0)
      } else {
        for (const region of regions(file.map))
          for (const run of region.runs) {
            const at = classAt(run.del || run.ins)
            counted.set(at, (counted.get(at) ?? 0) + run.length)
          }
      }
      for (const [at, lines] of counted) {
        out[at].files.push(path)
        out[at].lines += lines
      }
      const likelyLines = counted.get("likely")
      if (likelyLines !== undefined) {
        if (!counted.has("thread")) out.thread.files.push(path)
        out.thread.lines += likelyLines
      }
    }
  }
  return out
}

const share = (): Share => ({ files: [], lines: 0 })

export interface ThreadChanges {
  thread: string
  /** Files by what happened to them, each counted once at its latest change. */
  files: { created: string[]; modified: string[]; deleted: string[]; renamed: { from: string; to: string }[] }
  lines: { added: number; removed: number }
  /** Commands its calls ran, as their harness reported them, the newest last. */
  commands: { command: string; cwd?: string; exitCode?: number; at: number }[]
  /** Paths outside its checkout it read or wrote. */
  outside: FootprintEntry[]
  /** Entries by certainty: how much of this is sure. */
  certainty: Partial<Record<Certainty, number>>
  /** Entries that might be this Thread's: a `window` only its turn spans, or `ambiguous` with it among the candidates. */
  maybe: number
}

/**
 * What a Thread changed for sure, entry by entry: files, lines, commands and
 * paths outside its checkout, with how sure each is. What Git put back
 * (`StoredEntry.git`) is nobody's change.
 */
export function changes(view: JournalView, thread: string): ThreadChanges {
  const entries = view.store.entriesBy("thread", thread)
  const result: ThreadChanges = {
    thread,
    files: { created: [], modified: [], deleted: [], renamed: [] },
    lines: { added: 0, removed: 0 },
    commands: [],
    outside: view.store.footprint("thread", thread),
    certainty: {},
    maybe: 0,
  }
  const roots = new Map([...view.store.roots()].map((root) => [root.id, root.path]))
  const latest = new Map<string, StoredEntry>()
  const first = new Map<string, StoredEntry>()
  let uncertain = 0
  for (const entry of entries) {
    if (entry.git) continue
    result.certainty[entry.author.certainty] = (result.certainty[entry.author.certainty] ?? 0) + 1
    // Only its own: a window only its turn spans is a maybe, as an ambiguous change naming it is.
    if (entrySide(view, entry.seq, thread) !== "thread") {
      uncertain++
      continue
    }
    result.lines.added += entry.added ?? 0
    result.lines.removed += entry.removed ?? 0
    const key = under(roots.get(entry.root) ?? entry.root, entry.path)
    if (!first.has(key)) first.set(key, entry)
    latest.set(key, entry)
  }
  for (const [path, entry] of latest) {
    const began = first.get(path)!
    if (entry.kind === "delete") {
      if (began.kind !== "create") result.files.deleted.push(path)
    } else if (entry.kind === "rename") result.files.renamed.push({ from: under(roots.get(entry.root) ?? entry.root, entry.from ?? "undefined"), to: path })
    else if (began.kind === "create") result.files.created.push(path)
    else result.files.modified.push(path)
  }
  for (const activity of view.store.activityOfThread(thread))
    for (const effect of activity.effects ?? [])
      if (effect.kind === "command") result.commands.push({ command: effect.command, cwd: effect.cwd, exitCode: effect.exitCode, at: activity.start })
  result.maybe = uncertain + view.store.ambiguousWith(thread)
  return result
}

/** Paths outside its checkouts a Thread touched, each once: those its calls named, and those that only changed while it ran. */
export const outsideCounts = (found: Pick<ThreadChanges, "outside">): ThreadChangeSummary["outside"] => ({
  named: new Set(found.outside.filter((entry) => entry.evidence === "strong").map((entry) => entry.path)).size,
  maybe: new Set(found.outside.filter((entry) => entry.evidence === "weak").map((entry) => entry.path)).size,
})

/**
 * "Changes made" by a Thread: the sum of its turns' summaries, the same
 * records each turn's line under its answer draws. Its own lines only, each
 * file once at what its turns did to it in all; files that might be its
 * are counted apart. Commands and paths outside its checkouts come from
 * its calls, as before.
 */
export function threadTotals(turns: readonly TurnChanges[], found: Pick<ThreadChanges, "commands" | "outside">): ThreadChangeSummary {
  return sumTurns(turns, found.commands.length, outsideCounts(found))
}

/**
 * `threadTotals` from the journal, reading only what it sums: the turns' summaries, and the commands and outside paths
 * as SQLite counts them. Through `changes` it read every entry and call the Thread ever made, then kept two numbers.
 * A Thread's summaries and calls are still as many as its history is long, so the host asks on the reader.
 */
export function threadSummary(store: JournalStore, thread: string): ThreadChangeSummary {
  const keptSince = store.prunedBefore(thread)
  return { ...sumTurns(store.turnChangesOf(thread), store.commandsOf(thread), store.outsideCounts(thread)), ...(keptSince !== undefined && { keptSince }) }
}

function sumTurns(turns: readonly TurnChanges[], commands: number, outside: ThreadChangeSummary["outside"]): ThreadChangeSummary {
  const files = new Map<string, { first: TurnChangedFile["kind"]; last: TurnChangedFile["kind"] }>()
  const maybe = new Set<string>()
  const lines = { added: 0, removed: 0 }
  let unlisted = 0
  for (const turn of turns) {
    lines.added += turn.own.added
    lines.removed += turn.own.removed
    unlisted += turn.more
    for (const file of turn.files) {
      if (file.own === undefined) {
        maybe.add(file.path)
        continue
      }
      const seen = files.get(file.from ?? file.path)
      if (seen && file.from) files.delete(file.from)
      files.set(file.path, { first: seen?.first ?? file.kind, last: file.kind })
    }
  }
  const kinds = { created: 0, changed: 0, deleted: 0, renamed: 0 }
  for (const { first, last } of files.values()) {
    if (first === "create" && last === "delete") continue
    if (first === "create") kinds.created++
    else if (last === "delete") kinds.deleted++
    else if (first === "rename" || last === "rename") kinds.renamed++
    else kinds.changed++
  }
  kinds.changed += unlisted
  for (const path of files.keys()) maybe.delete(path)
  return { files: kinds, lines, commands, outside, maybe: maybe.size }
}

/** The journal kept this long: its retention, and the window "changes made" covers. */
export const RETENTION_DAYS = 14

/** Every Thread's changes made since `since`, by project, with how surely each was known and how moves went. */
export function changeUsage(store: JournalStore, since: number): ChangeUsage {
  const paths = new Map(store.roots().map((root) => [root.id, root.path]))
  const { roots, threads } = store.changesSince(since)
  const projects = roots
    .flatMap(({ root, ...totals }) => {
      const path = paths.get(root)
      return path ? [{ path, ...totals }] : []
    })
    .sort((a, b) => b.added + b.removed - (a.added + a.removed) || b.files - a.files)
  const sum = (key: "files" | "added" | "removed") => projects.reduce((total, project) => total + project[key], 0)
  const mix = store.certaintyMix(since)
  const moves = store.moveTotals(since)
  const move = moves.get("move")
  return {
    days: RETENTION_DAYS,
    total: { files: sum("files"), added: sum("added"), removed: sum("removed"), threads },
    projects,
    certainty: { exact: mix.get("exact") ?? 0, named: mix.get("named") ?? 0, window: mix.get("window") ?? 0, ambiguous: mix.get("ambiguous") ?? 0, person: mix.get("person") ?? 0, mako: mix.get("mako") ?? 0 },
    moves: {
      moves: move?.count ?? 0,
      came: move?.files ?? 0,
      guessed: move?.guessed ?? 0,
      putBack: moves.get("put-back")?.files ?? 0,
      offered: move?.offered ?? 0,
      brought: moves.get("bring")?.files ?? 0,
    },
  }
}

export interface Restorable {
  root: string
  path: string
  entry: number
  at: number
  ref: ContentRef
  size?: number
  author: Attribution
}

/**
 * Versions the journal still keeps, newest first: of one file, or the last
 * each file had from one Thread. Work a `git checkout -- .`, a hard reset or
 * a dropped stash destroyed is behind no uncommitted line any more, so only
 * the retention window keeps it.
 */
export function restorable(view: JournalView, target: { root: string; path: string } | { thread: string }): Restorable[] {
  const entries = "thread" in target ? view.store.entriesBy("thread", target.thread) : view.store.chain(target.root, target.path)
  const out: Restorable[] = []
  const seen = new Set<string>()
  for (const entry of entries.reverse()) {
    if (!entry.after || !view.store.hasBlob(entry.after)) continue
    if ("thread" in target) {
      if (side(entry.author, target.thread) !== "thread") continue
      const key = `${entry.root}\u0000${entry.path}`
      if (seen.has(key)) continue
      seen.add(key)
    }
    out.push({ root: entry.root, path: entry.path, entry: entry.seq, at: entry.at, ref: entry.after, size: entry.size, author: entry.author })
  }
  return out
}

/** Files a turn's summary lists, at most; the rest are counted (`more`). */
export const TURN_FILES = 500
/** A turn's entries `countingTurn` reads a page. */
const TURN_PAGE = 128
/** Entries of the journal's numbering `othersDuring` reads a window, and how many of those in the turn's span it counts at most. */
// Bound decoding work too: each row may carry sixteen candidate writers.
const OTHERS_WINDOW = 128
const OTHERS_LIMIT = 10_000

/** Whose a line is in a turn's count: the Thread's, possibly its, or someone else's. */
type Tag = "own" | "maybe" | "other"

/** One file's net change over a turn, line by line: who added the lines there now, and who removed the lines that were there. */
interface FileCount {
  own: { added: number; removed: number }
  maybe: { added: number; removed: number }
}

/**
 * The lines of one file across a stretch of its entries, each counted for
 * whoever wrote it last in the stretch (`walkingLines`); undefined when some
 * version's content isn't kept. A line there before the turn that someone
 * else removes stays theirs; one the turn wrote and took back counts for
 * nobody; a version Git put back (a stash popped) has the writers it had.
 */
function* countLines(view: JournalView, chain: readonly StoredEntry[], tagOf: (seq: number) => Tag): Steps<FileCount | undefined> {
  const walk = yield* walkingLines<Tag>(chain, (ref) => linesOf(view, ref), (entry) => tagOf(entry.seq), "other")
  if (!walk) return undefined
  const count: FileCount = { own: { added: 0, removed: 0 }, maybe: { added: 0, removed: 0 } }
  for (const line of walk.lines) {
    if (!line.gone) {
      if (line.by === "own" || line.by === "maybe") count[line.by].added++
    } else if (line.by === null && (line.gone.by === "own" || line.gone.by === "maybe")) count[line.gone.by].removed++
  }
  return count
}

/**
 * What a Thread's turn changed, counted from the journal: each file the
 * turn's entries touched, from the content before its first entry on it to
 * the content after its last, every line counted for whoever wrote it last
 * in between (`TurnChanges`). The turn's entries are the Thread's in that
 * turn and the ambiguous ones naming it with that turn, never what Git put
 * back (`entriesOfTurn`); `others` counts the rest of the checkout's
 * entries while the turn ran. Whose each entry is reads as `side` says, as
 * a rewind's writers do (`writersSince`).
 */
export function turnChanges(view: JournalView, thread: string, turn: string, state: TurnChanges["state"] = "settled", now = Date.now()): TurnChanges {
  return atOnce(countingTurn(view, thread, turn, state, now))
}

/**
 * `countingTurn` a slice at a time; undefined when the journal closed under
 * it (its host stopping, or another host taking it over): not counted, and
 * nothing went wrong. Its turn is counted when the journal next opens.
 * Undefined too for a turn the journal no longer keeps (`JournalStore.turnKept`).
 */
export async function countTurnInSlices(view: JournalView, thread: string, turn: string, state: TurnChanges["state"]): Promise<TurnChanges | undefined> {
  // A turn whose record retention dropped isn't counted again as having changed nothing: its request keeps the count it has.
  if (!view.store.turnKept(thread, turn)) return undefined
  try {
    return await inSlices(countingTurn(view, thread, turn, state), undefined, () => view.store.closed)
  } catch (error) {
    if (error instanceof StepsStopped) return undefined
    throw error
  }
}

/**
 * `turnChanges` as `Steps`, stopping after each entry it reads and each
 * version of a file it walks: counted at once, a turn of 337 files held the
 * host's loop for 1.2 s. It counts the journal through its newest entry when
 * it begins (`through`), whatever is journaled meanwhile; a recount
 * (`turnsChangedAfter`) takes in what came after.
 */
export function* countingTurn(view: JournalView, thread: string, turn: string, state: TurnChanges["state"] = "settled", now = Date.now()): Steps<TurnChanges> {
  const store = view.store
  const through = store.lastSeq()
  const roots = new Map(store.roots().map((root) => [root.id, root.path]))
  const tags = new Map<number, Tag>()
  const entries: StoredEntry[] = []
  for (let after: number | undefined = 0; after !== undefined; ) {
    const page = store.entriesOfTurnPage(thread, turn, after, through, TURN_PAGE)
    for (const entry of page.entries) {
      const at = entrySide(view, entry.seq, thread)
      yield
      if (at === "other") continue
      tags.set(entry.seq, at === "thread" ? "own" : "maybe")
      entries.push(entry)
    }
    after = page.next
  }
  const groups = fileGroups(entries)
  const tagOf = (seq: number): Tag => tags.get(seq) ?? "other"
  const counted: TurnChangedFile[] = []
  for (const group of groups.values()) {
    const file = yield* countFile(view, group, tagOf, roots.get(group.root) ?? group.root)
    if (file) counted.push(file)
  }
  counted.sort((a, b) => a.path.localeCompare(b.path))
  const share = (pick: (file: TurnChangedFile) => TurnChangeLines | null | undefined): TurnChangeShare => {
    const out = { files: 0, added: 0, removed: 0 }
    for (const file of counted) {
      const lines = pick(file)
      if (lines === undefined) continue
      out.files++
      out.added += lines?.added ?? 0
      out.removed += lines?.removed ?? 0
    }
    return out
  }
  return {
    version: TURN_CHANGES_VERSION,
    state,
    thread,
    turn,
    own: share((file) => file.own),
    maybe: share((file) => file.maybe),
    others: yield* othersDuring(view, thread, turn, tags, through),
    files: counted.slice(0, TURN_FILES),
    more: Math.max(0, counted.length - TURN_FILES),
    journal: store.id,
    through,
    at: now,
  }
}

/** The entries by file, a rename carrying the file's earlier entries to its new path. */
export function fileGroups(entries: readonly StoredEntry[]): Map<string, TurnFile> {
  const groups = new Map<string, TurnFile>()
  for (const entry of entries) {
    const from = entry.kind === "rename" ? entry.from : undefined
    const moved = from !== undefined ? groups.get(`${entry.root}\u0000${from}`) : undefined
    if (moved) groups.delete(`${entry.root}\u0000${from}`)
    const key = `${entry.root}\u0000${entry.path}`
    const group = moved ?? groups.get(key) ?? { root: entry.root, path: entry.path, was: from ?? entry.path, paths: new Set([entry.path]), first: entry.seq, last: entry.seq, seqs: [] }
    group.path = entry.path
    group.paths.add(entry.path)
    if (from !== undefined) group.paths.add(from)
    group.last = entry.seq
    group.seqs.push(entry.seq)
    groups.set(key, group)
  }
  return groups
}

/** One file's entries in a turn: where it is after them, where it was before, and the entries that span it. */
export interface TurnFile {
  root: string
  path: string
  was: string
  /** Every path its entries were at, to read its chain under each. */
  paths: Set<string>
  first: number
  last: number
  seqs: number[]
}

/** Every entry on a file from a turn's first on it to its last, others' among them. */
export function turnChain(view: JournalView, group: Pick<TurnFile, "root" | "paths" | "first" | "last">): StoredEntry[] {
  return [...new Map([...group.paths].flatMap((path) => view.store.chain(group.root, path, group.first - 1, group.last)).map((entry) => [entry.seq, entry])).values()]
    .sort((a, b) => a.seq - b.seq)
}

/**
 * `turnChain` in steps: a long file history is read in bounded indexed pages, and renamed paths are merged by seq
 * without a whole-chain decode or sort between yields. The counters need content refs and authors, never line maps.
 */
export function* readingTurnChain(view: JournalView, group: Pick<TurnFile, "root" | "paths" | "first" | "last">): Steps<StoredEntry[]> {
  type Cursor = { path: string; page: StoredEntry[]; at: number }
  const heads: Cursor[] = []
  const seq = (cursor: Cursor) => cursor.page[cursor.at]!.seq
  const add = (cursor: Cursor) => {
    let index = heads.length
    heads.push(cursor)
    while (index > 0) {
      const parent = (index - 1) >>> 1
      if (seq(heads[parent]!) <= seq(cursor)) break
      heads[index] = heads[parent]!
      index = parent
    }
    heads[index] = cursor
  }
  for (const path of group.paths) {
    const page = view.store.chainPage(group.root, path, group.first - 1, group.last, TURN_PAGE)
    if (page.length) add({ path, page, at: 0 })
    yield
  }
  const chain: StoredEntry[] = []
  let last = 0
  while (heads.length) {
    const head = heads[0]!
    const entry = head.page[head.at++]!
    if (entry.seq !== last) {
      chain.push(entry)
      last = entry.seq
    }
    if (head.at === head.page.length) {
      head.page = head.page.length === TURN_PAGE ? view.store.chainPage(group.root, head.path, entry.seq, group.last, TURN_PAGE) : []
      head.at = 0
      if (!head.page.length) {
        const tail = heads.pop()!
        if (heads.length) heads[0] = tail
      }
    }
    // The first cursor advanced or was removed: restore the smallest head at the root.
    if (heads.length) {
      const cursor = heads[0]!
      let index = 0
      for (;;) {
        const left = index * 2 + 1
        if (left >= heads.length) break
        const right = left + 1
        const child = right < heads.length && seq(heads[right]!) < seq(heads[left]!) ? right : left
        if (seq(cursor) <= seq(heads[child]!)) break
        heads[index] = heads[child]!
        index = child
      }
      heads[index] = cursor
    }
    yield
  }
  return chain
}

/** One file of a turn, counted; undefined when the turn made it and took it away again, or none of it is the Thread's. */
function* countFile(view: JournalView, group: TurnFile, tagOf: (seq: number) => Tag, base: string): Steps<TurnChangedFile | undefined> {
  const chain = yield* readingTurnChain(view, group)
  yield
  const first = chain[0]
  const last = chain.at(-1)
  if (!first || !last || (first.before === null && last.after === null)) return undefined
  const renamed = group.was !== group.path
  const kind: TurnChangedFile["kind"] = first.before === null ? "create" : last.after === null ? "delete" : renamed ? "rename" : "modify"
  const lines = yield* countLines(view, chain, tagOf)
  // A whole-file change is its maker's: the entry that created, deleted or renamed it.
  const maker = kind === "create" ? first : kind === "delete" ? last : kind === "rename" ? chain.find((entry) => entry.kind === "rename") : undefined
  const madeBy = maker && tagOf(maker.seq)
  const has = (tag: "own" | "maybe") => (lines ? lines[tag].added + lines[tag].removed > 0 || madeBy === tag : group.seqs.some((seq) => tagOf(seq) === tag))
  const owns = has("own")
  const maybes = has("maybe")
  if (!owns && !maybes) return undefined
  return {
    path: under(base, group.path),
    root: group.root,
    relative: group.path,
    kind,
    ...(renamed && { from: under(base, group.was) }),
    ...(owns && { own: lines ? lines.own : null }),
    ...(maybes && { maybe: lines ? lines.maybe : null }),
    before: first.before,
    after: last.after,
    entries: { first: group.first, last: group.last },
  }
}

/** What others changed in the turn's checkout while it ran: files and lines as each entry stated them, never the Thread's, Mako's or Git's. */
function* othersDuring(view: JournalView, thread: string, turn: string, tags: ReadonlyMap<number, Tag>, through: number): Steps<TurnChangeShare> {
  const span = view.store.turn(thread, turn)
  const out = { files: 0, added: 0, removed: 0 }
  if (!span?.checkout) return out
  const inside = new Set(rootsIn(view, span.checkout).map((root) => root.root.id))
  const files = new Set<string>()
  // The span's first `OTHERS_LIMIT` entries, oldest first, a window of the numbering at a time.
  const end = span.end ?? Number.MAX_SAFE_INTEGER
  const first = view.store.firstSeqFrom(span.start)
  let read = 0
  for (let after = first === undefined ? through : first - 1; after < through && read < OTHERS_LIMIT; after += OTHERS_WINDOW) {
    yield
    for (const entry of view.store.entriesBetweenIn(span.start, end, after, Math.min(after + OTHERS_WINDOW, through), OTHERS_LIMIT - read)) {
      read++
      if (!inside.has(entry.root) || tags.has(entry.seq) || entry.author.certainty === "mako" || entry.git) continue
      if ("author" in entry.author && entry.author.author.thread === thread) continue
      files.add(`${entry.root}\u0000${entry.path}`)
      out.added += entry.added ?? 0
      out.removed += entry.removed ?? 0
    }
  }
  out.files = files.size
  return out
}
