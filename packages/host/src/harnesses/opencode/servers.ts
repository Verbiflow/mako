import type { OpenCode } from "@opencode/client"
import type { SessionModel } from "@mako/sessions/settings"

/** What the probe asks of a server's API: the sessions it has running. */
export interface OpenCodeServerApi {
  session: Pick<ReturnType<typeof OpenCode.make>["session"], "active">
}

/**
 * Starts of OpenCode against one database, held behind the first until it is ready. OpenCode migrates its database as
 * a server starts, without a lock: 8 servers started at once in a home whose database didn't exist yet lost 2 to 6 of
 * them in every one of 6 runs on 2.5.1 (2026-12-20), each exiting with code 1 during readiness on "SQLiteError: table
 * `account_state` already exists". Once one server had started there, 8 at once started every time. So only the first
 * start of a build against a database in this host's life goes alone; once one is ready, the rest start together.
 */
export class OpenCodeFirstStarts {
  private readonly ready = new Set<string>()
  private readonly first = new Map<string, Promise<unknown>>()

  /** Runs `start`, after any first start of the same key still running. */
  async run<T>(key: string | undefined, start: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!key) return start()
    for (let ahead = this.first.get(key); ahead && !this.ready.has(key); ahead = this.first.get(key)) {
      await ahead.catch(() => {})
      signal?.throwIfAborted()
    }
    if (this.ready.has(key)) return start()
    const running = start()
    this.first.set(key, running)
    try {
      const value = await running
      this.ready.add(key)
      return value
    } finally {
      if (this.first.get(key) === running) this.first.delete(key)
    }
  }
}

/** A server's place among this host's, from its spawn. */
export interface OpenCodeServer {
  /** Its API is up, so it can say what it runs. */
  answers(api: OpenCodeServerApi): void
  exited(): void
}

/**
 * The `opencode serve --stdio` processes this host runs: shared ones
 * (`OpenCodePool`), one per conversation that can't share, and one while it
 * reads the model catalog. They publish no
 * service registration, so the activity probe asks each what it is running
 * instead of counting it as an executor it can't see into, which would hold
 * every other OpenCode session from waking while any one is open.
 */
export class OpenCodeServers {
  /** Starts held behind the first against a database (`OpenCodeFirstStarts`). */
  readonly firstStarts = new OpenCodeFirstStarts()
  private readonly running = new Map<number, OpenCodeServerApi | undefined>()
  private readonly listeners = new Set<(cwd: string, models: readonly SessionModel[]) => void>()

  /** A conversation's server read its catalog in `cwd` again, as OpenCode said it changed. */
  listed(cwd: string, models: readonly SessionModel[]): void {
    for (const listener of this.listeners) listener(cwd, models)
  }

  /** Hears `listed`; the model discovery compares it with what it read (`ProviderProfileLoader.listed`). */
  onListed(listener: (cwd: string, models: readonly SessionModel[]) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** A server from its spawn until it exits; it answers for itself once its API is up. */
  add(pid: number): OpenCodeServer {
    this.running.set(pid, undefined)
    return {
      answers: (api) => { if (this.running.has(pid)) this.running.set(pid, api) },
      exited: () => { this.running.delete(pid) },
    }
  }

  /**
   * The sessions each server is running, by its process. One whose API isn't
   * up yet has opened none, since Mako opens a session only through it. One
   * that doesn't say is left out, so the probe counts it as unknown.
   */
  async activity(signal: AbortSignal): Promise<Array<{ pid: number; sessions: string[] }>> {
    const servers = await Promise.all([...this.running].map(async ([pid, api]) => {
      if (!api) return { pid, sessions: [] }
      try {
        return { pid, sessions: Object.keys(await api.session.active({ signal })) }
      } catch {
        return undefined
      }
    }))
    return servers.filter((server) => server !== undefined)
  }
}
