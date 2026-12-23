import type { Actor, ClientSession } from "@mako/protocol"
import { DirectRoutesSchema, type DirectRoutes } from "@mako/protocol/direct-routes"
import { gatewayHostCalls } from "./gateway-host-calls.js"
import { decodeRuntimeValue } from "./runtime-value.js"

/** The host call another device answers with how else it's reached (`@mako/protocol/direct-routes`). */
const DIRECT_ROUTES_CALL = "mako:direct-routes"

/**
 * Asks a device, through the gateway, how else it's reached: a passive look, which wakes nothing and counts as no one.
 * Undefined from a device that says nothing of it (a build from before direct routes refuses the call).
 */
export async function askDirectRoutes(gateway: ClientSession, runtimeId: string, actor: Actor): Promise<DirectRoutes | undefined> {
  const value = await gatewayHostCalls(gateway, { runtimeId, actor, passive: true }).call(DIRECT_ROUTES_CALL, [])(1)
  return DirectRoutesSchema.safeParse(decodeRuntimeValue(value)).data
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
    watched: number
    updates: number
    /** What its port tunnels carried: streams open now, opened and refused, and bytes each way (`up` from the app). */
    tunnels: { streams: number; opened: number; refused: number; up: number; down: number }
  }
}
