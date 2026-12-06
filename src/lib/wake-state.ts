import { useEffect, useMemo, useSyncExternalStore } from "react"

/*
 * Wake's state as every surface reads it (`useWake`), light enough for the composer's first paint: what a device's
 * Wake is comes from the client's Wake (`@/lib/wake-device`), loaded on its own and set here as it starts
 * (`provideWakeReader`). Until then, and in a client that has none, every device's Wake is `none`.
 */

/**
 * A device's Wake as every surface shows it:
 * - `none`: nothing to show beyond the quiet line's own fix (it's there, or it never said how it's woken);
 * - `ready`: Wake, sent through `by`;
 * - `waking`: sent, waiting for it to answer;
 * - `failed`: it didn't answer: why, and the one fix, done on it next time it's awake; Wake again;
 * - `unable`: nothing here can wake it now, and what would let it (`words`), for the devices list.
 */
export type WakeState =
  | { kind: "none" }
  | { kind: "ready"; name: string; by: string; wake(): void }
  | { kind: "waking"; name: string; by: string }
  | { kind: "failed"; name: string; why: string; fix: string; wake(): void }
  | { kind: "unable"; name: string; words: string }

/** Which device a surface shows: by its ID, or by its name where it knows only that (a copy's notice); `quiet` where it has the account's word that it's quiet. */
export type WakeTarget = { id?: string | undefined; name: string; quiet?: boolean }

/** How the client's Wake answers a surface: a key for a device's state, the state a key stands for, and its changes. */
export interface WakeReader {
  key(device: WakeTarget | undefined): string
  stateOf(key: string): WakeState
  need?(): void
  subscribe(listener: () => void): () => void
}

let reader: WakeReader | undefined
let unfollow: (() => void) | undefined
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

/** Sets (or clears) the client's Wake: every surface reads its devices' state from it from now. */
export function provideWakeReader(next: WakeReader | undefined): void {
  unfollow?.()
  reader = next
  unfollow = next?.subscribe(tell)
  tell()
}

function listen(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The Wake of one device a surface shows. */
export function useWake(device: WakeTarget | undefined): WakeState {
  const shown = device !== undefined
  useEffect(() => {
    if (shown) reader?.need?.()
  }, [shown])
  const key = useSyncExternalStore(listen, () => reader?.key(device) ?? "none", () => "none")
  return useMemo(() => (key === "none" || !reader ? { kind: "none" } : reader.stateOf(key)), [key])
}

/** "Waking Studio…", as every surface says a wake under way. */
export function wakingWords(state: Extract<WakeState, { kind: "waking" }>): string {
  return `Waking ${state.name}…`
}
