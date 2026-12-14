import type { FileDiffMetadata, SelectionSide } from "@pierre/diffs"

export interface MatchEnd {
  path: string
  side: SelectionSide
  start: number
}

export interface LineMatch {
  here: MatchEnd
  there: MatchEnd
  length: number
}

export type Matches = ReadonlyMap<string, readonly LineMatch[]>
interface Run extends MatchEnd {
  lines: string[]
}
interface Anchor {
  run: Run
  index: number
}

const generated = /(^|\/)(?:vendor|generated|__generated__|node_modules)\/|\.(?:gen|generated|min)\./i
const boilerplate = /^\s*(?:\/[/*]|\*|#|import\b|export\s*\{|(?:const|let|var)\s+\w+\s*=\s*require\()/
const declaration = /^\s*(?:export )?(?:async )?function (\w+)/

function enclosingName(lines: string[], start: number) {
  for (let i = start - 1; i >= Math.max(0, start - 4); i--) {
    const previous = lines[i]!
    if (previous.trim() && !boilerplate.test(previous)) return declaration.exec(previous)?.[1]
  }
}

/** Keep changed rows only. A second occurrence on either side disqualifies that anchor, including a
 * duplicate in the same file or in a later preview. Never infer a move from a hash or normalized text. */
export function matchIndex() {
  const additions = new Map<string, Anchor | null>()
  const deletions = new Map<string, Anchor | null>()
  const pairs = new Set<string>()
  let rows = 0
  let units = 0
  let dirty = false
  let exhausted = false

  function* add(path: string, diff: FileDiffMetadata) {
    if (exhausted || generated.test(path)) return
    for (const lines of [diff.deletionLines, diff.additionLines])
      if (lines.slice(0, 5).some((line) => /@generated|code generated|do not edit/i.test(line.slice(0, 512)))) return
    for (const hunk of diff.hunks) {
      for (const part of hunk.hunkContent) {
        if (part.type !== "change") continue
        for (const side of ["deletions", "additions"] as const) {
          const count = part[side]
          if (!count) continue
          const old = side === "deletions"
          const offset = old ? part.deletionLineIndex : part.additionLineIndex
          const start = offset + (old ? hunk.deletionStart - hunk.deletionLineIndex : hunk.additionStart - hunk.additionLineIndex)
          const source = old ? diff.deletionLines : diff.additionLines
          const anchors = old ? deletions : additions
          const run: Run = { path, side, start, lines: [] }
          for (let index = 0; index < count; index++) {
            const line = source[offset + index]
            // Fail closed. A truncated index could falsely promote an ambiguous match.
            if (line === undefined || ++rows > 20_000 || (units += line.length) > 1_500_000) {
              exhausted = true
              return
            }
            run.lines.push(line)
            if (rows % 96 === 0) yield
            if (line.length < 12 || line.length > 512 || boilerplate.test(line) || line.replace(/\W/g, "").length < 10) continue
            anchors.set(line, anchors.has(line) ? null : { run, index })
            const before = deletions.get(line)
            const after = additions.get(line)
            if (before && after && before.run.path !== after.run.path) {
              pairs.add(line)
              dirty = true
            } else if (pairs.delete(line)) dirty = true
          }
        }
      }
    }
  }

  function* results(): Generator<void, Matches | undefined> {
    if (exhausted) return new Map()
    if (!dirty) return
    dirty = false
    const matches = new Map<string, LineMatch[]>()
    const covered = new Set<string>()
    let blocks = 0
    let work = 0
    const link = (here: MatchEnd, there: MatchEnd, length: number) => {
      const group = matches.get(here.path) ?? []
      group.push({ here, there, length })
      matches.set(here.path, group)
    }
    for (const key of pairs) {
      if (++work % 96 === 0) yield
      const a = deletions.get(key)
      const b = additions.get(key)
      if (!a || !b || covered.has(key)) continue
      const left = a.run.lines
      const right = b.run.lines
      const equal = (i: number) => left[a.index + i] !== undefined && left[a.index + i] === right[b.index + i]
      let lo = 0
      let hi = 1
      while (equal(lo - 1)) {
        lo--
        if (++work % 96 === 0) yield
      }
      while (equal(hi)) {
        hi++
        if (++work % 96 === 0) yield
      }
      // All other anchors in this contiguous block can be skipped.
      for (let i = lo; i < hi; i++) {
        covered.add(left[a.index + i]!)
        if (++work % 96 === 0) yield
      }
      while (lo < hi && !left[a.index + lo]?.trim()) lo++
      while (hi > lo && !left[a.index + hi - 1]?.trim()) hi--
      if (hi - lo < 4) continue
      const prev = left[a.index + lo - 1] ?? ""
      const other = right[b.index + lo - 1] ?? ""
      if ([prev, other, left[a.index + lo] ?? ""].some((line) => /^\s*(?:import|export)\s*\{/.test(line))) continue
      const one = enclosingName(left, a.index + lo)
      const two = enclosingName(right, b.index + lo)
      if (one && two && one !== two) continue
      let distinct = 0
      let chars = 0
      for (let i = lo; i < hi && (distinct < 3 || chars < 80); i++) {
        const line = left[a.index + i]!
        if (++work % 96 === 0) yield
        if (pairs.has(line)) distinct++
        chars += line.replace(/\s/g, "").length
      }
      if (distinct < 3 || chars < 80) continue
      const end = ({ run, index }: Anchor): MatchEnd => ({ path: run.path, side: run.side, start: run.start + index + lo })
      link(end(a), end(b), hi - lo)
      link(end(b), end(a), hi - lo)
      if (++blocks === 64) break
    }
    return matches
  }

  return { add, results, exhausted: () => exhausted }
}

function whenIdle(run: () => void) {
  if ("requestIdleCallback" in globalThis) {
    const task = requestIdleCallback(run, { timeout: 200 })
    return () => cancelIdleCallback(task)
  }
  const frame = requestAnimationFrame(run)
  return () => cancelAnimationFrame(frame)
}

/** Work only on bodies that arrived through the normal review queue. Every status has its own
 * index. A late writer update reuses the body, so there is nothing to index on that update. */
export function reviewMatches(defer = whenIdle) {
  let index = matchIndex()
  const pending = new Map<string, FileDiffMetadata>()
  const listeners = new Set<() => void>()
  let paths: Matches = new Map()
  let current: symbol | undefined
  let cancel: (() => void) | undefined
  let job: Generator<void, Matches | undefined> | undefined
  let staged: Matches | undefined
  let count = 0
  const publish = (next: Matches) => {
    paths = next
    for (const listener of listeners) listener()
  }

  function* scan(): Generator<void, Matches | undefined> {
    for (const [path, diff] of pending) {
      pending.delete(path)
      yield* index.add(path, diff)
      if (index.exhausted()) break
    }
    return yield* index.results()
  }

  function processBatch() {
    cancel = undefined
    const start = performance.now()
    do {
      job ??= scan()
      const result = job.next()
      if (result.done) {
        job = undefined
        if (index.exhausted()) {
          reset()
          return
        }
        // A preview can arrive while results are being assembled. It may disqualify a pair.
        staged = result.value ?? staged
        if (!pending.size) {
          if (staged) publish(staged)
          staged = undefined
          return
        }
      }
    } while (performance.now() - start < 2)
    schedule()
  }

  function schedule() {
    cancel ??= defer(processBatch)
  }

  function reset(revision?: symbol) {
    cancel?.()
    cancel = undefined
    current = revision
    pending.clear()
    job = undefined
    index = matchIndex()
    count = 0
    staged = undefined
    if (paths.size) publish(new Map())
  }

  return {
    reset,
    add(revision: symbol, path: string, diff: FileDiffMetadata) {
      if (revision !== current) return
      if (++count > 512) {
        reset()
        return
      }
      pending.set(path, diff)
      schedule()
    },
    get: (revision: symbol, path: string) => current === revision ? paths.get(path) : undefined,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export type ReviewMatches = ReturnType<typeof reviewMatches>
