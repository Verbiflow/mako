import { HOST_START_WINDOW_MS, HostLaunchFailedError } from "@mako/host/transport/service"

/** What a window's way back to its host needs: attach (start one if none), say there's no host, a timer, whether it still wants one. */
interface ReconnectDeps {
  /** Attaches to the profile's host, starting one if none runs, and opens the window's stream; settles once that's done or failed. */
  attach(): Promise<void>
  /** No host could be had (`HostLaunchFailedError`): the window's notice offers a restart at once. */
  gone(): void
  /** Runs `run` after `ms`; the returned function cancels it. */
  later(run: () => void, ms: number): () => void
  /** Whether the window still wants its host (not closed, not quitting). */
  wanted(): boolean
}

/** The first try after a drop: a host restarting is usually back by then. */
const FIRST_TRY_MS = 500
/** A failed launch or a host that immediately dies backs off up to one host startup window. */
const NEXT_TRY_MS = 2_000

/** Every window lost the same host. Share the launch and key exchange, then let each open its own stream. */
export function shareAttachment(attach: () => Promise<void>): () => Promise<void> {
  let pending: Promise<void> | undefined
  return () => pending ??= attach().finally(() => { pending = undefined })
}

export function later(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

/**
 * A window's way back to its host once its stream ends, as quiet as it can be: it tries again on a backoff, and says
 * there's no host to reach (`gone`) only when one couldn't be had, never while the host that owns the profile is still
 * leaving (`HostLeavingError`, a slow quit, an update or a restart) or doesn't answer, which the window's own stages
 * say as they go (`host-connection.ts`). Try now (`now`) runs the next try at once, or waits on the one under way. A
 * loss heard while the window didn't want its host (Mako closing) is kept, and `resume` tries again once it does.
 */
export class HostReconnect {
  readonly #deps: ReconnectDeps
  #cancel: (() => void) | undefined
  #attempt: Promise<void> | undefined
  #goneSaid = false
  #delay = FIRST_TRY_MS
  #readyAt: number | undefined
  #down = false

  constructor(deps: ReconnectDeps) {
    this.#deps = deps
  }

  /** The stream ended: try again after a moment. */
  lost(): void {
    this.#down = true
    if (this.#cancel || this.#attempt || !this.#deps.wanted()) return
    if (this.#readyAt !== undefined && Date.now() - this.#readyAt >= HOST_START_WINDOW_MS) this.#delay = FIRST_TRY_MS
    this.#readyAt = undefined
    this.#schedule()
  }

  /** The stream is back: a later loss may say `gone` again. */
  reconnected(): void {
    this.dispose()
    this.#readyAt ??= Date.now()
    this.#goneSaid = false
    this.#down = false
  }

  /** The window wants its host again (a close of Mako's that didn't finish): a link lost meanwhile tries again. */
  resume(): void {
    if (this.#down) this.lost()
  }

  /** Try now: the one under way, or a try at once; settles when that try does. */
  now(): Promise<void> {
    if (this.#attempt) return this.#attempt
    this.#cancel?.()
    this.#cancel = undefined
    return this.#try()
  }

  dispose(): void {
    this.#cancel?.()
    this.#cancel = undefined
    this.#attempt = undefined
  }

  #schedule(): void {
    this.#cancel = this.#deps.later(() => {
      this.#cancel = undefined
      void this.#try()
    }, this.#delay)
  }

  #try(): Promise<void> {
    if (!this.#deps.wanted()) return Promise.resolve()
    this.#delay = Math.min(HOST_START_WINDOW_MS, Math.max(NEXT_TRY_MS, this.#delay * 2))
    const attempt = this.#deps.attach().catch((error) => {
      if (this.#attempt !== attempt || !this.#deps.wanted()) return
      if (error instanceof HostLaunchFailedError && !this.#goneSaid) {
        this.#goneSaid = true
        this.#deps.gone()
      }
      this.#schedule()
    }).finally(() => {
      if (this.#attempt === attempt) this.#attempt = undefined
    })
    this.#attempt = attempt
    return attempt
  }
}
