import { z } from "zod"
import type { Actor, ClientSession, DiscoveryTiming, LiveForm } from "@mako/protocol"
import { DirectRoutesSchema, type RouteDiscovery } from "@mako/protocol/direct-routes"
import { gatewayHostCalls } from "./gateway-host-calls.js"
import { AdmissionRefusedError } from "./host-connection.js"
import { decodeRuntimeValue } from "./runtime-value.js"

/** The host call another device answers with how else it's reached (`@mako/protocol/direct-routes`). */
const DIRECT_ROUTES_CALL = "mako:direct-routes"

/**
 * Asks a device, through the gateway, how else it's reached: a passive look, which wakes nothing and counts as no one.
 * Undefined from a device that says nothing of it: a build from before direct routes refuses the call outright. A throw
 * for anything else (the gateway or the device didn't answer, the device's runtime is off or its link stalled), which
 * says nothing of its routes.
 */
export async function askDirectRoutes(gateway: ClientSession, runtimeId: string, actor: Actor): Promise<RouteDiscovery | undefined> {
  const timing: DiscoveryTiming = {}
  const value = await gatewayHostCalls(gateway, { runtimeId, actor, passive: true, timing }).call(DIRECT_ROUTES_CALL, [])(1).catch((error: Error) => {
    // A host refuses a method it doesn't have with a plain error, unapplied (`AdmissionRefusedError` on this side).
    if (error instanceof AdmissionRefusedError || error.constructor === Error) return undefined
    throw error
  })
  const routes = value === undefined ? undefined : DirectRoutesSchema.safeParse(decodeRuntimeValue(value)).data
  return routes && { ...routes, gatewayMs: timing.gatewayMs }
}

/** The host call a device answers with what a conversation's direct watchers were sent after a number (`DirectWatchers.tail`). */
export const DIRECT_TAIL_CALL = "mako:direct-tail"

/**
 * How long a follower waits for a device's direct tail before it reads the conversation again: its stream's updates
 * wait meanwhile, so a link that stalled on the way to the device holds it no longer than a reread would take.
 */
export const DIRECT_TAIL_MS = 5_000

/** Lines of a conversation's direct stream after a number, and the number of the last (that number when there are none). */
export const DirectTailSchema = z.lazy(() => z.object({ head: z.number().int().nonnegative(), lines: z.array(z.string()) }))
export type DirectTail = z.infer<typeof DirectTailSchema>

/**
 * A follower that left a device's direct route for the gateway, which numbers the stream its own way, asks the device
 * through the gateway for what its direct watchers were sent after the last it heard there, rather than read the
 * conversation again whole: a passive look, which wakes nothing. Undefined when the device has no tail that reaches
 * back so far; a throw where it's a build from before this call, which refuses it, or doesn't answer within
 * `DIRECT_TAIL_MS`. Either way the follower reads it again. One numbering across routes would make this call needless.
 */
export async function askDirectTail(gateway: ClientSession, runtimeId: string, actor: Actor, conversation: string, after: number, reads: LiveForm): Promise<DirectTail | undefined> {
  const value = await gatewayHostCalls(gateway, { runtimeId, actor, passive: true }).call(DIRECT_TAIL_CALL, [conversation, after, reads])(1, AbortSignal.timeout(DIRECT_TAIL_MS))
  return DirectTailSchema.nullable().safeParse(decodeRuntimeValue(value)).data ?? undefined
}

/** What this device's direct routes listen on and carried (`mako:direct-routes-reading`), read by `scripts/bench-sync-latency.ts`. */
export type DirectRoutesReading = {
  on: boolean
  /** The local-network addresses it listens on. */
  lan: string[]
  /** Its tailnet name, where it reached itself through Tailscale Serve. */
  tailnet: string | undefined
  /** Why the tailnet route isn't on, in a few words. */
  why?: string
  server?: {
    connections: number
    accepted: number
    refused: number
    calls: number
    /** The conversations it serves, each kept for a while after its last watcher left. */
    watched: number
    /** Those a watcher has now. */
    watching: number
    updates: number
    /** What its port tunnels carried: streams open now, opened and refused, and bytes each way (`up` from the app). */
    tunnels: { streams: number; opened: number; refused: number; up: number; down: number }
  }
}
