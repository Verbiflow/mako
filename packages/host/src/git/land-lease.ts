import type { Git } from "@mako/git"
import { hostLog } from "../base/host-log.js"
import type { Landing } from "./pull-requests.js"

/**
 * Landing on a base branch, one at a time on this host (`pull_request_merge`). Two Threads merging into the same base
 * back to back each merge a branch that was green against a base that no longer exists; the land lease puts them in
 * line and makes the second bring the first's land in before it merges. A repository whose base uses GitHub's merge
 * queue already lines them up: the lease defers to it and only enqueues.
 *
 * The lease is held by the Thread merging, for one merge, at most `LAND_HOLD_MS`; it goes when the merge ends, and one
 * held past its hold (a host stopped mid-merge is the only way) is taken back by the next lander.
 */

/** The longest one merge holds a base: past it, the next lander takes the lease back. */
export const LAND_HOLD_MS = 15 * 60_000

/** Who holds a base now. */
export interface LandHolder {
  /** The conversation merging. */
  conversation: string
  /** As the person reads it: its Thread's title, or "another Thread". */
  label: string
  pull: number
  since: number
}

/** The last land on a base, by whom and what the base was after it. */
export interface Landed {
  conversation: string
  label: string
  pull: number
  /** The base's commit right after the land, as fetched: a branch that doesn't hold it hasn't brought that land in. */
  commit?: string
  at: number
}

/** The lease's key: one base of one repository. */
export function landKey(repository: string, base: string): string {
  return `${repository.toLowerCase()}#${base}`
}

export class LandLeases {
  readonly #held = new Map<string, LandHolder>()
  readonly #landed = new Map<string, Landed>()
  readonly #now: () => number

  constructor(now: () => number = () => Date.now()) {
    this.#now = now
  }

  /** Takes `key` for `holder`, or answers who has it: the same conversation taking it again keeps it. */
  take(key: string, holder: Omit<LandHolder, "since">): LandHolder | undefined {
    const held = this.#held.get(key)
    if (held && held.conversation !== holder.conversation && this.#now() - held.since < LAND_HOLD_MS) return held
    this.#held.set(key, { ...holder, since: this.#now() })
    return undefined
  }

  /** `conversation`'s merge ended: the base is free; `landed`, it merged, and the next lander must bring it in. */
  release(key: string, conversation: string, landed?: Omit<Landed, "at">): void {
    if (this.#held.get(key)?.conversation === conversation) this.#held.delete(key)
    if (landed) this.#landed.set(key, { ...landed, at: this.#now() })
  }

  /** The last land on `key` by a conversation other than `conversation`, if it's recent enough to matter. */
  landedBy(key: string, conversation: string): Landed | undefined {
    const landed = this.#landed.get(key)
    return landed && landed.conversation !== conversation ? landed : undefined
  }

  holder(key: string): LandHolder | undefined {
    const held = this.#held.get(key)
    return held && this.#now() - held.since < LAND_HOLD_MS ? held : undefined
  }
}

/** "Waits to land: Backend is landing #431 (since 10:04)", as a refusal and a waiting row say it. */
export function landWaitWords(holder: LandHolder): string {
  const since = new Date(holder.since).toISOString().slice(11, 16)
  return `Waits to land: ${holder.label} is landing #${holder.pull} into this base (since ${since} UTC). Call pull_request_merge again once it has landed; then bring its change into this branch first.`
}

/** What one merge's turn at its base reads. */
export interface LandingInput {
  git: Git
  leases: LandLeases
  conversation: string
  label: string
  /** The checkout the merge is called from: its branch is the pull request's. */
  root: string
  /** Whether the base lands through GitHub's merge queue (`mergeQueueRequired`). */
  queue(root: string, repository: string, base: string): Promise<boolean>
}

/**
 * One merge's turn at its base on this host: a base with GitHub's merge queue is the queue's to line up; else the
 * lease, and a land another Thread made since that this branch doesn't hold refuses, naming it and what to do.
 */
export function landing(input: LandingInput): Landing {
  const { git, leases, conversation, label, root } = input
  return {
    async begin(pull, repository) {
      if (await input.queue(root, repository, pull.base)) return { queue: true }
      const key = landKey(repository, pull.base)
      const holder = leases.take(key, { conversation, label, pull: pull.number })
      if (holder) throw new Error(landWaitWords(holder))
      const before = leases.landedBy(key, conversation)
      if (before?.commit && !(await holds(git, root, before.commit))) {
        leases.release(key, conversation)
        throw new Error(`#${pull.number} doesn't have #${before.pull}, which ${before.label} landed into ${pull.base} since: its checks passed against a ${pull.base} that's gone. Bring ${pull.base} in (worktree_update), push, let its checks pass, then merge.`)
      }
      return { queue: false }
    },
    async end(pull, repository, merged) {
      const commit = merged ? await landedTip(git, root, pull.base) : undefined
      leases.release(landKey(repository, pull.base), conversation, merged ? { conversation, label, pull: pull.number, ...(commit && { commit }) } : undefined)
      if (merged) hostLog("pull-requests", "landed", { base: pull.base, pull: pull.number, ...(commit && { commit }) })
    },
  }
}

/** Whether this checkout's branch holds `commit`; true when Git can't say, which never blocks a merge on a guess. */
async function holds(git: Git, root: string, commit: string): Promise<boolean> {
  try {
    await git.output(root, ["cat-file", "-e", `${commit}^{commit}`])
  } catch {
    return true
  }
  try {
    await git.output(root, ["merge-base", "--is-ancestor", commit, "HEAD"])
    return true
  } catch {
    return false
  }
}

/** `base` on origin right after a land, fetched; undefined when the fetch or the read fails. */
async function landedTip(git: Git, root: string, base: string): Promise<string | undefined> {
  try {
    await git.run({ cwd: root, args: ["fetch", "--quiet", "origin", `refs/heads/${base}:refs/remotes/origin/${base}`] })
    return await git.output(root, ["rev-parse", `refs/remotes/origin/${base}`])
  } catch {
    return undefined
  }
}
