import { toast } from "sonner"
import type { JoinedDevice } from "@mako/host/contracts/account-devices"
import type { SignInHolders } from "@mako/host/contracts/sign-in-holders"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { createHook, createStore } from "@/state/store"
import { pageRefetch } from "@/state/view-refetch"
import { DESK_SCOPE } from "@/state/desk-refetch"
import type { ViewRefetch } from "@/lib/view-refetch"
import { getMako, hasBridge } from "@/lib/bridge"
import type { CloudAccount, CloudBrowserSession, CloudDevice, CloudSignInHarness, CloudSignInsState } from "@/lib/types"

/**
 * This Mac's Mako account. The host owns it — the sign-in, the device
 * credential and the live connection — and pushes a `cloud-account` event
 * whenever any of it changes, so this store only mirrors it and every window
 * agrees. The account's other devices, and the browsers signed in to it, are
 * read on demand: the Settings section is the only place that lists them.
 *
 * A failed action keeps its sentence here, next to the action that asked,
 * because the section shows it inline where the person clicked.
 */
type Action =
  | "sign-in"
  | "cancel"
  | "sign-out"
  | "devices"
  | `remove:${string}`
  | `threads:${string}`
  | `api-runs:${string}`
  | "browsers"
  | `end-browser:${string}`
  | "end-browsers"
  | "share-sign-ins"
  | `take-back:${string}`

interface CloudAccountState {
  account?: CloudAccount
  devices?: { list: CloudDevice[]; current: string }
  /** Which device holds each harness's sign-in or key: what each device's row says it holds. */
  holders?: SignInHolders
  browsers?: CloudBrowserSession[]
  /** Device consent and cloud sign-in status for the current enrollment. */
  signIns?: CloudSignInsState
  /** The device that last joined the account from elsewhere, as its stream said it: what Add a machine waits for. */
  joined?: JoinedDevice
  /** Add a machine is open: a machine that joins is said there, with Remove, and not in a toast as well. */
  addingMachine?: boolean
  busy?: Action
  failure?: { action: Action; message: string }
}

export const cloudAccountStore = createStore<CloudAccountState>({})
export const useCloudAccount = createHook(cloudAccountStore)

export function useCloudHistory() {
  return useCloudAccount(({ account }) => account?.state.status === "signed-in" && account.state.account.entitlements.includes("cloud"))
}

let loading: Promise<void> | undefined
let accountReaders: ViewRefetch | undefined

/** Passive Settings reads share the page's visibility, connection and return catch-up owner. */
export function watchAccountDetail(detail: "devices" | "browsers" | "sign-ins", account: string): () => void {
  if (!hasBridge()) return () => {}
  const reads = accountReaders = pageRefetch()
  const lease = reads.watch(JSON.stringify(["account", account, detail]), {
    scope: DESK_SCOPE, domain: "account", key: detail, fields: ["all"], every: () => 60_000,
    read: async (current) => {
      const active = () => {
        const state = cloudAccountStore.get().account?.state
        return current() && state?.status === "signed-in" && state.account.id === account
      }
      if (!active()) return
      if (detail === "devices") await cloudAccount.loadDevices(active)
      else if (detail === "browsers") await cloudAccount.loadBrowsers(active)
      else await cloudAccount.loadSignIns(active)
    },
  })
  return () => lease.release()
}

/** An approval belongs to one enrollment, even when the same person signs back in. */
export function receivedAccount(account: CloudAccount) {
  const previous = cloudAccountStore.get().account
  const before = previous?.state
  const after = account.state
  const same = before?.status === "signed-in" && after.status === "signed-in" &&
    previous?.cloud === account.cloud && before.account.id === after.account.id &&
    before.device.id === after.device.id && before.device.createdAt === after.device.createdAt
  cloudAccountStore.set(same ? { account } : { account, signIns: undefined })
}

async function run(action: Action, work: () => Promise<CloudAccount | void>): Promise<boolean> {
  if (cloudAccountStore.get().busy) return false
  cloudAccountStore.set({ busy: action, failure: undefined })
  try {
    const account = await work()
    if (account) receivedAccount(account)
    return true
  } catch (error) {
    cloudAccountStore.set({ failure: { action, message: error instanceof Error ? error.message : String(error) } })
    return false
  } finally {
    cloudAccountStore.set({ busy: undefined })
  }
}

export const cloudAccount = {
  load() {
    if (!hasBridge() || cloudAccountStore.get().account) return
    loading ??= getMako()
      .cloudAccount()
      .then(receivedAccount)
      .catch(() => undefined)
      .finally(() => (loading = undefined))
  },

  signIn: () => run("sign-in", () => getMako().cloudSignIn()),
  cancelSignIn: () => run("cancel", () => getMako().cloudSignInCancel()),
  signOut: () =>
    run("sign-out", async () => {
      const account = await getMako().cloudSignOut()
      cloudAccountStore.set({ devices: undefined, browsers: undefined })
      return account
    }),

  /** Quietly: the list is a convenience, and a failed refresh keeps the last one shown. */
  async loadDevices(current: () => boolean = () => true) {
    if (!hasBridge()) return
    try {
      const { devices, current: device } = await getMako().cloudDevices()
      if (current()) cloudAccountStore.set({ devices: { list: devices, current: device } })
    } catch (error) {
      if (current() && !cloudAccountStore.get().devices)
        cloudAccountStore.set({ failure: { action: "devices", message: error instanceof Error ? error.message : String(error) } })
    }
  },

  /** Quietly, like the devices: what each device holds, for its row. */
  async loadHolders() {
    if (!hasBridge()) return
    const holders = await getMako().cloudSignInHolders().catch(() => undefined)
    if (holders) cloudAccountStore.set({ holders })
  },

  /** Takes a harness's sign-in back from one device: rotated, so what that device holds stops working there. */
  takeSignInBack: (harness: string, deviceId: string) =>
    run(`take-back:${harness}:${deviceId}`, async () => {
      await getMako().cloudSignInTakeBack(harness, deviceId)
      await cloudAccount.loadHolders()
    }),

  /**
   * "Run cloud Threads here" on another of the person's machines: said to its host, which says it again on its link;
   * the list is read again once the account has heard it.
   */
  setDeviceThreads: (id: string, on: boolean) =>
    run(`threads:${id}`, async () => {
      await getMako().deviceThreadsSet(id, on)
      cloudAccountStore.set((state) => (state.devices ? { devices: { ...state.devices, list: state.devices.list.map((device) => (device.id === id && device.link ? { ...device, link: { ...device.link, threads: on ? "on" : "off" } } : device)) } } : state))
      await cloudAccount.loadDevices()
    }),

  /** "Accept API runs" is set by the receiving host, then read back from the account. */
  setDeviceApiRuns: (id: string, accept: boolean) =>
    run(`api-runs:${id}`, async () => {
      await getMako().deviceApiRunsSet(id, accept)
      cloudAccountStore.set((state) => (state.devices ? { devices: { ...state.devices, list: state.devices.list.map((device) => (device.id === id ? { ...device, apiRuns: accept } : device)) } } : state))
      await cloudAccount.loadDevices()
    }),

  removeDevice: (id: string) =>
    run(`remove:${id}`, async () => {
      const account = await getMako().cloudDeviceRemove(id)
      cloudAccountStore.set((state) =>
        state.devices ? { devices: { ...state.devices, list: state.devices.list.filter((device) => device.id !== id) } } : state
      )
      return account
    }),

  /** Quietly, like the devices: a failed refresh keeps the last list shown. */
  async loadBrowsers(current: () => boolean = () => true) {
    if (!hasBridge()) return
    try {
      const browsers = await getMako().cloudBrowserSessions()
      if (current()) cloudAccountStore.set({ browsers })
    } catch (error) {
      if (current() && !cloudAccountStore.get().browsers)
        cloudAccountStore.set({ failure: { action: "browsers", message: error instanceof Error ? error.message : String(error) } })
    }
  },

  endBrowser: (id: string) =>
    run(`end-browser:${id}`, async () => {
      await getMako().cloudBrowserSessionEnd(id)
      cloudAccountStore.set((state) => (state.browsers ? { browsers: state.browsers.filter((browser) => browser.id !== id) } : state))
    }),

  endBrowsers: () =>
    run("end-browsers", async () => {
      await getMako().cloudBrowserSessionsEnd()
      cloudAccountStore.set({ browsers: [] })
    }),

  /** Quietly, like the devices: the rows fill in, and the host's events keep them current. */
  async loadSignIns(current: () => boolean = () => true) {
    if (!hasBridge()) return
    try {
      const before = cloudAccountStore.get()
      const signIns = await getMako().cloudSignIns()
      const now = cloudAccountStore.get()
      if (current() && now.busy !== "share-sign-ins" && before.account === now.account && before.signIns === now.signIns) cloudAccountStore.set({ signIns })
    } catch {
      // The section shows the share switch either way; its rows come with the next event.
    }
  },

  shareSignIns: (sharing: boolean, enrollment: string) =>
    run("share-sign-ins", async () => {
      const signIns = await getMako().cloudSignInsShare(sharing, enrollment)
      if (cloudAccountStore.get().signIns?.enrollment === enrollment) cloudAccountStore.set({ signIns })
    }),

  offlineRenewal: (enrollment: string, approval: string, enabled: boolean) =>
    run("share-sign-ins", async () => {
      const before = cloudAccountStore.get().signIns
      const row = before?.offlineRenewals?.find((entry) => entry.approval === approval)
      if (!before?.deviceSharing || !enrollment || before.enrollment !== enrollment || !row) return
      if (row.pending === "disable" || (enabled && row.reconnect)) return
      if (row.pending === "enable" ? enabled : row.enabled === enabled) return
      const pending: CloudSignInsState = {
        ...before,
        offlineRenewals: before.offlineRenewals?.map((entry) =>
          entry === row ? { ...entry, pending: enabled ? "enable" : "disable" } : entry),
      }
      cloudAccountStore.set({ signIns: pending })
      const bridge = getMako()
      // The host may have saved the choice before the reply was lost. Read it back without replaying.
      const result = await bridge.cloudSignInsOfflineRenewal(approval, enabled)
        .catch(() => bridge.cloudSignIns("current").catch(() => undefined))
      // A host event can publish the new state before the call returns. Never roll it back.
      if (cloudAccountStore.get().signIns !== pending) return
      if (!result || result.enrollment !== enrollment) {
        throw new Error("Mako couldn’t confirm offline renewal. Reopen Devices & sync to check the account.")
      }
      cloudAccountStore.set({ signIns: result })
      const updated = result.offlineRenewals?.find((entry) => entry.harness === row.harness && entry.account === row.account)
      if (updated && !updated.pending && !updated.reconnect && updated.enabled !== enabled) {
        throw new Error("Offline renewal didn’t change. Check the account and try again.")
      }
    }),

  /** Signs this Mac's harness in with the sign-in the account has from another device. */
  takeSignIn: (harness: CloudSignInHarness) =>
    run("share-sign-ins", async () => {
      cloudAccountStore.set({ signIns: await getMako().cloudSignInsTake(harness) })
    }),

  dismissFailure() {
    cloudAccountStore.set({ failure: undefined })
  },

  /** Add a machine opened or closed (`addingMachine`). */
  addingMachine(adding: boolean) {
    cloudAccountStore.set({ addingMachine: adding })
  },
}

/** A place as the cloud read it, in words: "Frankfurt, Germany"; empty when it couldn't say. */
function placeWords(from: { city: string | null; country: string | null } | null): string {
  if (!from) return ""
  let country = from.country
  try {
    if (country) country = new Intl.DisplayNames(undefined, { type: "region" }).of(country) ?? country
  } catch {
    // A code the runtime doesn't know is shown as it came.
  }
  return [from.city, country].filter(Boolean).join(", ")
}

type AccountEvent = Extract<HostEvent, { type: "cloud-account-event" }>["event"]

const KIND_WORDS = { desktop: "A Mac", cli: "A terminal", runtime: "A machine", browser: "A browser" } as const

/**
 * Something happened to the account's devices, heard as it happened or when this Mac connected again: a device that
 * joined from elsewhere is said at once, with Remove, so a person who didn't add it can take it off in one click; one
 * the cloud signed out because its sign-in was used elsewhere is said too. The device list follows either way.
 */
export function heardAccountEvent(heard: { event: AccountEvent; mine: boolean }): void {
  const { event, mine } = heard
  accountReaders?.invalidate(DESK_SCOPE, "account", ["devices"])
  if (mine) return
  if (event.type === "device-joined") {
    const { device } = event
    cloudAccountStore.set({ joined: { ...device, at: Date.now() } })
    // Add a machine is waiting for exactly this: it says the join itself, with Remove.
    if (cloudAccountStore.get().addingMachine && device.enrolledBy === "device-code") return
    const place = placeWords(device.from)
    const how = device.enrolledBy === "browser" ? "signed in through the browser" : "with a code you approved"
    toast(`${device.name} joined your account`, {
      id: `device-joined:${device.id}`,
      duration: ACTION_TOAST_MS,
      description: `${KIND_WORDS[device.kind]} on ${device.platform}${place ? `, from ${place}` : ""}, ${how}. If it isn't yours, remove it.`,
      action: { label: "Remove", onClick: () => void cloudAccount.removeDevice(device.id) },
    })
  } else if (event.reason === "credential-reused") {
    const name = cloudAccountStore.get().devices?.list.find((device) => device.id === event.deviceId)?.name ?? "A device"
    toast(`Mako signed out ${name}`, {
      id: `device-reused:${event.deviceId}`,
      duration: ACTION_TOAST_MS,
      description: "Its sign-in was used from somewhere else. It can sign in again; check Devices for any you don't know.",
    })
  }
}
