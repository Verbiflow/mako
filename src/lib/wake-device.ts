import { wakePlan, type WakeDevice, type WakePlan } from "@mako/protocol/wake"
import { provideDeviceWake, type DeviceWake, type WakeTarget as DeviceWakeTarget } from "@/state/device-wake"
import { createStore } from "@/state/store"
import { provideWakeReader, wakingWords, type WakeState, type WakeTarget } from "@/lib/wake-state"

/*
 * Wake, one action wherever a quiet device shows: the desk's notice and its off panel, the phone's and the browser's
 * line over the composer, Settings › Devices, and a place picker's row. Each reads the same state (`useWake`) for a
 * device, so pressing Wake in one says "Waking Studio…" in all, and the line clears by itself once the device answers.
 *
 * What can wake a device and how is the account's (`@mako/protocol/wake`'s `wakePlan`); each client hands in how it
 * reads the account's devices and how it sends a wake (`WakeDriver`): a Mac through its own host, which sends the
 * packet itself or asks the device that's on the sleeper's network; a browser through the gateway, to that device.
 */

/** What a wake came to: the device answered, or it didn't within `WAKE_ANSWER_MS`, with why and the one fix. */
export type WakeResult = { answered: true } | { answered: false; why: string; fix: string }

/** How a client reads the account's devices and sends a wake. */
export interface WakeDriver {
  subscribe(listener: () => void): () => void
  /** A surface shows a device's Wake: read the account's devices if what's held is old or missing. */
  need?(): void
  /** The account's devices as they stand now, each with whether it's there. */
  devices(): readonly WakeDevice[]
  /** Sends the wake through `plan`'s device and waits for `target` to answer (or not). */
  wake(target: WakeDevice, plan: Extract<WakePlan, { kind: "ready" }>): Promise<WakeResult>
}

type WakeRun = { phase: "waking"; by: string } | { phase: "failed"; why: string; fix: string }

const wakeStore = createStore<{ driver?: WakeDriver; runs: Readonly<Record<string, WakeRun>> }>({ runs: {} })

/** The client's driver, set once as it starts (the desk's, or a browser's for its account). */
/** What every surface showing a Wake listens to: the runs here, and the driver's devices. */
const listeners = new Set<() => void>()
let unfollow: (() => void) | undefined
wakeStore.subscribe(() => {
  provideRows()
  for (const listener of listeners) listener()
})

export function setWakeDriver(driver: WakeDriver | undefined): void {
  unfollow?.()
  wakeStore.set({ driver, runs: {} })
  provideWakeReader(driver ? { key: wakeKey, stateOf: wakeStateOf, need: () => driver.need?.(), subscribe: listen } : undefined)
  unfollow = driver?.subscribe(() => {
    // A device that's back drops what was said of waking it: its next quiet starts afresh.
    const { runs } = wakeStore.get()
    for (const device of driver.devices()) if (device.online && runs[device.id]?.phase === "failed") setRun(device.id, undefined)
    provideRows()
    for (const listener of listeners) listener()
  })
}

function listen(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Starts a wake of `id`, unless one is under way: its state goes to every surface that shows the device. `quiet`: the
 * surface has the account's own word that it's quiet, newer than a list read before it went.
 */
export function startWake(id: string, quiet = false): void {
  const { driver, runs } = wakeStore.get()
  if (!driver || runs[id]?.phase === "waking") return
  const devices = driver.devices()
  const listed = devices.find((device) => device.id === id)
  if (!listed || (listed.online && !quiet)) return
  const target = { ...listed, online: false }
  const plan = wakePlan(target, devices)
  if (plan.kind !== "ready") return
  setRun(id, { phase: "waking", by: plan.peer.name })
  void driver
    .wake(target, plan)
    .then((result) => setRun(id, result.answered ? undefined : { phase: "failed", why: result.why, fix: result.fix }))
    .catch((error: Error) => setRun(id, { phase: "failed", why: error.message, fix: `Press a key on ${target.name} or open its lid; Mako reconnects by itself.` }))
}

function setRun(id: string, run: WakeRun | undefined): void {
  wakeStore.set((state) => {
    const runs = { ...state.runs }
    if (run) runs[id] = run
    else delete runs[id]
    return { runs }
  })
}

/** Why nothing here can wake a device now, and what would let it, as Settings › Devices says under its row. */
export function unableWords(name: string, why: Extract<WakePlan, { kind: "unable" }>["why"]): string | undefined {
  if (why === "off") return `To wake ${name} from here, turn on Wake from your other devices in Mako's Settings on it.`
  if (why === "wifi") return `${name} sleeps on Wi-Fi with no Apple TV or HomePod on its network to wake it; an Ethernet cable lets your other devices wake it.`
  if (why === "no-peer") return `To wake ${name} from here, keep another of your Macs or machines awake on its network.`
  return undefined
}

/** What a key stands for, as the surface's state is made from it. */
interface Said {
  id: string
  name: string
  quiet: boolean
  run: WakeRun | { phase: "ready"; by: string } | { phase: "unable"; words: string }
}

/** Each key made lately and what it says: a key is a string a store compares, its state read back from here. */
const saidByKey = new Map<string, Said>()

function keyOf(said: Said): string {
  const key = JSON.stringify(said)
  if (saidByKey.size > 256) saidByKey.clear()
  saidByKey.set(key, said)
  return key
}

/** The state as a string, so a surface renders again only when what it shows changed. */
function wakeKey(device: WakeTarget | undefined): string {
  const { driver, runs } = wakeStore.get()
  if (!driver || !device) return "none"
  const devices = driver.devices()
  const listed = devices.find((each) => (device.id ? each.id === device.id : each.name === device.name))
  if (!listed || (listed.online && !device.quiet)) return "none"
  const target = { ...listed, online: false }
  const run = runs[target.id]
  const said = { id: target.id, name: target.name, quiet: device.quiet === true }
  if (run) return keyOf({ ...said, run })
  const plan = wakePlan(target, devices)
  if (plan.kind === "ready") return keyOf({ ...said, run: { phase: "ready", by: plan.peer.name } })
  const words = unableWords(target.name, plan.why)
  return words ? keyOf({ ...said, run: { phase: "unable", words } }) : "none"
}

function wakeStateOf(key: string): WakeState {
  const said = saidByKey.get(key)
  if (!said) return { kind: "none" }
  const { id, name, quiet, run } = said
  const wake = () => startWake(id, quiet)
  if (run.phase === "ready") return { kind: "ready", name, by: run.by, wake }
  if (run.phase === "waking") return { kind: "waking", name, by: run.by }
  if (run.phase === "failed") return { kind: "failed", name, why: run.why, fix: run.fix, wake }
  return { kind: "unable", name, words: run.words }
}

/** A device's Wake as every surface shows it now (`useWake` reads the same, a render at a time). */
export function wakeState(device: WakeTarget | undefined): WakeState {
  return wakeStateOf(wakeKey(device))
}

/**
 * A place picker's row for a device asleep (`provideDeviceWake`, read by `placeRowFix` on the desk and in the browser):
 * Wake, "Waking Studio…" while it's sent, and Wake again after one it didn't answer; nothing where nothing can wake it,
 * so the row says what to do on the device. Its why and fix are said on the device's quiet line.
 */
function rowWake(device: DeviceWakeTarget): DeviceWake | undefined {
  const state = wakeState({ id: device.deviceId, name: device.name, quiet: true })
  if (state.kind === "ready") return { label: `Wake ${state.name}`, run: state.wake }
  if (state.kind === "failed") return { label: "Wake again", run: state.wake }
  if (state.kind === "waking") return { label: wakingWords(state), run: () => undefined }
  return undefined
}

/** The rows' slot filled anew as what they'd say changes, so each picker draws its rows again. */
function provideRows(): void {
  provideDeviceWake(wakeStore.get().driver ? (device) => rowWake(device) : undefined)
}
