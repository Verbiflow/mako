import { insideOf, under, within } from "../base/path-style.js"
import type { ChildState, Report, ThreadParent } from "../contracts/agents.js"
import { COLLIDE_FILES, scopeDriftLine } from "../contracts/children.js"
import { meetings, touchPath } from "../contracts/fin-overlap.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import { hostLog } from "../base/host-log.js"
import type { ThreadStore } from "../threads/index.js"
import type { Notice } from "./agent-wakes.js"

/** The most files kept as one Fin's stated writes for its `outsideTouches` audit, and the most Fins kept. */
const FIN_WRITES_PATHS = 1_024
const FIN_WRITES_KEPT = 256

interface FinScopeDriftDeps {
  store(): ThreadStore | undefined
  /** The folder the Fin's conversation works in, while it has one here. */
  cwdOf(child: string): string | undefined
  stateOf(edge: ThreadParent): ChildState
  /** The conversation of `thread` that hears its Fins (`Agents.frontOf`). */
  frontOf(thread: string, started: string): string | undefined
  rootOf(thread: string): string
  harnessOf(edge: ThreadParent): string
  harnessLabel(harness: string): string
  notice(conversation: string, apex: string, notice: Notice): void
  changedFiles?(child: string, cwd: string): Promise<readonly string[] | undefined>
  /** This host's generation as a writer of reports (`Agents.generation`). */
  generation: number
  now(): number
}

/**
 * The files each Fin that named its `touches` wrote, against those touches: a done Fin's report lists what it edited
 * outside them, and a Fin that writes into another active Fin's touches has its lead told once a pair, as it writes.
 * Never a block: files no other Fin named (a lockfile, a barrel) say nothing.
 */
export class FinScopeDrift {
  /** Pairs already told (`fin:other`). */
  private readonly told = new Set<string>()
  /** The files each Fin that named its touches stated it wrote, whatever its folder, newest Fin last. */
  private readonly writes = new Map<string, Set<string>>()

  private readonly deps: FinScopeDriftDeps

  constructor(deps: FinScopeDriftDeps) {
    this.deps = deps
  }

  /** A finished call of the open Fin `edge` stated it wrote `paths` (absolute). */
  wrote(edge: ThreadParent, paths: readonly string[]): void {
    if (!edge.asked.touches?.length) return
    const held = this.writes.get(edge.child) ?? new Set<string>()
    for (const path of paths) {
      if (held.size >= FIN_WRITES_PATHS) break
      held.add(path)
    }
    this.writes.delete(edge.child)
    this.writes.set(edge.child, held)
    if (this.writes.size > FIN_WRITES_KEPT) this.writes.delete(this.writes.keys().next().value!)
    this.check(edge, paths)
  }

  /** Repo-relative files the Fin edited outside its declared touches: its stated writes and its worktree's changes. */
  async outsideTouches(edge: ThreadParent): Promise<string[]> {
    const cwd = this.deps.cwdOf(edge.child)
    if (!cwd) return []
    const relative = this.relativeIn(cwd)
    const found = new Set<string>()
    for (const path of this.writes.get(edge.child) ?? []) {
      const rel = relative(path)
      if (rel) found.add(rel)
    }
    for (const file of (await this.deps.changedFiles?.(edge.child, cwd).catch(() => undefined)) ?? []) {
      const normalized = touchPath(file)
      if (normalized) found.add(normalized)
    }
    return this.outside(edge, [...found], relative)
  }

  /**
   * Repo-relative paths in `root`, mapping any Mako worktree back to its main checkout; undefined outside the
   * repository. Reads the worktree list once for every path it's asked.
   */
  private relativeIn(root: string): (path: string) => string | undefined {
    const worktrees = this.deps.store()?.worktrees() ?? []
    const inMain = (candidate: string): string => {
      const tree = worktrees.find((worktree) => within(worktree.path, candidate))
      return !tree ? candidate : candidate === tree.path ? tree.repoRoot : under(tree.repoRoot, insideOf(tree.path, candidate))
    }
    const mainRoot = inMain(root)
    return (path) => {
      const mainPath = inMain(path)
      return mainPath === mainRoot ? "" : within(mainRoot, mainPath) ? insideOf(mainRoot, mainPath) : undefined
    }
  }

  /** Edited repo-relative paths that meet none of `edge.asked.touches`. */
  private outside(edge: ThreadParent, edited: readonly string[], relative: (path: string) => string | undefined): string[] {
    const declared = (edge.asked.touches ?? []).flatMap((touch) => {
      const rel = touch.startsWith("/") ? relative(touch) : touchPath(touch)
      return rel === undefined ? [] : [rel]
    })
    if (!declared.length) return []
    return edited.filter((file) => !meetings([file], declared).length)
  }

  /**
   * Tells `edge`'s lead, once a pair, when it wrote outside its own touches into another active Fin's (of its Shiver
   * or another Apex's, in any worktree of the same repository).
   */
  private check(edge: ThreadParent, written: readonly string[]): void {
    const store = this.deps.store()
    const cwd = this.deps.cwdOf(edge.child)
    if (!store || !cwd || (edge.asked.wake ?? "decisions") !== "decisions") return
    const relative = this.relativeIn(cwd)
    const outside = this.outside(edge, written.flatMap((path) => {
      const rel = relative(path)
      return rel ? [rel] : []
    }), relative)
    if (!outside.length) return
    const front = this.deps.frontOf(edge.parent, edge.parentSession)
    if (!front) return
    for (const other of store.edges().all) {
      if (other.child === edge.child || other.closedAt !== undefined || other.placed || !other.asked.touches?.length) continue
      const key = `${edge.child}:${other.child}`
      if (this.told.has(key)) continue
      const { kind } = this.deps.stateOf(other)
      if (kind !== "starting" && kind !== "working" && kind !== "blocked" && kind !== "queued") continue
      const theirCwd = this.deps.cwdOf(other.child)
      const base = theirCwd ? relative(theirCwd) : undefined
      if (base === undefined) continue
      const theirs = other.asked.touches.flatMap((touch) => {
        const rel = touch.startsWith("/") ? relative(touch) : touchPath(touch)
        return rel === undefined ? [] : [base && !touch.startsWith("/") ? `${base}/${rel}` : rel]
      })
      const hit = meetings(outside, theirs)
      if (!hit.length) continue
      this.told.add(key)
      const otherLabel = other.parent === edge.parent
        ? `fin:${other.name}`
        : `${store.apex(this.deps.rootOf(other.parent))?.name ?? "another Thread"}'s fin:${other.name}`
      const shown = hit.slice(0, COLLIDE_FILES)
      const scopeDrift = { with: otherLabel, files: shown, more: hit.length - shown.length }
      const report: Report = {
        id: `scope-drift:${edge.child}:${other.child}`,
        child: ThreadIdSchema.parse(edge.child),
        status: "progress",
        summary: scopeDriftLine(scopeDrift),
        implicit: true,
        ownerGeneration: this.deps.generation,
        at: this.deps.now(),
      }
      hostLog("agents", "fin scope drift into active fin touches", { fin: edge.name, other: other.name, files: hit.length })
      const harness = this.deps.harnessOf(edge)
      this.deps.notice(front, this.deps.rootOf(edge.parent), {
        id: `notice:${report.id}`,
        report,
        label: `"${edge.name}" (${this.deps.harnessLabel(harness)})`,
        fin: { name: edge.name, harness },
        from: store.thread(edge.child)?.sessions[0] ?? edge.parentSession,
        scopeDrift,
      })
    }
  }
}
