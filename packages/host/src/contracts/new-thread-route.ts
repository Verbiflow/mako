import type { HarnessDescriptor } from "./providers-acp.js"

/**
 * How a new Thread starts on a harness. It always starts through the harness's live driver; Mako has no headless
 * start for one. A harness Mako runs its own copy of counts as live while that copy is still coming
 * (`LiveDrivers.startable`): its start gets the copy first. Only a harness that can't start here at all is
 * `unavailable`, which the person is told once with the action that fixes it.
 */
export type NewThreadRoute = { kind: "live" } | { kind: "unavailable"; harness: string }

/** The route a new Thread on `harness` takes, by what the host says the harness can do (`HarnessDescriptor.live`). */
export function newThreadRoute(descriptor: Pick<HarnessDescriptor, "provider" | "live"> | undefined, harness: string): NewThreadRoute {
  return descriptor?.provider === harness && descriptor.live ? { kind: "live" } : { kind: "unavailable", harness }
}
