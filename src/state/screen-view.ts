import { decodeControlVideoBatch, type ControlVideoBatch } from "@mako/control-runtime/preview-contracts"
import type { ScreenInputEvent, ScreenViewSource } from "@mako/host/contracts/screen-view"
import { getMako } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * Another of the person's devices' screen, shown in this window (`docs/screen-view.md`): which one is open, and its
 * video and input. The host holds one watch per screen for all of this Mac's windows; each window reads it as a viewer.
 */
export interface OpenScreenView {
  device: string
  name: string
  source: ScreenViewSource
}

interface ScreenViewState {
  open: OpenScreenView | null
}

export const screenViewStore = createStore<ScreenViewState>({ open: null })
export const useScreenView = createHook(screenViewStore)

export function openScreenView(device: string, name: string, source: ScreenViewSource = { kind: "display" }): void {
  screenViewStore.set({ open: { device, name, source } })
  // The view takes the keyboard: Settings, where it's opened from, would hold the focus behind it.
  window.dispatchEvent(new CustomEvent("mako:close-settings"))
}

export function closeScreenView(): void {
  screenViewStore.set({ open: null })
}

/**
 * The key a view's reads and input go under (`screenViewOpen`), asked for once per open view: asking is the call that
 * says who calls, so the calls many times a second don't. A host that forgot it (restarted) is asked again.
 */
const keys = new WeakMap<OpenScreenView, Promise<string>>()

async function keyed<T>(view: OpenScreenView, call: (key: string) => Promise<T>): Promise<T> {
  let key = keys.get(view)
  if (!key) {
    key = getMako().screenViewOpen(view.device, view.source)
    keys.set(view, key)
  }
  try {
    return await call(await key)
  } catch (error) {
    if (keys.get(view) === key) keys.delete(view)
    throw error
  }
}

const RETRY_MS = 250
const RETRY_MAX_MS = 5_000

export interface ScreenVideoWatch {
  /** Starts again from a fresh picture, as a new viewer: after a decoder failed. */
  restart(): void
  stop(): void
}

/**
 * Reads a device's screen for one canvas until stopped. A read that fails tries again, backing off to five seconds,
 * and says why (`failed`) until one succeeds, so a device that refuses (not paired) or can't be reached shows that.
 */
export function watchDeviceScreen(
  view: OpenScreenView,
  options: { box(): { width: number; height: number } | undefined; packet(bytes: Uint8Array): void | Promise<void>; reset(): void; failed(reason: string | null): void }
): ScreenVideoWatch {
  let closed = false
  let viewer = crypto.randomUUID()
  let wake: (() => void) | undefined
  const nudge = () => { wake?.(); wake = undefined }
  const leave = (left: string) => void getMako().screenViewLeave(view.device, view.source, left).catch(() => undefined)
  void (async () => {
    let failures = 0
    while (!closed) {
      const requested = viewer
      let batch: ControlVideoBatch
      try {
        batch = decodeControlVideoBatch(await keyed(view, (key) => getMako().screenViewRead(view.device, view.source, key, requested, options.box())))
        if (failures) options.failed(null)
        failures = 0
      } catch (error) {
        if (closed) return
        options.failed(error instanceof Error ? error.message : String(error))
        const wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** failures++)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, wait)
          wake = () => { clearTimeout(timer); resolve() }
        })
        continue
      }
      if (closed || requested !== viewer) continue
      if (batch.reset) options.reset()
      for (const packet of batch.packets) {
        if (closed || requested !== viewer) break
        try {
          const ready = options.packet(packet)
          if (ready) await ready
        } catch {
          if (!closed && requested === viewer) restart()
          break
        }
      }
    }
  })()
  function restart() {
    leave(viewer)
    viewer = crypto.randomUUID()
    options.reset()
    nudge()
  }
  return {
    restart,
    stop() {
      closed = true
      nudge()
      leave(viewer)
    },
  }
}

/** Moves within one frame fold into the last: the device needs where the pointer is, not every place it passed. */
function folded(events: ScreenInputEvent[]): ScreenInputEvent[] {
  const out: ScreenInputEvent[] = []
  for (const event of events) {
    const last = out.at(-1)
    if (event.t === "move" && last?.t === "move") out[out.length - 1] = event
    else if (event.t === "nudge" && last?.t === "nudge") out[out.length - 1] = { t: "nudge", dx: clampDelta(last.dx + event.dx), dy: clampDelta(last.dy + event.dy) }
    else if (event.t === "wheel" && last?.t === "wheel") out[out.length - 1] = { t: "wheel", dx: clampDelta(last.dx + event.dx), dy: clampDelta(last.dy + event.dy) }
    else out.push(event)
  }
  return out
}

function clampDelta(value: number): number {
  return Math.max(-32768, Math.min(32767, Math.round(value)))
}

const BATCH = 256

export interface ScreenInputSender {
  send(event: ScreenInputEvent): void
  close(): void
}

/**
 * A canvas's input for the screen it shows, sent once a frame and in order: one call at a time, so a key never passes
 * the move before it. What can't be sent is dropped and said once (`failed`), never sent twice.
 */
export function screenInputSender(view: OpenScreenView, failed: (reason: string | null) => void): ScreenInputSender {
  let pending: ScreenInputEvent[] = []
  let frame: number | undefined
  let sending = false
  let closed = false
  const flush = () => {
    frame = undefined
    if (sending || !pending.length) return
    const all = folded(pending)
    const events = all.slice(0, BATCH)
    pending = all.slice(BATCH)
    sending = true
    void keyed(view, (key) => getMako().screenViewInput(view.device, view.source, key, events)).then(() => failed(null), (error: Error) => failed(error.message)).finally(() => {
      sending = false
      // Closed, what's left (the keys and buttons let go) still goes, at once.
      if (!pending.length) return
      if (closed) flush()
      else schedule()
    })
  }
  const schedule = () => { frame ??= requestAnimationFrame(flush) }
  return {
    send(event) {
      if (closed) return
      pending.push(event)
      schedule()
    },
    close() {
      closed = true
      if (frame !== undefined) cancelAnimationFrame(frame)
      flush()
    },
  }
}
