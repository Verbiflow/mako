import { hostLog, hostWarn } from "../base/host-log.js"

/**
 * The Thread's folder on a cloud machine, as its agent last said: made at `path`, or why it couldn't be: `problem` for
 * the host's own messages (the step, the path and the agent's words), `reason` the agent's words alone.
 */
export type MachineWorkspaceOutcome = { path: string; asked?: string } | { problem: string; reason: string }

/** How long a move or a start waits for the agent to make the folder again: a clone that's tried again, with room. */
export const WORKSPACE_RETRY_MS = 90_000

/**
 * The Thread's folder on a cloud machine, which its agent makes as the machine boots (a clone of the Thread's
 * repository). A clone can fail on something that passes (the repository's host dropped a fetch, its person gave
 * Mako's GitHub App access since), and the machine may wait paused for hours before a move or a start asks for it, so
 * what failed is asked again when one needs it (`settled`, `unmade`): the agent clones afresh, and the move or start
 * goes on with the folder or the newest reason it wasn't made.
 */
/** A folder the agent said it made that holds no clone. */
function notAClone(path: string): MachineWorkspaceOutcome {
  hostWarn("machine", "the Thread's folder the agent made isn't a clone; it's asked for again", { path })
  return { problem: `${path} isn't a clone of the Thread's repository`, reason: "The cloud machine's copy of the repository isn't there yet." }
}

export class MachineWorkspace {
  #outcome: MachineWorkspaceOutcome | undefined
  readonly #waiters: Array<(outcome: MachineWorkspaceOutcome) => void> = []
  #again: Promise<MachineWorkspaceOutcome> | undefined
  readonly #retry: () => boolean
  readonly #retryMs: number
  readonly #isClone: (path: string) => boolean

  /**
   * `retry` asks the agent to make the folder again, answering false when it can't be asked. `isClone`: whether a folder
   * the agent said it made holds the clone (`.git`) as it's asked for: one that doesn't (a staging move found "not a git
   * repository" on a machine kept ready, 2026-11-30) is asked for again, never answered as made.
   */
  constructor(retry: () => boolean, retryMs = WORKSPACE_RETRY_MS, isClone: (path: string) => boolean = () => true) {
    this.#retry = retry
    this.#retryMs = retryMs
    this.#isClone = isClone
  }

  /** The agent made the folder; `asked`, on a slot, the folder moves name for it. */
  opened(path: string, asked?: string): void {
    this.#settle(asked === undefined ? { path } : { path, asked })
  }

  /** The folder as the agent last said it made it, with the folder moves name for it; undefined while it isn't made. */
  get made(): { path: string; asked?: string } | undefined {
    return this.#outcome && "path" in this.#outcome ? this.#outcome : undefined
  }

  /** The agent said why it couldn't make the folder: `reason` in its own words, `problem` with where it failed. */
  failed(problem: string, reason = problem): void {
    this.#settle({ problem, reason })
  }

  /** Why the folder wasn't made, as the agent last said; undefined while it's made or still being made. */
  get problem(): string | undefined {
    return this.#outcome && "problem" in this.#outcome ? this.#outcome.problem : undefined
  }

  /**
   * The folder once the agent made it, or why it couldn't. One that failed is asked for again, once per ask (several
   * asking at once share it), and the answer is the agent's new word, or the old one if none came in time.
   */
  async settled(): Promise<MachineWorkspaceOutcome> {
    const said = this.#outcome ?? (await this.#next())
    const outcome = "path" in said && !this.#isClone(said.path) ? notAClone(said.path) : said
    if (!("problem" in outcome)) return outcome
    this.#again ??= this.#tryAgain(outcome).finally(() => {
      this.#again = undefined
    })
    return this.#again
  }

  /**
   * Why the folder isn't made, for a start that would otherwise run outside it: the agent's words after asking it
   * again (`settled`), or undefined once it's made. Undefined at once while the agent never said it failed: the
   * Thread has no repository, so its harness works in the host's home.
   */
  async unmade(): Promise<string | undefined> {
    if (this.problem === undefined) return undefined
    const outcome = await this.settled()
    return "reason" in outcome ? outcome.reason : undefined
  }

  async #tryAgain(failed: { problem: string; reason: string }): Promise<MachineWorkspaceOutcome> {
    if (!this.#retry()) return failed
    const began = performance.now()
    hostLog("machine", "asked the agent to make the Thread's folder again", { problem: failed.problem })
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), this.#retryMs)
      timer.unref()
    })
    const next = await Promise.race([this.#next(), late])
    clearTimeout(timer)
    if (!next) {
      hostWarn("machine", "the agent didn't say whether it made the Thread's folder again", { waitedMs: this.#retryMs })
      return failed
    }
    if ("path" in next && !this.#isClone(next.path)) {
      hostWarn("machine", "the agent said it made the Thread's folder again, and it still isn't a clone", { path: next.path })
      return notAClone(next.path)
    }
    if ("path" in next) hostLog("machine", "the Thread's folder was made on asking again", { ms: Math.round(performance.now() - began) })
    return next
  }

  #next(): Promise<MachineWorkspaceOutcome> {
    return new Promise((resolve) => this.#waiters.push(resolve))
  }

  #settle(outcome: MachineWorkspaceOutcome): void {
    this.#outcome = outcome
    for (const waiter of this.#waiters.splice(0)) waiter(outcome)
  }
}
