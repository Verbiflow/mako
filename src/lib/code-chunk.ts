import { useSyncExternalStore } from "react"
import { noteReadStarted, whenSlow } from "@/lib/code-patience"

/**
 * A chunk of the window's code it paints without (the web app's screens, the desk's palettes, panes and menus), read
 * once: its module as soon as it has arrived, and until then nothing.
 * Read without suspending, so a screen whose code is already here draws in the frame it's asked for: a Suspense
 * boundary holds a fallback it showed for 300 ms before revealing what replaced it, which `React.lazy` asks of every
 * first render, even of code already here.
 */
export function chunk<Module>(load: () => Promise<Module>) {
  let module: Module | undefined
  let reading: Promise<Module> | undefined
  /** Its last read failed (or is still pending with the browser offline): a screen waiting on it says so (`CodeUnavailable`). */
  let failed = false
  /** Its read is still under way past its patience (`CODE_PATIENCE_MS`): a screen waiting on it says "Still loading…". */
  let slow = false
  const listeners = new Set<() => void>()
  const told = () => {
    for (const listener of listeners) listener()
  }
  const read = (): Promise<Module> => {
    // `failed` stands until a read succeeds: a screen saying so keeps saying it while it tries again. A read still
    // under way past its patience is slow, not failed (offline, it is failed), and draws when it lands.
    if (reading) return reading
    noteReadStarted()
    const started = load().then((loaded) => {
      module = loaded
      failed = false
      slow = false
      told()
      return loaded
    })
    reading = started
    const stopWatching = whenSlow(started, (offline) => {
      // Only the read in hand speaks: one given up for a failure (below) says nothing more, though it still lands.
      if (module || reading !== started) return
      failed = offline
      slow = !offline
      // Offline, it's a failure and given up: the next read (Retry, or back online) starts a new load, not this one.
      if (offline) {
        reading = undefined
        stopWatching()
      }
      told()
    })
    // Not here (offline before the service worker kept it): asked again next time.
    started.catch(() => {
      if (module || reading !== started) return
      reading = undefined
      slow = false
      failed = true
      told()
    })
    return started
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  const getModule = () => module
  return {
    read,
    /** Its module has arrived: a screen that asks it now draws it in the same frame. */
    here: () => module !== undefined,
    // A static render (a check's) reads what's here as the window would: the same snapshot on the server.
    use: () => useSyncExternalStore(subscribe, getModule, getModule),
    useFailed: () => useSyncExternalStore(subscribe, () => failed),
    useSlow: () => useSyncExternalStore(subscribe, () => slow),
  }
}

export type CodeChunk<Module> = ReturnType<typeof chunk<Module>>

/**
 * Chunks declared beside what draws them rather than in `desk/pieces.ts` (code the web client shares), which the desk
 * still reads on idle once it has settled (`readDeskPieces`). `desk/pieces.ts` doesn't import them: a check bundled
 * without code splitting would take in everything they reach.
 */
const readLater = new Set<CodeChunk<unknown>>()

/** Reads these on the desk's idle with its own pieces; a window without a desk never reads them early. */
export function readOnIdle(...codes: CodeChunk<unknown>[]): void {
  for (const code of codes) readLater.add(code)
}

export function idleChunks(): readonly CodeChunk<unknown>[] {
  return [...readLater]
}
