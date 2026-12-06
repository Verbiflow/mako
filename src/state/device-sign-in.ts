import { toast } from "sonner"
import { errorMessage } from "@mako/host/contracts/error-message"
import { followPlaceSignIn, type PlaceSignInLogin } from "@mako/host/contracts/place-sign-in"
import { getMako, hasBridge } from "@/lib/bridge"
import { harnessLabel } from "@/lib/harness-label"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { chosenKey, readDeviceHarnesses } from "@/state/device-harnesses"
import { desktop } from "@/state/desktop"
import { createHook, createStore } from "@/state/store"

/**
 * A harness signed in on another of the person's devices from this window (`contracts/place-sign-in.ts`): the device
 * runs the harness's own sign-in, this window opens its page here and passes back what the page shows, and once it's
 * signed in there the device's harnesses are read again, so the start or move that waited on it can go. One per
 * device and harness, by `chosenKey`.
 */
export type DeviceSignIn =
  | { phase: "starting"; device: string; name: string; harness: string }
  | { phase: "waiting"; device: string; name: string; harness: string; login: PlaceSignInLogin; codeSent: boolean }
  | { phase: "failed"; device: string; name: string; harness: string; message: string }

interface DeviceSignInState {
  byKey: Readonly<Record<string, DeviceSignIn>>
}

export const deviceSignInStore = createStore<DeviceSignInState>({ byKey: {} })
export const useDeviceSignIn = createHook(deviceSignInStore)

function put(key: string, signIn: DeviceSignIn | undefined): void {
  const byKey = { ...deviceSignInStore.get().byKey }
  if (signIn) byKey[key] = signIn
  else delete byKey[key]
  deviceSignInStore.set({ byKey })
}

/** Whether the sign-in under `key` is still the one with `id`: one cancelled or begun again since is let go. */
function owns(key: string, id: string | undefined): boolean {
  const now = deviceSignInStore.get().byKey[key]
  return id === undefined ? now?.phase === "starting" : now?.phase === "waiting" && now.login.id === id
}

/**
 * Signs `harness` in on `device` by its own sign-in there: its page opens in this Mac's browser, and the window waits
 * for it to end there. Signed in, the device's harnesses are read again until it reads ready; failed, the card says
 * why with Try again.
 */
export async function signInOnDevice(device: string, name: string, harness: string): Promise<void> {
  if (!hasBridge()) return
  const key = chosenKey(device, harness)
  const known = deviceSignInStore.get().byKey[key]
  if (known?.phase === "starting" || known?.phase === "waiting") return
  put(key, { phase: "starting", device, name, harness })
  let login: PlaceSignInLogin
  try {
    const started = await getMako().deviceSignIn(device, { action: "start", harness })
    if (!started) throw new Error(`${name} didn't begin the sign-in.`)
    login = started.login
  } catch (error) {
    if (owns(key, undefined)) put(key, { phase: "failed", device, name, harness, message: errorMessage({ error }) })
    return
  }
  if (!owns(key, undefined)) {
    void getMako().deviceSignIn(device, { action: "cancel", id: login.id }).catch(() => undefined)
    return
  }
  put(key, { phase: "waiting", device, name, harness, login, codeSent: false })
  if (login.url) void desktop.openUrl(login.url)
  const end = await followPlaceSignIn(() => getMako().deviceSignInWait(device, login.id), () => !owns(key, login.id))
  if (!end || !owns(key, login.id)) return
  if (end.kind === "failed") return put(key, { phase: "failed", device, name, harness, message: end.why })
  put(key, undefined)
  if (end.kind === "cancelled") return
  toast.success(`${harnessLabel(harness)} is signed in on ${name}${end.email ? ` as ${end.email}` : ""}`, { duration: ACTION_TOAST_MS })
  await readDeviceHarnesses(device)
}

/** What the sign-in page showed, or the address the browser ended on, passed to the device; false when it refused it. */
export async function sendDeviceSignInCode(device: string, harness: string, code: string): Promise<boolean> {
  const key = chosenKey(device, harness)
  const signIn = deviceSignInStore.get().byKey[key]
  if (signIn?.phase !== "waiting") return false
  try {
    await getMako().deviceSignIn(device, { action: "code", id: signIn.login.id, code })
  } catch (error) {
    toast.error(errorMessage({ error }), { duration: ACTION_TOAST_MS })
    return false
  }
  if (owns(key, signIn.login.id)) put(key, { ...signIn, codeSent: true })
  return true
}

/** Stops the sign-in there, or puts a failed one's card away. */
export function cancelDeviceSignIn(device: string, harness: string): void {
  const key = chosenKey(device, harness)
  const signIn = deviceSignInStore.get().byKey[key]
  put(key, undefined)
  if (signIn?.phase === "waiting") void getMako().deviceSignIn(device, { action: "cancel", id: signIn.login.id }).catch(() => undefined)
}

export function openDeviceSignInPage(device: string, harness: string): void {
  const signIn = deviceSignInStore.get().byKey[chosenKey(device, harness)]
  if (signIn?.phase === "waiting" && signIn.login.url) void desktop.openUrl(signIn.login.url)
}

export async function copyDeviceSignInLink(device: string, harness: string): Promise<void> {
  const signIn = deviceSignInStore.get().byKey[chosenKey(device, harness)]
  if (signIn?.phase !== "waiting" || !signIn.login.url) return
  try {
    await navigator.clipboard.writeText(signIn.login.url)
    toast("Sign-in link copied", { duration: ACTION_TOAST_MS, description: "Open it in the browser where you'll sign in." })
  } catch {
    toast.error("The link couldn't be copied", { duration: ACTION_TOAST_MS })
  }
}
