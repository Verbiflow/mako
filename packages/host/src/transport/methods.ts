import { safeCorrelation } from "../contracts/correlation.js"
import { HostStopping } from "../base/host-stopping.js"
import { CLOUD_MACHINE_CALLS, GATEWAY_ALLOWED, MACHINE_REFUSED, gatewayAllows } from "../contracts/gateway-allowed.js"
import { GATEWAY_REFUSED } from "../contracts/host-operations.js"
import { GATEWAY_CLIENT, hostClient, hostCorrelation, hostSocketCall, withHostClient, hostHistoryPaging, type SocketCall } from "../base/host-client.js"
import { hostCallSchema, hostChannels, isHostChannel, type HostArguments, type HostCallInput, type HostChannel } from "../contracts/host-call-inputs.js"
import type { MethodTable } from "../base/methods.js"
import type { HostWork } from "../base/event-loop.js"
import type { InteractiveGate } from "../base/interactive-gate.js"
import { FixtureDeskRefusedError, fixtureDeskRefusal } from "../contracts/fixture-desk-policy.js"
import { CLIENT_CALL_ON_SOCKET, isClientCall } from "../contracts/client-calls.js"
import { EncodedAnswer, decodeRuntimeValue, encodeRuntimeValue, isVideoRead, type EncodedValue, type VideoRead } from "../contracts/runtime-value.js"
import { HostCallLifetime, stoppedCallError } from "./call-lifetime.js"
import { RepeatedCalls } from "./repeated-calls.js"
import { FailedCalls } from "./failed-calls.js"
import { RefusedAnswerSchema, callChanges, callerOf, callerRefusal, noteCall, type CallerProofs } from "./callers.js"
import { ControlPreviewSchema, type ControlPreview } from "@mako/control-runtime/preview-contracts"
import { z } from "zod"

/**
 * Whether another host answered a call, and its answer as that host encoded it. `elsewhere`: a call to be answered here
 * alone (`invokeHere`) is about a conversation another host owns now, and went nowhere.
 */
/** `args`: what the method here is called with instead, when the router read this host's own name for something of the call's. */
export type RoutedCall = { handled: false; elsewhere?: true; args?: unknown[] } | { handled: true; value: EncodedValue }

/** A call made to be answered here (`invokeHere`) whose conversation another host owns now. */
class CalledElsewhereError extends Error {}

/** Where each domain declares the methods it answers. */
export interface HostMethodsOptions {
  /**
   * A fixture desk refuses every call outside the fixture allowlist, from
   * every client, before its arguments are parsed.
   */
  stopping?: HostStopping
  fixtureDesk: boolean
  /** A call about a conversation another host owns is answered there; with `here`, it's said `elsewhere` instead. */
  route(channel: HostChannel, args: unknown[], here?: true): Promise<RoutedCall>
  /** A history-paging client gets each reply's history as pages. */
  presentHistory<Result>(value: Result): Result
  /** Notes each call by its channel alone, for the trail a crash report carries. */
  breadcrumb(note: string): void
  /** Loads the domain that declares a method no domain has declared yet. */
  declaring(channel: HostChannel): Promise<void>
  /**
   * Nothing here has shown anything yet: browser and computer use, which keeps this host's previews, hasn't loaded.
   * A preview asked for then is another host's conversation's, answered there, or there is none; asking doesn't load it.
   */
  nothingShownHere?(): boolean
  /**
   * A call of this computer's own windows whose answer is known without the domain that declares it, while that
   * domain hasn't loaded: answered so, and the domain stays unloaded. Undefined for every other call.
   */
  knownUnloaded?(channel: HostChannel, args: unknown[]): EncodedValue | undefined
  /** Each call is work by its channel while it runs, so a call that holds the event loop is named. */
  work: HostWork
  /** Each call, from when it begins until it's answered, holds the host's background work back between its slices. */
  interactive?: InteractiveGate
  /**
   * What a call of the gateway's waits for before it runs, if anything: on a machine whose agent is still placing what
   * its Thread borrows, a call that may start a turn (`MachineRuntime.held`).
   */
  held?(channel: HostChannel, args: unknown[]): Promise<void> | undefined
  /** This host is a cloud machine's: it answers a window's shells and pull requests through the gateway (`CLOUD_MACHINE_CALLS`). */
  cloudMachine?: boolean
  /** Checks the Session proofs socket calls carry (`callers.ts`); a table without it (a test's own) takes every claim. */
  proofs?: CallerProofs
}

/** The host's method table: each domain declares its methods here, and the socket calls them. */
export class HostMethods implements MethodTable {
  /** Each call's value, encoded once for whichever transport carries it. */
  private readonly calls = new Map<HostChannel, (args: unknown[], here?: boolean) => Promise<EncodedValue>>()
  private preview: ((args: unknown[]) => Promise<ControlPreview | null>) | undefined
  private readonly videos = new Map<VideoRead, (args: unknown[]) => Promise<Uint8Array>>()
  private readonly lifetime: HostCallLifetime
  private readonly repeated = new RepeatedCalls()
  /** Every failed call is said in the host's log (`FailedCalls`), whichever transport carried it. */
  private readonly failed = new FailedCalls()
  private readonly options: HostMethodsOptions

  constructor(options: HostMethodsOptions) {
    this.options = options
    this.lifetime = new HostCallLifetime(options.stopping)
  }

  handle<Channel extends HostChannel, Result>(channel: Channel, listener: (...args: HostArguments<Channel>) => Result): void {
    if (isClientCall(channel)) throw new Error(`${channel} is a client call; each client answers it itself`)
    if (this.calls.has(channel)) throw new Error(`${channel} is declared twice`)
    // Built at the call's first use rather than when the host starts.
    let schema: HostCallInput<Channel> | undefined
    // Each answer is delivered inside the call's work, so the event-loop monitor names a slow encode with its call.
    const call = <Answer>(args: unknown[], local: (value: Awaited<Result>) => Answer, encoded: (value: EncodedValue) => Answer, here = false) => this.answering(() => this.lifetime.run(() => this.options.work.run(channel, async () => {
      this.refuseOutsideFixture(channel)
      // SAFETY: the schema is selected by this exact Channel and parses every argument; TypeScript loses that key/output correlation when indexing the heterogeneous table.
      const parsed = (schema ??= hostCallSchema(channel)).parse(args) as HostArguments<Channel>
      // Who calls, from where the call came and what it carried; a claim to a Session without its proof does nothing
      // only a lead may do. Every call that changes something says who made it and how it went, never its values.
      const client = hostClient()
      const caller = callerOf(parsed, client, hostSocketCall(), this.options.proofs)
      const changes = callChanges(channel)
      const refusal = callerRefusal(channel, caller, client)
      if (refusal) {
        if (changes) noteCall(channel, caller, "refused", hostCorrelation())
        throw new Error(refusal)
      }
      // A refused call is returned to the renderer. Recording it as a crash
      // filled the local store with expected validation errors and hid the
      // failures that actually killed a process.
      this.options.breadcrumb(channel)
      // An answer already encoded, the owner's or another call's, had its history paged by whoever encoded it.
      let value: Awaited<Result>
      try {
        const owner = await this.options.route(channel, parsed, here || undefined)
        if (!owner.handled && owner.elsewhere) throw new CalledElsewhereError()
        if (owner.handled) {
          if (changes) noteCall(channel, caller, "done", hostCorrelation())
          return encoded(owner.value)
        }
        // SAFETY: as `parsed` above.
        value = await listener(...(owner.args ? schema.parse(owner.args) as HostArguments<Channel> : parsed))
      } catch (error) {
        if (error instanceof CalledElsewhereError) throw error
        this.failed.note(channel, { error })
        if (changes) noteCall(channel, caller, "failed", hostCorrelation())
        throw error
      }
      if (changes) noteCall(channel, caller, !(value instanceof EncodedAnswer) && RefusedAnswerSchema.safeParse(value).success ? "refused" : "done", hostCorrelation())
      if (value instanceof EncodedAnswer) return encoded(value.value)
      return local(hostHistoryPaging() ? this.options.presentHistory(value) : value)
    }))).catch((error: Error) => {
      throw stoppedCallError(error)
    })
    this.calls.set(channel, (args, here) => call(args, encodeRuntimeValue, (value) => value, here))
    if (channel === "mako:control-preview") {
      const preview = ControlPreviewSchema.nullable()
      this.preview = (args) => call(args, (value) => preview.parse(value), (value) => preview.parse(decodeRuntimeValue(value)))
    }
    if (isVideoRead(channel)) {
      const batch = z.instanceof(Uint8Array)
      this.videos.set(channel, (args) => call(args, (value) => batch.parse(value), () => {
        throw new Error("Live video is read from this host alone")
      }))
    }
  }

  /**
   * Every value is encoded here, once: the socket and the gateway carry the same text to the caller.
   * `socket`: the call came through the socket from a process on this computer (`SocketCall`); absent for the host's own code and the gateway.
   */
  invoke(channel: string, args: unknown[], client = "web", history = hostHistoryPaging(), correlationId?: string, socket?: SocketCall): Promise<EncodedValue> {
    return this.invokeOn(channel, args, client, history, correlationId, socket, false)
  }

  /**
   * A call this host answers itself or not at all, with every check `invoke` makes: one about a conversation another
   * host owns now is answered undefined, never sent on there. It's decided where every call is routed, so a
   * conversation that moved away meanwhile is never taken for this host's (`mako:live-resend`).
   */
  async invokeHere(channel: HostChannel, args: unknown[], client: string): Promise<EncodedValue | undefined> {
    try {
      return await this.invokeOn(channel, args, client, hostHistoryPaging(), undefined, undefined, true)
    } catch (error) {
      if (error instanceof CalledElsewhereError) return undefined
      throw error
    }
  }

  private async invokeOn(channel: string, args: unknown[], client: string, history: boolean, correlationId: string | undefined, socket: SocketCall | undefined, here: boolean): Promise<EncodedValue> {
    if (isClientCall(channel)) throw new Error(CLIENT_CALL_ON_SOCKET)
    this.refuseOutsideFixture(channel)
    if (channel === "mako:control-preview" || isVideoRead(channel) || channel === "mako:control-preview-frame") throw new Error("Preview delivery requires a matching binary-capable client. Update the Mako client and host.")
    if (!isHostChannel(channel)) throw new Error("Unknown Mako host method")
    // The gateway refuses these by name first (`fromHostOperation`); this is the table's own word, whatever the door.
    if (client.startsWith(GATEWAY_CLIENT) && !gatewayAllows(channel, client))
      throw new Error(GATEWAY_ALLOWED.has(channel) ? MACHINE_REFUSED : GATEWAY_REFUSED)
    if (client.startsWith(GATEWAY_CLIENT) && CLOUD_MACHINE_CALLS.has(channel) && !this.options.cloudMachine) throw new Error(GATEWAY_REFUSED)
    if (!this.calls.has(channel) && this.options.knownUnloaded && !client.startsWith(GATEWAY_CLIENT)) {
      const known = this.options.knownUnloaded(channel, hostCallSchema(channel).parse(args))
      if (known !== undefined) return known
    }
    const call = await this.declared(channel)
    if (client.startsWith(GATEWAY_CLIENT)) await this.options.held?.(channel, args)
    // Nested host calls keep a safe origin. Replace a legacy label before it reaches a log
    // or a forward, retaining the correlation that guards a read against returning in a loop.
    const origin = correlationId === undefined ? safeCorrelation(hostCorrelation()) : safeCorrelation(correlationId) ?? crypto.randomUUID()
    this.repeated.note(client, channel, args, origin)
    return withHostClient(client, () => call(args, here), history, origin, socket)
  }

  /** The same validated handler and client authority, without serializing pixels. */
  async invokePreview(args: unknown[], client = "web"): Promise<ControlPreview | null> {
    this.refuseOutsideFixture("mako:control-preview")
    if (!this.preview && this.options.nothingShownHere?.()) {
      const parsed = hostCallSchema("mako:control-preview").parse(args)
      const owner = await withHostClient(client, () => this.options.route("mako:control-preview", parsed), false)
      return owner.handled ? ControlPreviewSchema.nullable().parse(decodeRuntimeValue(owner.value)) : null
    }
    if (!this.preview) await this.options.declaring("mako:control-preview")
    const call = this.preview
    if (!call) throw new Error("Preview delivery is unavailable")
    return withHostClient(client, () => call(args), false)
  }

  /** Live video for one viewer (a preview's, another device's screen), as the bytes of a `ControlVideoBatch`. */
  async invokeVideo(channel: VideoRead, args: unknown[], client = "web"): Promise<Uint8Array> {
    this.refuseOutsideFixture(channel)
    if (!this.videos.has(channel)) await this.options.declaring(channel)
    const call = this.videos.get(channel)
    if (!call) throw new Error("Live video is unavailable")
    return withHostClient(client, () => call(args), false)
  }

  /** `answer` as a person's call: background work waits between its slices until it's answered (`InteractiveGate`). */
  private async answering<Answer>(answer: () => Promise<Answer>): Promise<Answer> {
    const leave = this.options.interactive?.enter()
    try {
      return await answer()
    } finally {
      leave?.()
    }
  }

  /** A method's handler, once the domain declaring it has loaded. */
  private async declared(channel: HostChannel): Promise<(args: unknown[], here?: boolean) => Promise<EncodedValue>> {
    const ready = this.calls.get(channel)
    if (ready) return ready
    await this.options.declaring(channel)
    const call = this.calls.get(channel)
    if (!call) throw new Error(`No domain declared ${channel} once it loaded`)
    return call
  }

  /** The contract's host methods no domain has declared; a composed host has none. */
  undeclared(): HostChannel[] {
    return hostChannels.filter((channel) => !isClientCall(channel) && !this.calls.has(channel))
  }

  /** Refuse new calls, then wait for those already running, while their stores are still open. */
  close(): Promise<void> {
    return this.lifetime.close()
  }

  private refuseOutsideFixture(channel: string): void {
    const refusal = this.options.fixtureDesk ? fixtureDeskRefusal(channel, "socket") : undefined
    if (refusal) throw new FixtureDeskRefusedError(refusal)
  }
}
