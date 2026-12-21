import type { Git } from "@mako/git"
import { LAND_HOLD_MS, LAND_RENEW_MS, landLeaseKey, type LandLeaseAnswer, type LandLeaseAsk } from "@mako/protocol/land-lease"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { Landing } from "./pull-requests.js"

/**
 * Landing on a base branch, one at a time (`pull_request_merge`). Two Threads merging into the same base back to back
 * each merge a branch that was green against a base that no longer exists; the land lease puts them in line and makes
 * the second bring the first's land in before it merges. A repository whose base uses GitHub's merge queue already
 * lines them up: the lease defers to it and only enqueues.
 *
 * The lease is the account's where the account holds one (`AccountLandLeases`, `@mako/protocol/land-lease`): one per
 * repository and base across every device and cloud machine of the person's. A host that isn't signed in, or whose
 * account has no path for it, keeps it on its own, as before (`LandLeases`). Either way it's held by the Thread
 * merging, for one merge, at most `LAND_HOLD_MS` from its last take; the account's is taken again every
 * `LAND_RENEW_MS` while the merge is under way. It goes when the merge ends, and one held past its hold (a host stopped
 * mid-merge is the only way) is taken back by the next lander.
 */

export { LAND_HOLD_MS }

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
function landKey(repository: string, base: string): string {
  return landLeaseKey(repository, base)
}

/** Where a base's turn is kept: this host's own (`LandLeases`), or the account's (`AccountLandLeases`). */
export interface LandBook {
  /** Takes `key` for `holder`, or answers who has it, with the last land on it by another Thread. */
  claim(key: string, holder: Omit<LandHolder, "since">): Promise<{ by: LandHolder } | { mine: true; landed?: Landed }>
  /** `conversation`'s merge ended: the base is free; `landed`, it merged, and the next lander must bring it in. */
  free(key: string, conversation: string, landed?: Omit<Landed, "at">): Promise<void>
}

/** This host's own turns at each base, in memory. */
export class LandLeases implements LandBook {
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

  async claim(key: string, holder: Omit<LandHolder, "since">): Promise<{ by: LandHolder } | { mine: true; landed?: Landed }> {
    const by = this.take(key, holder)
    if (by) return { by }
    const landed = this.landedBy(key, holder.conversation)
    return { mine: true, ...(landed && { landed }) }
  }

  async free(key: string, conversation: string, landed?: Omit<Landed, "at">): Promise<void> {
    this.release(key, conversation, landed)
  }
}

/** The account's land lease as a host asks it: on a device's sign-in or a machine's credential; `unserved` from an account without it. */
export interface LandAccount {
  /** Whether this host may ask now: signed in, on a link that agreed the account holds it. */
  open(): boolean
  ask(ask: LandLeaseAsk): Promise<LandLeaseAnswer | "unserved">
}

interface AccountLandLeasesDeps {
  /** This host's own, for a host the account can't serve. */
  local: LandLeases
  account(): LandAccount | undefined
  /** Takes the account's lease again while a merge is under way; `setInterval` unless given. */
  every?(ms: number, run: () => void): () => void
}

/**
 * Turns at each base held by the account, across the person's devices and machines. A host that isn't signed in, an
 * account without the lease (`unserved`), or one that can't be reached keeps this host's own, so a merge never waits on
 * the account. While a merge holds the account's lease it's taken again every `LAND_RENEW_MS`; one the account says
 * another took meanwhile (its hold ran out) is said in the log, and the merge's end lets go of nothing of theirs.
 */
export class AccountLandLeases implements LandBook {
  readonly #deps: AccountLandLeasesDeps
  /** By key and conversation: the account's lease this host holds, and how to stop taking it again. */
  readonly #held = new Map<string, { account: LandAccount; stop: () => void }>()

  constructor(deps: AccountLandLeasesDeps) {
    this.#deps = deps
  }

  async claim(key: string, holder: Omit<LandHolder, "since">): Promise<{ by: LandHolder } | { mine: true; landed?: Landed }> {
    const account = this.#deps.account()
    if (account?.open()) {
      const ask: LandLeaseAsk = { ask: "take", key, holder: { id: holder.conversation, label: holder.label.slice(0, 200), pull: holder.pull } }
      try {
        const answer = await account.ask(ask)
        if (answer !== "unserved" && "held" in answer) {
          const landed = answer.landed && answer.landed.id !== holder.conversation ? { conversation: answer.landed.id, label: answer.landed.label, pull: answer.landed.pull, ...(answer.landed.commit && { commit: answer.landed.commit }), at: answer.landed.at } : undefined
          if (!answer.held) return { by: { conversation: answer.by.id, label: answer.by.label, pull: answer.by.pull, since: answer.by.since } }
          this.#hold(key, holder.conversation, account, ask)
          return { mine: true, ...(landed && { landed }) }
        }
        hostLog("pull-requests", "this device lands by its own lease", { key, why: "the account holds no land lease" })
      } catch (error) {
        hostWarn("pull-requests", "this device lands by its own lease", { key, why: `the account's lease wasn't reached: ${errorMessage({ error })}` })
      }
    }
    return this.#deps.local.claim(key, holder)
  }

  async free(key: string, conversation: string, landed?: Omit<Landed, "at">): Promise<void> {
    const held = this.#held.get(`${key}\n${conversation}`)
    if (!held) return this.#deps.local.free(key, conversation, landed)
    held.stop()
    this.#held.delete(`${key}\n${conversation}`)
    try {
      await held.account.ask({ ask: "release", key, id: conversation, ...(landed && { landed: { label: landed.label.slice(0, 200), pull: landed.pull, ...(landed.commit && { commit: landed.commit }) } }) })
    } catch (error) {
      // Its hold runs out on its own; the land it made is what the next lander here or elsewhere reads from its base.
      hostWarn("pull-requests", "the account's land lease wasn't let go; its hold runs out", { key, error: errorMessage({ error }) })
    }
  }

  #hold(key: string, conversation: string, account: LandAccount, ask: LandLeaseAsk): void {
    const id = `${key}\n${conversation}`
    this.#held.get(id)?.stop()
    const every = this.#deps.every ?? ((ms, run) => {
      const timer = setInterval(run, ms)
      timer.unref()
      return () => clearInterval(timer)
    })
    const stop = every(LAND_RENEW_MS, () => {
      void account.ask(ask).then(
        (answer) => {
          if (answer !== "unserved" && "held" in answer && !answer.held) {
            hostWarn("pull-requests", "the account's land lease went to another lander: its hold ran out", { key, by: answer.by.label, pull: answer.by.pull })
            this.#held.get(id)?.stop()
          }
        },
        (error: Error) => hostLog("pull-requests", "the account's land lease wasn't taken again; it's tried at the next", { key, error: errorMessage({ error }) }),
      )
    })
    this.#held.set(id, { account, stop })
  }
}

/** "Waits to land: Backend is landing #431 (since 10:04)", as a refusal and a waiting row say it. */
function landWaitWords(holder: LandHolder): string {
  const since = new Date(holder.since).toISOString().slice(11, 16)
  return `Waits to land: ${holder.label} is landing #${holder.pull} into this base (since ${since} UTC). Call pull_request_merge again once it has landed; then bring its change into this branch first.`
}

/** Another lander has the base now: nothing was merged, and the same call works once it's done. */
export class LandWaitError extends Error {
  override readonly name = "LandWaitError"
}

/** The branch lacks a land another Thread made on its base since: nothing was merged, and the base goes in first. */
export class BaseMovedError extends Error {
  override readonly name = "BaseMovedError"
}

/** What one merge's turn at its base reads. */
interface LandingInput {
  git: Git
  leases: LandBook
  conversation: string
  label: string
  /** The checkout the merge is called from: its branch is the pull request's, unless `tip` names the head to land. */
  root: string
  /** The pull request's head, landed by its number from a checkout that may be on another branch. */
  tip?: string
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
      const took = await leases.claim(key, { conversation, label, pull: pull.number })
      if ("by" in took) throw new LandWaitError(landWaitWords(took.by))
      const before = took.landed
      if (before?.commit && !(await holds(git, root, before.commit, pull.number, input.tip))) {
        await leases.free(key, conversation)
        throw new BaseMovedError(`#${pull.number} doesn't have #${before.pull}, which ${before.label} landed into ${pull.base} since: its checks passed against a ${pull.base} that's gone. Bring ${pull.base} in (worktree_update), push, let its checks pass, then merge.`)
      }
      return { queue: false }
    },
    async end(pull, repository, merged) {
      const commit = merged ? await landedTip(git, root, pull.base) : undefined
      await leases.free(landKey(repository, pull.base), conversation, merged ? { conversation, label, pull: pull.number, ...(commit && { commit }) } : undefined)
      if (merged) hostLog("pull-requests", "landed", { base: pull.base, pull: pull.number, ...(commit && { commit }) })
    },
  }
}

/** Whether `tip`, else this checkout's branch, holds `commit`; true when Git can't say, which never blocks a merge on a guess. */
async function holds(git: Git, root: string, commit: string, number: number, tip?: string): Promise<boolean> {
  try {
    // A head landed by its number may never have been in this checkout.
    if (tip) await git.output(root, ["cat-file", "-e", `${tip}^{commit}`]).catch(() => git.output(root, ["fetch", "--quiet", "origin", `refs/pull/${number}/head`]))
    for (const each of tip ? [commit, tip] : [commit]) await git.output(root, ["cat-file", "-e", `${each}^{commit}`])
  } catch {
    return true
  }
  try {
    await git.output(root, ["merge-base", "--is-ancestor", commit, tip ?? "HEAD"])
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
