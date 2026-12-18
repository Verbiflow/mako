import { ControlFault } from "@mako/control/control/fault"
import type { ControlAgentOperation } from "@mako/control-runtime/mcp"
import type { ToolSteps } from "../contracts/tool-steps.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import { untilStopped } from "../base/host-stopping.js"
import { hostWarn } from "../base/host-log.js"
import {
  ControlWorkers,
  startDesktopControlSession,
  type ControlLaunch,
  type NativeAnswer,
} from "@mako/control-runtime/session-launch"
import { trackProviderChild } from "../base/provider-children.js"
import type { RemoteSessions } from "./remote-control.js"
import type { ControlCredentials, startControlService } from "./service.js"

type Session = Awaited<ReturnType<typeof startDesktopControlSession>>
/** A binding's grant on the host's driver broker (`DriverBroker.grant`). */
type NativeDriver = { broker: string; token: string; proof?: string }
type Binding = {
  pending: Promise<Session>
  session?: Session
  access: AbortController
  onEnded?: (reason: "stopped" | "failed") => void | Promise<void>
}
const STALE = "Local Control is off for new agent sessions: this Mako host is older than the Local Control code on disk. Restart Mako to load it."

/**
 * The live conversation owner starts and revokes each exact binding. A
 * binding's session listens from its launch; its worker starts at the first
 * computer or browser call, from one shared pool.
 */
export class ControlSessions {
  private readonly sessions = new Map<string, Binding>()
  private readonly finishing = new Map<string, Promise<void>>()
  private closing: Promise<void> | undefined
  private readonly retiring = new Set<Promise<void>>()
  private readonly native: (bindingId: string, signal: AbortSignal) => Promise<NativeDriver | undefined>
  private readonly release: (bindingId: string) => void
  private readonly wantNative: ((bindingId: string, signal: AbortSignal) => Promise<NativeAnswer>) | undefined
  private readonly launchSession: typeof startDesktopControlSession
  private readonly workers: ControlWorkers
  constructor(
    /** The binding's grant on the driver broker, asked for when its worker starts; undefined without a driver. */
    native: (bindingId: string, signal: AbortSignal) => Promise<NativeDriver | undefined>,
    launchSession = startDesktopControlSession,
    workers = new ControlWorkers({
      onSpawn: (child) => trackProviderChild(child, { kind: "local-control", owner: "worker" }),
    }),
    /** The binding ended: its grant is withdrawn. */
    release: (bindingId: string) => void = () => {},
    /**
     * On a cloud machine: a binding with no grant as its worker started asks at its first computer use, and the host
     * starts the machine's desktop for it (`Control.wantNative`). Elsewhere a binding without a driver has none.
     */
    wantNative?: (bindingId: string, signal: AbortSignal) => Promise<NativeAnswer>
  ) {
    this.native = native
    this.wantNative = wantNative
    this.release = release
    this.launchSession = launchSession
    this.workers = workers
  }

  /** The account authorized a call on this device. Its worker has no local conversation or onward device access. */
  remote(service: () => Awaited<ReturnType<typeof startControlService>> | undefined, enabled: () => boolean): RemoteSessions {
    const start = (binding: string) => {
      const control = service()
      return this.start(binding, async signal => control?.remoteBrowser(binding, () => {
        signal.throwIfAborted()
        if (!enabled()) throw new Error("This device stopped taking calls from elsewhere.")
      }), () => control?.revoke(binding, binding))
    }
    return {
      start: async binding => { await start(binding) },
      running: binding => this.running(binding),
      observe: async (binding, command, signal, check, uncertain) => {
        // start reserves a fresh binding synchronously and refuses overlap. No other call
        // can borrow this launch, even if a later observer reuses the same name.
        const launch = await start(binding)
        const session = this.sessions.get(binding)?.session
        if (!session || session.launch !== launch) throw new Error("The observer ended during startup.")
        const current = () => this.get(binding) === launch
        let submitted = false
        try {
          await check()
          if (!current()) throw new Error("The observer ended before the read.")
          submitted = true
          const value = await session.request({ method: "call", command }, signal)
          // Let this worker end its own transport. Never send a stop to a
          // binding by name, or start another worker to clean up a lost call.
          if (!current()) throw new Error("The observer ended during the read.")
          await session.request({ method: "stop" }, signal)
          if (await untilStopped(session.exited, signal) !== "stopped") throw new Error("The observer did not confirm shutdown.")
          return value
        } catch (error) {
          if (current()) {
            if (!submitted || (error instanceof ControlFault && error.outcome === "not-dispatched")) await this.stop(binding)
            else uncertain(current)
          }
          throw error
        }
      },
      call: (binding, command, signal) => this.call(binding, command, signal),
      stop: binding => this.stop(binding),
    }
  }

  async start(
    bindingId: string,
    /** The binding's browser access, or what mints it when the session first starts: a launch that never uses the browser mints none. */
    browser?: ControlCredentials | ((signal: AbortSignal) => Promise<ControlCredentials | undefined>),
    onEnded?: Binding["onEnded"],
    /** The JSONL file that gets a line for each of the session's requests. */
    journal?: string
  ): Promise<ControlLaunch> {
    if (this.closing) throw new Error("Local Control supervisor is closing")
    if (this.workers.stale) throw new ControlFault("incompatible-session", STALE, "not-dispatched")
    if (this.sessions.has(bindingId))
      throw new Error("Local Control binding is already running")
    const want = this.wantNative
    const access = new AbortController()
    const launch = (): Promise<Session> => this.launchSession(
      { taskId: bindingId, ...(!(browser instanceof Function) && { browser }), journal },
      {
        workers: this.workers,
        native: () => this.native(bindingId, access.signal),
        ...(browser instanceof Function && { browser: () => browser(access.signal) }),
        // A kept worker can ask again on wake. Each request holds the signal of its own wake.
        ...(want && { wantNative: () => want(bindingId, binding.access.signal) }),
      }
    )
    // A wake can arrive as the expired session releases its browser leases. Reserve the
    // binding now so a stop can cancel this wake before it creates a new listener.
    const previous = this.finishing.get(bindingId)
    const pending = previous ? previous.then(() => {
      access.signal.throwIfAborted()
      return launch()
    }) : launch()
    const binding: Binding = { pending, access, onEnded }
    this.sessions.set(bindingId, binding)
    try {
      const session = await pending
      if (this.sessions.get(bindingId) !== binding)
        throw new Error("Local Control binding ended during startup")
      binding.session = session
      void session.exited.then((reason) => this.end(bindingId, binding, reason))
      return session.launch
    } catch (error) {
      await this.end(bindingId, binding, "stopped")
      throw error
    }
  }

  /** Only this launch can retire its grants. A later launch can have the same binding id. */
  private end(id: string, binding: Binding, reason: "stopped" | "failed"): Promise<void> | undefined {
    if (this.sessions.get(id) !== binding) return
    this.sessions.delete(id)
    binding.access.abort()
    this.release(id)
    const failed = () => hostWarn("local-control", "Worker cleanup failed", { bindingId: id })
    try {
      const cleanup = binding.onEnded?.(reason)
      const previous = this.finishing.get(id)
      if (!cleanup) return previous
      const finishing = Promise.all([previous, cleanup.catch(failed)]).then(() => {
        if (this.finishing.get(id) === finishing) this.finishing.delete(id)
      })
      this.finishing.set(id, finishing)
      return finishing
    } catch {
      failed()
    }
  }

  /** Keep an active worker's state, but let no new access finish while its provider sleeps. */
  suspend(id: string): boolean {
    const binding = this.sessions.get(id)
    if (!binding?.session?.pid) return false
    binding.access.abort()
    return true
  }

  resume(id: string): void {
    const binding = this.sessions.get(id)
    if (binding?.access.signal.aborted) binding.access = new AbortController()
  }

  /**
   * Local Control is a capability of a conversation, not a condition for it:
   * when the session cannot start, the provider starts without it and the
   * reason is returned for the user.
   */
  async startOptional(
    ...args: Parameters<ControlSessions["start"]>
  ): Promise<{ launch: ControlLaunch } | { unavailable: string }> {
    try {
      return { launch: await this.start(...args) }
    } catch (error) {
      const stale = error instanceof ControlFault && error.code === "incompatible-session"
      hostWarn("local-control", "Session did not start; the conversation continues without it", {
        bindingId: args[0], reason: stale ? "host-older-than-disk" : error instanceof Error ? error.message : String(error),
      })
      return {
        unavailable: stale
          ? STALE
          : "Local Control could not start, so this agent session continues without computer and browser control.",
      }
    }
  }
  get(bindingId: string): ControlLaunch | undefined {
    return this.sessions.get(bindingId)?.session?.launch
  }
  /** Each binding's worker, once its first call started one, and the spare. */
  async processes(): Promise<{ bindings: Record<string, number | undefined>; spare: number | undefined }> {
    const bindings: Record<string, number | undefined> = {}
    for (const [id, binding] of this.sessions) bindings[id] = binding.session?.pid
    return { bindings, spare: this.workers.sparePid }
  }
  /** `steps` hears a js call's steps as they change. */
  async request(bindingId: string, operation: ControlAgentOperation, signal: AbortSignal, steps?: (steps: ToolSteps) => void) {
    const binding = this.sessions.get(bindingId)
    const access = binding?.access
    const session = await binding?.pending
    if (!session || access?.signal.aborted || this.sessions.get(bindingId) !== binding)
      throw new ControlFault("session-closed", "This task’s Local Control session is no longer active.", "not-dispatched")
    return session.request(operation, signal, steps)
  }
  /** Whether `bindingId` has a session starting or running. */
  running(bindingId: string): boolean {
    return this.sessions.has(bindingId)
  }
  /** One control call in `bindingId`'s session, as a program's call would make it: another device's, forwarded. */
  async call(bindingId: string, command: JsonObject, signal: AbortSignal): Promise<JsonValue> {
    const binding = this.sessions.get(bindingId)
    const access = binding?.access
    const session = await binding?.pending
    if (!session || access?.signal.aborted || this.sessions.get(bindingId) !== binding)
      throw new ControlFault("session-closed", "This device's control session for that Thread is no longer active.", "not-dispatched")
    return session.request({ method: "call", command }, signal)
  }
  async stop(bindingId: string): Promise<void> {
    const binding = this.sessions.get(bindingId)
    if (!binding) return this.finishing.get(bindingId)
    const cleanup = this.end(bindingId, binding, "stopped")
    const stopped = binding.session?.close() ?? binding.pending.then((session) => session.close(), () => {})
    this.retiring.add(stopped)
    try {
      await Promise.all([cleanup, stopped])
    } finally {
      this.retiring.delete(stopped)
    }
  }
  close(): Promise<void> {
    return (this.closing ??= (async () => {
      const pending = [...this.retiring, ...this.finishing.values(), ...[...this.sessions.keys()].map((id) => this.stop(id))]
      const results = await Promise.allSettled(pending)
      await this.workers.close()
      const failure = results.find((result) => result.status === "rejected")
      if (failure) throw failure.reason
    })())
  }
}
