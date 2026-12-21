import type { LiveUpdate } from "@mako/sessions/live-content"
import { mcpFailure } from "@mako/sessions/events"
import { noteLineMark } from "../base/control-launch.js"
import type { LayerCapabilities } from "../contracts/mako-layer.js"
import { carriedBlocks } from "../contracts/primer.js"
import { launchBlocks, type ProviderStartOptions } from "./live-driver.js"
import { MAKO_COMPUTER_SERVER, MAKO_THREAD_SERVER } from "../contracts/mcp-reach.js"
import type { CallRoute, CallThread } from "../contracts/native-calls.js"

/** A grant authorizes calls. Handing it to the harness doesn't prove its model saw the tools. */
type Registration = "offered" | "unconfirmed" | "unavailable"

/** One launch, even when a resume reuses the binding. Keep no credentials or provider error text here. */
export class ToolDelivery {
  thread: Registration
  computer: Registration
  private opening?: ReadonlyMap<string, string>
  /** The blocks this launch put in a slot that a compacted session holds, by fingerprint (`LayerCapabilities.instructionsStay`). */
  slot?: ReadonlyMap<string, string>
  /** ACP can learn at launch that a declared callback isn't available. */
  reach?: LayerCapabilities
  private readonly threadGranted: boolean
  private readonly computerGranted: boolean

  constructor(tools: { makoUrl?: string; computerUrl: string } | undefined) {
    this.threadGranted = Boolean(tools?.makoUrl)
    this.computerGranted = Boolean(tools?.computerUrl)
    this.thread = this.threadGranted ? "offered" : "unavailable"
    this.computer = this.computerGranted ? "offered" : "unavailable"
  }

  owns(name: string): boolean {
    return (name === MAKO_THREAD_SERVER && this.threadGranted) || (name === MAKO_COMPUTER_SERVER && this.computerGranted)
  }

  /** The layer can also carry other servers, which have no bearing on Mako's routes. */
  offered(name: string): boolean {
    if (name === MAKO_THREAD_SERVER) return this.thread === "offered"
    if (name === MAKO_COMPUTER_SERVER) return this.computer === "offered"
    return true
  }

  record(name: string, state: Registration): void {
    if (!this.owns(name)) return
    if (name === MAKO_THREAD_SERVER) this.thread = state
    else this.computer = state
  }

  private observe(update: LiveUpdate): void {
    if (update.kind !== "event") return
    const failure = mcpFailure(update)
    if (failure) this.record(failure.server, "unavailable")
  }

  /** Read only live failure markers from this launch. A late event on an old launch changes only its own state. */
  follow(options: ProviderStartOptions, layer?: LayerCapabilities): ProviderStartOptions {
    this.reach = layer
    if (layer?.instructions.kind === "native" && layer.instructions.via !== "developer-context" && (layer.instructionsStay || (!options.resume && !options.fork))) {
      const fresh = !options.resume && !options.fork
      const blocks = launchBlocks(options, this)
      if (blocks.some(block => block.id === "routes")) blocks.push(...carriedBlocks(layer, this.computer === "offered"))
      if (options.projectInstructions?.block) blocks.push(options.projectInstructions.block)
      const marks = new Map(blocks.map(block => [block.id, noteLineMark(block.text)]))
      if (layer.instructionsStay) this.slot = marks
      if (fresh) this.opening = marks
    }
    const { emit, nativeCalls, finStop } = options
    return {
      ...options,
      emit: (event) => {
        if (event.type === "live-update") this.observe(event.update)
        if (event.type === "live-updates") for (const update of event.updates) this.observe(update)
        emit(event)
      },
      nativeCalls: nativeCalls && (() => this.calls(nativeCalls())),
      finStop: finStop && (() => {
        const reason = finStop()
        return reason && this.thread !== "offered" ? threadLimit(this.thread) : reason
      }),
    }
  }

  /** Only a fresh session can rely on its opening slot once. A load or a fork may retain older text. */
  takeOpening(): ReadonlyMap<string, string> | undefined {
    const opening = this.opening
    this.opening = undefined
    return opening
  }

  /** The standing note also corrects instructions in a resumed transcript or a file written before registration. */
  note(): string | undefined {
    const lines: string[] = []
    if (this.thread !== "offered") lines.push(threadLimit(this.thread))
    if (this.computer !== "offered") lines.push(this.computer === "unavailable"
      ? "The mako-computer server is unavailable on this launch. Skip its browser and device instructions."
      : "Registration of mako-computer is unconfirmed. Verify this Thread's connection before relying on its tools.")
    return lines.length ? lines.join("\n") : undefined
  }

  calls(thread: CallThread): LaunchCalls {
    if (this.thread === "offered" && this.computer === "offered") return thread
    return {
      ...thread,
      computer: this.computer === "offered" && thread.computer,
      ...this.thread !== "offered" && { limit: threadLimit(this.thread) },
    }
  }
}

function threadLimit(state: Exclude<Registration, "offered">): string {
  const reason = state === "unavailable"
    ? "The mako server is unavailable on this launch. Its tools cannot be called."
    : "Registration of the mako server is unconfirmed. Verify this Thread's connection before relying on its tools."
  return reason + " Keep the same approvals and restrictions. Never substitute native agents or commands for Mako-only actions. Report any blocked work."
}

export interface LaunchCalls extends CallThread {
  limit?: string
}

/** A missing tool changes the guidance, never a refusal into permission. */
export function deliveredRoute(thread: LaunchCalls, route: CallRoute): CallRoute {
  if (!thread.limit || route.kind === "allow" || route.family === "build") return route
  if (route.kind === "deny") return { ...route, message: thread.limit }
  if (route.family === "browser" && thread.computer) return { ...route, message: "The js tool on mako-computer handles browser and device work." }
  return { kind: "allow" }
}
