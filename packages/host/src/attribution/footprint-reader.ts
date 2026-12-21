import type { ActivityMark, FootprintBasis, FootprintEntry, ReportedCall, TrackerFileStat, TrackerPorts } from "@mako/protocol"
import { mapLimit } from "@mako/protocol/map-limit"
import { contentRef, READ_LIMIT, secretPath } from "./content.js"
import {
  classify,
  container,
  Exclusions,
  FolderRules,
  parent,
  staticNoise,
  strength,
  type ExclusionRule,
  type FootprintInput,
  type FootprintTurn,
  type RuleFolder,
  type TurnEvidence,
} from "./footprint.js"
import type { JournalStore } from "./journal-store.js"
import { within } from "./paths.js"
import { otherAppsData } from "../base/other-apps-data.js"
import { rootLinks } from "./ports.js"
import { insideOf, separatorOf, under } from "../base/path-style.js"

/*
 * Reads each turn's footprint when it ends. Every path the rules can keep
 * lies at or under one of the turn's own claims: a path its calls named, a
 * path its commands' output mentioned, or a folder it ran in outside every
 * checkout. A claim that is a file is asked for its times. One that is a
 * folder is walked once, at the turn's end, for the files whose times say
 * they changed since the turn began: what a footprint is for is carrying
 * those files with a Thread, so a file already gone is nothing to find.
 *
 * Until 2026-12-21 it read the system's history of each folder, every two
 * minutes while a turn ran. fseventsd unpacks every change on the disk for
 * each such read, and much of what it said wasn't the turn's: one that
 * listed `/opt/homebrew` was given 21,897 files a database server wrote
 * there. 96% of the rows one Mac had kept named a file already gone.
 */

export interface FootprintOptions {
  home: string
  /**
   * The folders too broad to stand for a turn: the home folder and the
   * temporary folders. A claim at or above one is no claim, and nothing is
   * read from one as a whole.
   */
  roots: readonly string[]
  /** The harnesses' stores and Mako's data: never a footprint, named or not. */
  stores(): readonly string[] | Promise<readonly string[]>
  /** Folders of other sessions on this machine that were active since `since`, not `thread`'s own, with whose they are. */
  others?(thread: string, since: number): readonly { folder: string; why: string }[] | Promise<readonly { folder: string; why: string }[]>
  /** Native ids of every other session on this machine, lowercase, not `thread`'s own, with whose they are. */
  sessions?(thread: string): ReadonlyMap<string, string> | Promise<ReadonlyMap<string, string>>
  /** Links a claim is followed through, as [link, target], so one file has one path; the file system's top-level links by default. */
  links?: readonly (readonly [string, string])[]
  /** Each path's verdict as a turn's read decides it, for a replay or a test; the host passes none. */
  explain?(turn: { thread: string; turn: string }, path: string, verdict: PathVerdict): void
}

/** What became of one changed path: kept with a basis, or left out by a rule. */
export type PathVerdict = { kept: FootprintBasis } | { rule: ExclusionRule; group: string; why?: string }

export interface FootprintReaderDeps {
  ports: TrackerPorts
  store: JournalStore
  /** Every tracked root, absolute. */
  tracked(): readonly string[]
  options: FootprintOptions
  log(message: string, facts: Readonly<Record<string, string | number | boolean>>): void
}

/**
 * What a turn's calls said, gathered as they report, so pruned evidence
 * never loses a name, and what changed under its claims.
 */
interface Trail {
  thread: string
  session: string
  turn: string
  start: number
  end?: number
  named: Map<string, "read" | "write">
  mentioned: Set<string>
  cwds: Set<string>
  paths: Set<string>
  /** The stores, asked for once a turn: each asking crosses to the host process. */
  stores?: Promise<readonly string[]>
  /** The checkouts and stores the walk left out inside a claim folder, and what the rules left out. */
  exclusions: Exclusions
  ignored: number
  complete: boolean
  readMs: number
}

/** Paths a trail holds at most of each kind. */
const MAX_NAMED = 4096
/** Files and folders a turn's walk looks at most; past them its footprint is marked incomplete. */
const WALK_MAX = 20_000
/** Files stat-ed at once. */
const PARALLEL = 16
/** A finished turn's names still explain other Threads' paths this long. */
const KEEP_ENDED_MS = 120_000
/** Excluded groups kept per turn. */
const GROUPS_KEPT = 40
const LOG_EVERY_MS = 10_000

const trailKey = (session: string, turn: string) => `${session}\u0000${turn}`

export class FootprintReader {
  private readonly deps: FootprintReaderDeps
  private readonly trails = new Map<string, Trail>()
  private readonly reads = new Map<Promise<void>, Trail>()
  private unlogged: FootprintTurn[] = []
  private logged = 0
  private closed = false
  private readonly links: readonly (readonly [string, string])[]

  constructor(deps: FootprintReaderDeps) {
    this.deps = deps
    this.links = deps.options.links ?? rootLinks()
  }

  /** A path a call gave, by the one name it's kept under: `/tmp/out.txt` is `/private/tmp/out.txt` on macOS. */
  private canonical(path: string): string {
    for (const [link, target] of this.links) if (within(link, path)) return target + path.slice(link.length)
    return path
  }

  private now(): number {
    return this.deps.ports.clock.now()
  }

  activity(mark: ActivityMark): void {
    if (this.closed) return
    if (mark.kind === "turn" && mark.edge === "start") {
      const key = trailKey(mark.session, mark.id)
      const trail: Trail = {
        thread: mark.thread, session: mark.session, turn: mark.id, start: mark.at, named: new Map(), mentioned: new Set(), cwds: new Set(),
        paths: new Set(), exclusions: new Exclusions(), ignored: 0, complete: true, readMs: 0,
      }
      if (mark.cwd) trail.cwds.add(this.canonical(mark.cwd))
      this.trails.set(key, trail)
      return
    }
    const trail = this.trailOf(mark.session, mark.kind === "turn" ? mark.id : mark.turn)
    if (trail && mark.kind !== "turn") {
      for (const path of mark.named ?? []) this.name(trail, path, "read")
      for (const path of mark.mentioned ?? []) if (trail.mentioned.size < MAX_NAMED) trail.mentioned.add(this.canonical(path))
      if (mark.cwd && mark.kind === "call") trail.cwds.add(this.canonical(mark.cwd))
    }
    if (mark.kind === "turn" && mark.edge === "end" && trail && trail.end === undefined) {
      trail.end = mark.at
      this.track(this.read(trail).then(() => this.decide(trail)), trail)
    }
  }

  /**
   * A read under way, for `settled`; a failure is logged, never thrown. `trail` is the ended turn whose footprint it
   * writes: the one read a wait scoped to that turn's folders stands behind.
   */
  private track(work: Promise<unknown>, trail: Trail): void {
    const done: Promise<void> = work
      .then(() => undefined, (error: Error) => this.deps.log("a footprint could not be read", { error: error.message }))
      .finally(() => this.reads.delete(done))
    this.reads.set(done, trail)
  }

  /** Everything the turn said that a path of its footprint can lie at or under. */
  private claims(trail: Trail): string[] {
    return [...trail.named.keys(), ...trail.mentioned, ...this.ownFolders(trail)]
  }

  private stores(trail: Trail): Promise<readonly string[]> {
    return (trail.stores ??= Promise.resolve().then(() => this.deps.options.stores()))
  }

  /** The checkouts and stores: what they hold is never a footprint, so it is never a claim and never read. */
  private async held(trail: Trail): Promise<RuleFolder[]> {
    const tracked = this.deps.tracked().map((folder): RuleFolder => ({ folder, rule: "tracked", why: "a tracked checkout" }))
    const stores = (await this.stores(trail)).map((folder): RuleFolder => ({ folder, rule: "store", why: "a harness's store or Mako's data" }))
    return [...tracked, ...stores]
  }

  /**
   * The turn's changed files: a claim whose own times say it changed since the turn began, and those of the files in
   * each folder it named or ran in. A folder its output only mentioned isn't walked: a listing says nothing of what's
   * inside. Left alone, without a stat: a container, anything a checkout or a store holds, and another app's data
   * (macOS would ask the person). A turn with no such claim touches nothing.
   */
  private async read(trail: Trail): Promise<void> {
    const claims = new Set(this.claims(trail))
    if (!claims.size) return
    const started = performance.now()
    const held = new FolderRules(await this.held(trail))
    const own = this.ownFolders(trail)
    const folders = new Set<string>()
    const looked = [...claims].filter((path) => !container(path, this.deps.options.roots) && !this.sealed(path) && !held.find(path))
    await mapLimit(looked, PARALLEL, async (path) => {
      const stat = await this.statOf(trail, path)
      if (stat?.kind === "directory" && (own.has(path) || trail.named.has(path)) && this.walkable(path)) folders.add(path)
      else if (stat?.kind === "file" && changedSince(stat, trail.start)) trail.paths.add(path)
    })
    const budget = { left: WALK_MAX }
    // A claim folder inside another is walked with the outer one.
    for (const folder of [...folders].sort()) if (!holds(folders, parent(folder))) await this.walk(trail, folder, held, budget)
    trail.readMs += performance.now() - started
  }

  /**
   * Whether a claimed folder is one a turn's files are looked for in: under the home or a temporary folder, and no
   * cache or package store. A system folder or an installed app a turn only looked at changes on its own.
   */
  private walkable(folder: string): boolean {
    const { home, roots } = this.deps.options
    return roots.some((root) => within(root, folder)) && !staticNoise(folder, home, roots)
  }

  /** The files under a claimed folder changed since the turn began, with the checkouts and stores inside it left out and counted. */
  private async walk(trail: Trail, folder: string, held: FolderRules, budget: { left: number }): Promise<void> {
    const { home, roots } = this.deps.options
    const left = new Map<string, RuleFolder>()
    const skip = (inside: string) => {
      const path = under(folder, inside)
      const rule = held.find(path)
      if (rule) left.set(rule.folder, rule)
      if (rule || this.sealed(path) || staticNoise(path, home, roots)) return true
      if (budget.left <= 0) {
        trail.complete = false
        return true
      }
      budget.left -= 1
      return false
    }
    const files = await this.deps.ports.fs.walk(folder, skip).catch((error: Error) => {
      this.unreadable(trail, folder, error)
      return []
    })
    for (const rule of left.values()) {
      trail.ignored += 1
      trail.exclusions.add(rule.rule, rule.folder, 1, rule.why)
    }
    await mapLimit(files.map((file) => under(folder, file)), PARALLEL, async (path) => {
      const stat = await this.statOf(trail, path)
      if (stat && changedSince(stat, trail.start)) trail.paths.add(path)
    })
  }

  /**
   * Another app's data, never stat-ed, read or walked: its container under the home folder, or its own
   * folder in a temporary one (`com.electron.wispr-flow.ShipIt.QHgtYIUi`, an update it stages there). A turn that only
   * listed the temporary folder once read another app's update package as its own footprint.
   */
  private sealed(path: string): string | undefined {
    return otherAppsData(path, this.deps.options.home) ?? otherAppsTemporary(path, this.deps.options.roots.filter((root) => root !== this.deps.options.home))
  }

  /**
   * A path's stat for a footprint; undefined for one that can't be read, which is left out and the footprint said
   * incomplete, never the turn's whole read lost.
   */
  private statOf(trail: Trail, path: string): Promise<TrackerFileStat | null | undefined> {
    return this.deps.ports.fs.stat(path).catch((error: Error) => this.unreadable(trail, path, error))
  }

  private unreadable(trail: Trail, path: string, error: Error): undefined {
    trail.complete = false
    this.deps.log("a footprint path could not be read", { path, error: error.message })
    return undefined
  }

  private evidence(trail: Trail): TurnEvidence {
    return { named: trail.named, mentioned: trail.mentioned, cwds: this.ownFolders(trail) }
  }

  reported(call: ReportedCall): void {
    const trail = this.trailOf(call.session, call.turn)
    if (!trail) return
    for (const effect of call.effects) {
      if (effect.kind === "command") {
        for (const path of effect.named ?? []) this.name(trail, path, "write")
        if (effect.cwd) trail.cwds.add(this.canonical(effect.cwd))
      } else if (effect.kind === "rename") {
        this.name(trail, effect.from, "write")
        this.name(trail, effect.to, "write")
      } else this.name(trail, effect.path, effect.kind === "read" ? "read" : "write")
    }
  }

  /** The trail of a Session's turn: the one named, else the one running. */
  private trailOf(session: string, turn: string | undefined): Trail | undefined {
    if (turn) return this.trails.get(trailKey(session, turn))
    let open: Trail | undefined
    for (const trail of this.trails.values()) if (trail.session === session && trail.end === undefined) open = trail
    return open
  }

  private name(trail: Trail, given: string, access: "read" | "write"): void {
    const path = this.canonical(given)
    const known = trail.named.get(path)
    if (known === "write" || (!known && trail.named.size >= MAX_NAMED)) return
    trail.named.set(path, access)
  }

  /**
   * Every footprint being read. With `folders`, only the footprints being written for turns that ran in or around
   * them: a count or a checkpoint of one checkout never waits on another Thread's read, which with many Threads at
   * work is always under way (27 scoped waits gave up after 15 s in 16 minutes, 2026-11-17).
   */
  async settled(folders?: readonly string[]): Promise<void> {
    const around = folders?.map((folder) => this.canonical(folder))
    const waited = () => [...this.reads].filter(([, trail]) => !around ||
      [...trail.cwds].some((cwd) => around.some((folder) => within(folder, cwd) || within(cwd, folder)))).map(([read]) => read)
    for (let reads = waited(); reads.length; reads = waited()) await Promise.all(reads)
  }

  close(): void {
    this.closed = true
  }

  /**
   * A turn's footprint from what its read gathered: every path through the
   * rules, the kept ones saved. The stores, the other sessions' folders and
   * their ids each cross to the host process, so each is asked for once.
   */
  private async decide(trail: Trail): Promise<void> {
    const end = trail.end ?? this.now()
    const evidence = this.evidence(trail)
    const { home, roots } = this.deps.options
    const own = [...trail.cwds]
    // Another session's folder never takes the Thread's own: a session in `~/work` says nothing about `~/work/api` the Thread runs in.
    const others = (await this.deps.options.others?.(trail.thread, trail.start) ?? [])
      .filter((item) => !container(item.folder, roots) && !own.some((folder) => within(item.folder, folder)))
      .map((item): RuleFolder => ({ folder: item.folder, rule: "other-session", why: item.why }))
    const folders = [...await this.held(trail), ...others]
    const exclusions = trail.exclusions
    const started = performance.now()
    const input: FootprintInput = {
      home,
      roots,
      folders,
      turn: evidence,
      others: this.othersNamed(trail),
      sessions: await this.deps.options.sessions?.(trail.thread),
    }
    const rules = new FolderRules(folders)
    const at = this.now()
    const entries: FootprintEntry[] = []
    const bases = new Map<FootprintBasis, number>()
    const entry = async (path: string, access: "read" | "write", basis: FootprintBasis): Promise<"kept" | "folder" | "unreadable"> => {
      const stat = await this.statOf(trail, path)
      if (stat === undefined) return "unreadable"
      if (stat && stat.kind !== "file") return "folder"
      const secret = secretPath(path)
      const kept: FootprintEntry = { thread: trail.thread, session: trail.session, turn: trail.turn, path, access, evidence: strength(basis), basis, at, secret }
      if (access === "write" && stat) {
        kept.size = stat.size
        if (!secret && stat.size <= READ_LIMIT) {
          const bytes = await this.deps.ports.fs.read(path).catch((error: Error) => this.unreadable(trail, path, error) ?? null)
          if (bytes) kept.ref = contentRef(bytes)
        }
      }
      entries.push(kept)
      bases.set(basis, (bases.get(basis) ?? 0) + 1)
      return "kept"
    }
    const explain = this.deps.options.explain
    const decided = (path: string, verdict: PathVerdict) => explain?.({ thread: trail.thread, turn: trail.turn }, path, verdict)
    const turn = new Turn()
    // Another app's container is never stat-ed or read here, even when the turn's calls named it: macOS would ask the
    // person whether Mako may access that app's data, on every turn that touched it. The Fin's own call already read it.
    for (const path of [...trail.paths].sort()) {
      await turn.share()
      const sealed = this.sealed(path)
      if (sealed) {
        exclusions.add("noise", sealed, 1, "another app's data")
        decided(path, { rule: "noise", group: sealed, why: "another app's data" })
        continue
      }
      const verdict = classify(path, input, rules)
      if (!verdict.kept) {
        exclusions.add(verdict.rule, verdict.group, 1, verdict.why)
        decided(path, { rule: verdict.rule, group: verdict.group, why: verdict.why })
        continue
      }
      // Only the turn's window links it: no row, no stat, no read, only a count.
      if (verdict.basis === "window") {
        exclusions.add("unclaimed", parent(path))
        decided(path, { rule: "unclaimed", group: parent(path) })
        continue
      }
      if (await entry(path, verdict.access, verdict.basis) === "kept") decided(path, { kept: verdict.basis })
    }
    // Paths its calls named that didn't change: read, or written to what they already held.
    for (const [path, access] of trail.named) {
      if (trail.paths.has(path) || this.sealed(path)) continue
      const folder = rules.find(path)
      if (folder?.rule === "tracked" || folder?.rule === "store" || staticNoise(path, home, roots)) continue
      if ((await this.statOf(trail, path))?.kind !== "file") continue
      await entry(path, access, "named")
    }
    this.deps.store.transaction(() => {
      for (const kept of entries) this.deps.store.addFootprint(kept)
    })
    const summary: FootprintTurn = {
      thread: trail.thread, session: trail.session, turn: trail.turn, start: trail.start, end,
      read: trail.paths.size, ignored: trail.ignored, complete: trail.complete,
      kept: { strong: entries.length, weak: 0 },
      bases: Object.fromEntries(bases),
      excluded: Object.fromEntries(exclusions.byRule),
      groups: exclusions.top(GROUPS_KEPT),
      ms: { read: round(trail.readMs), classify: round(performance.now() - started) },
    }
    this.deps.store.saveFootprintTurn(summary)
    this.logTurn(summary)
    this.forgetEnded()
  }

  /**
   * The folders the turn ran in that stand for it: its Session's folder and
   * its commands', when no checkout holds them and they're not the home or
   * temporary folder itself.
   */
  private ownFolders(trail: Trail): Set<string> {
    const tracked = this.deps.tracked()
    const own = new Set<string>()
    for (const folder of trail.cwds) {
      if (container(folder, this.deps.options.roots) || tracked.some((root) => within(root, folder))) continue
      own.add(folder)
    }
    return own
  }

  /** What other Threads' calls named or their output mentioned while this turn ran. */
  private othersNamed(trail: Trail): Set<string> {
    const end = trail.end ?? this.now()
    const named = new Set<string>()
    for (const other of this.trails.values()) {
      if (other.thread === trail.thread || other.start > end || (other.end !== undefined && other.end < trail.start)) continue
      for (const path of other.named.keys()) named.add(path)
      for (const path of other.mentioned) named.add(path)
    }
    return named
  }

  private forgetEnded(): void {
    const before = this.now() - KEEP_ENDED_MS
    for (const [key, trail] of this.trails) if (trail.end !== undefined && trail.end < before) this.trails.delete(key)
  }

  /* --------------------------------------------------------- logs */

  /** One line at most every ten seconds, summing the turns read since. */
  private logTurn(turn: FootprintTurn): void {
    this.unlogged.push(turn)
    const now = this.now()
    if (now - this.logged < LOG_EVERY_MS) return
    this.logged = now
    const batch = this.unlogged
    this.unlogged = []
    const sum = (pick: (item: FootprintTurn) => number) => batch.reduce((total, item) => total + pick(item), 0)
    this.deps.log("footprints read", {
      turns: batch.length,
      read: sum((item) => item.read),
      ignored: sum((item) => item.ignored),
      strong: sum((item) => item.kept.strong),
      unclaimed: sum((item) => item.excluded.unclaimed ?? 0),
      maxReadMs: Math.max(...batch.map((item) => item.ms.read)),
      maxClassifyMs: Math.max(...batch.map((item) => item.ms.classify)),
    })
  }
}

const round = (ms: number) => Math.round(ms * 100) / 100

/** How long the rules hold the host's one thread before sockets and timers get a turn. */
const SLICE_MS = 8

/**
 * A turn's paths go through the rules a slice at a time: a busy temporary
 * folder once gave one turn 142,000 paths, classified in one 13-second run.
 */
class Turn {
  private started = performance.now()

  async share(): Promise<void> {
    if (performance.now() - this.started < SLICE_MS) return
    await new Promise<void>((resolve) => setImmediate(resolve))
    this.started = performance.now()
  }
}
/** Whether a file's times say it was written, made or put there since `at`. */
function changedSince(stat: TrackerFileStat, at: number): boolean {
  const since = BigInt(at) * 1_000_000n
  return stat.mtimeNs >= since || stat.ctimeNs >= since
}

/** A bundle id as a folder name: reverse DNS under a common top-level domain, three parts or more (`com.apple.Safari`, `com.electron.app.ShipIt.x`). */
const BUNDLE_ID = /^(?:com|org|net|io|dev|app|co|me|ai|us|uk|de|fr|jp|group)\.[A-Za-z0-9-]+\.[A-Za-z0-9._-]+$/

/**
 * The folder of another app's that holds `path` in one of the temporary `roots`: the folder right under the root
 * named by a bundle id, as macOS apps and their updaters name theirs. Undefined for anything else, a turn's own
 * `mktemp -d` folder among them.
 */
export function otherAppsTemporary(path: string, roots: readonly string[]): string | undefined {
  for (const root of roots) {
    if (!within(root, path) || path === root) continue
    const name = insideOf(root, path).split("/")[0]!
    if (BUNDLE_ID.test(name)) return `${root}${separatorOf(root)}${name}`
  }
  return undefined
}

/** Whether `path` is one of `folders` or inside one: one lookup per folder on the way up. */
function holds(folders: ReadonlySet<string>, path: string): boolean {
  if (!folders.size) return false
  const sep = separatorOf(path)
  for (let end = path.length; end > 0; end = path.lastIndexOf(sep, end - 1)) if (folders.has(end === path.length ? path : path.slice(0, end))) return true
  return false
}
