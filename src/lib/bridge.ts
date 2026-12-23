import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"

declare global {
  interface Window {
    mako?: MakoBridge
  }

  interface WindowEventMap {
    "mako:draft-commit": CustomEvent
  }
}

export function hasBridge(): boolean {
  return Boolean(globalThis.window?.mako)
}

/** Each bridge the window has had, with its events shared by every listener in the page. */
const shared = new WeakMap<MakoBridge, MakoBridge>()

export function getMako(): MakoBridge {
  const bridge = globalThis.window?.mako
  if (!bridge) {
    throw new Error(
      "The desktop bridge is unavailable. Launch with `npm run desktop`."
    )
  }
  let wrapped = shared.get(bridge)
  if (!wrapped) {
    const onEvent = sharedEvents(bridge)
    // Everything else reads and writes the bridge itself, as a check that swaps one of its calls or spreads it into a
    // new one expects. The preload's is frozen, and a proxy can't answer for a frozen property: it reads a copy, which
    // nothing could change anyway.
    const target = Object.isFrozen(bridge) ? { ...bridge } : bridge
    wrapped = new Proxy(target, {
      // SAFETY: this is what reading the name off the bridge does without the proxy; a name it lacks reads undefined.
      get: (held, key) => (key === "onEvent" ? onEvent : held[key as keyof MakoBridge]),
    })
    shared.set(bridge, wrapped)
  }
  return wrapped
}

/**
 * One subscription to the bridge's events for the whole page, handed to each listener in the order they subscribed.
 *
 * The preload decodes an event for each of its listeners and copies it across the context bridge for each: with the
 * desk's eleven listeners, a status push of 13,000 changed files took 118 ms to reach the last of them, and 13 ms with
 * one. A listener that subscribes while an event is handed out hears from the next one; one that leaves meanwhile
 * still hears this one, as with Electron's own listeners. One that throws no longer keeps the event from the rest.
 */
function sharedEvents(bridge: MakoBridge): MakoBridge["onEvent"] {
  let listeners: ReadonlyArray<(event: HostEvent) => void> = []
  let release: (() => void) | undefined
  const deliver = (event: HostEvent) => {
    for (const listener of listeners) {
      try { listener(event) }
      // Thrown again on its own, as an uncaught one is reported, without keeping the event from the rest.
      catch (error) { queueMicrotask(() => { throw error }) }
    }
  }
  return (listener) => {
    // Its own entry, so the same function subscribed twice hears twice and leaves once per disposer, as before.
    const entry = (event: HostEvent) => listener(event)
    listeners = [...listeners, entry]
    release ??= bridge.onEvent(deliver)
    let subscribed = true
    return () => {
      if (!subscribed) return
      subscribed = false
      listeners = listeners.filter((each) => each !== entry)
      if (listeners.length > 0) return
      release?.()
      release = undefined
    }
  }
}
