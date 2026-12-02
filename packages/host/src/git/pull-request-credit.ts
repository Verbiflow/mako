import { creditedBody, withoutCredits } from "./commit-attribution.js"

/**
 * A pull request an agent opens or edits with its own `gh` (or GitHub's API, or an MCP server) rather than
 * `pull_request_open` carries whatever the harness wrote, `Generated with [Codex](…).` among it. Mako can't change the
 * body before it leaves: a `gh` of Mako's own first on `PATH` would lose to the one a login shell's profile puts first
 * (Homebrew's, on a Mac), and a cloud machine's profile sets `PATH` outright. So when a turn ends, the pull request of
 * the branch it worked on is read once, and put right if the turn made or changed it: one opened during the turn reads
 * as `pull_request_open` would have written it (`creditedBody`), and so does one edited during it that carries a
 * harness's credit. A pull request on any other branch, or one nobody touched during the turn, is never changed. Only
 * a branch that's been pushed is asked about, so most turns ask GitHub nothing.
 */

/** An open pull request from a branch, as GitHub's REST API answers it. */
export interface BranchPull {
  number: number
  body: string
  createdAt: string
  updatedAt: string
}

export interface PullRequestCreditDependencies {
  /** The branch checked out at `cwd`, when it's on one that has been pushed (a remote-tracking ref of its name). */
  pushedBranch(cwd: string): Promise<string | undefined>
  /** The open pull requests from `branch` of the repository at `cwd`, read from GitHub now. */
  pulls(cwd: string, branch: string): Promise<BranchPull[]>
  /** Replaces a pull request's body. */
  edit(cwd: string, number: number, body: string): Promise<void>
  /** Whether the setting puts Mako's line on what agents open. */
  on(): boolean
  now?(): number
  log?(message: string, facts: Record<string, string | number>): void
}

/** GitHub's clock and this computer's may differ by this much: a pull request made this long before the turn began counts as the turn's. */
const CLOCK_SLACK_MS = 2 * 60_000

export class PullRequestCredit {
  readonly #deps: PullRequestCreditDependencies
  /** When each conversation's running turn began. */
  readonly #began = new Map<string, number>()

  constructor(deps: PullRequestCreditDependencies) {
    this.#deps = deps
  }

  turnStarted(conversationId: string): void {
    if (!this.#began.has(conversationId)) this.#began.set(conversationId, this.#now())
  }

  /** The turn ended in `cwd`: its branch's pull request, put right if the turn made or changed it. Never throws. */
  async turnEnded(conversationId: string, cwd: string): Promise<void> {
    const began = this.#began.get(conversationId)
    this.#began.delete(conversationId)
    if (began === undefined || !cwd) return
    try {
      const branch = await this.#deps.pushedBranch(cwd)
      if (!branch) return
      const since = began - CLOCK_SLACK_MS
      for (const pull of await this.#deps.pulls(cwd, branch)) {
        const opened = Date.parse(pull.createdAt) >= since
        if (!opened && !(Date.parse(pull.updatedAt) >= since)) continue
        const body = pull.body.trimEnd()
        // Edited only: changed when a harness's credit is in it, which Mako's line stands in for.
        if (!opened && withoutCredits(body) === body) continue
        const next = creditedBody(body, this.#deps.on())
        if (next === body) continue
        await this.#deps.edit(cwd, pull.number, next)
        this.#deps.log?.("put an agent's pull request's credit right", { number: pull.number, opened: opened ? 1 : 0 })
      }
    } catch (error) {
      this.#deps.log?.("an agent's pull request couldn't be read or put right", { error: error instanceof Error ? error.message.slice(0, 200) : String(error) })
    }
  }

  /** The conversation closed: no turn of it is running. */
  forget(conversationId: string): void {
    this.#began.delete(conversationId)
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }
}
