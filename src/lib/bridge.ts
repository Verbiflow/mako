import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { decodeRuntimeEvent, decodeRuntimeValue, type EncodedValue } from "@mako/host/contracts/runtime-value"

type EncodedRead = () => Promise<EncodedValue>

function decoded<T>(read: EncodedRead): () => Promise<T> {
  // SAFETY: the same named host call supplies the text the preload decodes for direct callers.
  return async () => decodeRuntimeValue(await read()) as T
}

type WindowBridge = MakoBridge & {
  localWindow?: true
  encodedReads?: Record<"boot" | "gitStatus" | "listFiles", EncodedRead>
  onEncodedEvent?(listener: (payload: string) => void): () => void
}

declare global {
  interface Window {
    mako?: WindowBridge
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
    // Decode in the page so context isolation only has to copy a string for a whole listing.
    const reads = bridge.encodedReads
    if (reads && target !== bridge) {
      target.boot = decoded(reads.boot)
      target.gitStatus = decoded(reads.gitStatus)
      target.listFiles = decoded(reads.listFiles)
    }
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
 * Decode the text here so Electron needn't copy every field of a large Git status across worlds.
 * A listener that subscribes while an event is handed out hears from the next one. One that leaves meanwhile
 * still hears this one, as with Electron's own listeners. One that throws no longer keeps the event from the rest.
 */
function sharedEvents(bridge: WindowBridge): MakoBridge["onEvent"] {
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
    release ??= bridge.onEncodedEvent
      ? bridge.onEncodedEvent((payload) => deliver(decodeRuntimeEvent<HostEvent>(payload)))
      : bridge.onEvent(deliver)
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
