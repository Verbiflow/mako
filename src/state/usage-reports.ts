import { useEffect } from "react"
import { USAGE_SHOWN_MS } from "@mako/host/contracts/account-usage"
import type { CloudMachineTimeView } from "@mako/host/contracts/cloud-machines"
import type { AccountUsageAnswer, UsageLimitReading } from "@mako/protocol/account-usage"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"
import { cloudAccountStore, useCloudAccount } from "@/state/cloud-account"
import { accountsStore } from "@/state/accounts"
import { DESK_SCOPE } from "@/state/desk-refetch"
import { pageRefetch } from "@/state/view-refetch"
import { refreshAccountUsage, watchAccountUsage } from "@/state/usage"

interface Reports {
  read?: { answer?: AccountUsageAnswer | null; failed: boolean; at: number }
  machines?: CloudMachineTimeView | null
  snapshot?: { answer: AccountUsageAnswer; access: symbol }
  access?: symbol
  now: number
}

const reports = createStore<Reports>({ now: 0 })
export const useUsageReports = createHook(reports)

function enrollment(account: ReturnType<typeof cloudAccountStore.get>["account"]) {
  if (account?.state.status !== "signed-in") return undefined
  const signed = account.state
  return JSON.stringify([account.cloud, signed.account.id, signed.device.id, signed.device.createdAt])
}

type UsageBridge = Pick<MakoBridge, "onEvent" | "accountUsagePlaces" | "cloudMachineTime">
const viewer = { access: Symbol(), enrollment: Symbol(), settings: false }
let readers = 0
let pages = 0
let stop: (() => void) | undefined

/** The menu borrows Settings' reader. Alone it reads once on demand and on invalidation, without machine time. */
export function useAccountReports(surface: "settings" | "menu", enabled = true) {
  const scope = useCloudAccount(({ account }) => enrollment(account))
  const needed = useCloudAccount(({ account }) => enabled && (surface === "settings" ||
    (account?.state.status === "signed-in" && account.state.connection === "connected")))
  useEffect(() => {
    if (needed && scope && hasBridge()) return watchUsageReports(surface, pageRefetch(), getMako())
  }, [scope, needed, surface])
}

export function watchUsageReports(surface: "settings" | "menu", reads: ReturnType<typeof pageRefetch>, bridge: UsageBridge) {
  const scope = enrollment(cloudAccountStore.get().account)
  if (!scope) return () => {}
  const settings = surface === "settings"
  if (settings) pages++
  viewer.settings = pages > 0
  if (++readers === 1) stop = listen(scope, reads, bridge)
  else if (settings && pages === 1) refreshAccountUsage(reads)
  return () => {
    if (settings) pages--
    viewer.settings = pages > 0
    if (--readers === 0) {
      stop?.()
      stop = undefined
    } else if (settings && !pages) reads.reschedule(DESK_SCOPE, "account")
  }
}

function listen(scope: string, reads: ReturnType<typeof pageRefetch>, bridge: UsageBridge) {
  let cloud = cloudAccountStore.get()
  let catalog = accountsStore.get().accounts
  let expiry: ReturnType<typeof setTimeout> | undefined
  function clear() {
    clearTimeout(expiry)
    viewer.access = Symbol()
    reports.set({ snapshot: undefined, access: undefined })
  }
  function changed() {
    clear()
    refreshAccountUsage(reads)
  }
  function leave() {
    clear()
    reports.set({ read: undefined, machines: undefined, now: 0 })
  }
  const unsubscribe = cloudAccountStore.subscribe(() => {
    const next = cloudAccountStore.get()
    const previous = cloud
    cloud = next
    if (enrollment(next.account) !== scope) {
      viewer.enrollment = Symbol()
      leave()
    } else if (previous.account !== next.account || previous.signIns !== next.signIns ||
      (previous.busy === "share-sign-ins") !== (next.busy === "share-sign-ins")) changed()
  })
  const unlist = accountsStore.subscribe(() => {
    const next = accountsStore.get().accounts
    if (catalog === next) return
    catalog = next
    changed()
  })
  const unhear = bridge.onEvent(event => {
    if (event.type === "account-catalog" || event.type === "device-trust-changed" ||
        event.type === "cloud-account-event" || event.type === "account-removal") changed()
  })
  const unwatch = reads.onState(() => {
    if (!reads.visible || !reads.connected(DESK_SCOPE)) clear()
  })
  globalThis.window?.addEventListener("focus", changed)
  const release = watchAccountUsage(scope, (answer, access, started) => {
    if (enrollment(cloud.account) !== scope || access !== viewer.access) return
    const at = Date.now()
    const prior = reports.get().read
    const spend = answer && { places: answer.places.map(({ id, kind, digest }) => ({
      id, kind, digest: { ...digest, limits: [], scopedLimits: undefined },
    })) }
    const read = { answer: answer === undefined ? prior?.answer : spend, failed: answer === undefined, at }
    if (!answer || cloud.account?.state.status !== "signed-in" || cloud.account.state.connection !== "connected" ||
        cloud.busy === "share-sign-ins") {
      clear()
      reports.set({ read })
      return
    }
    clearTimeout(expiry)
    const snapshot = { answer, access }
    // One local timer drops expired windows even between visible reads. A clock correction cannot revive them.
    const received = performance.now()
    function update() {
      const elapsed = performance.now()
      const now = Math.max(Date.now(), at + Math.floor(elapsed - received), reports.get().now)
      const lease = USAGE_SHOWN_MS - (received - started) - (now - at)
      const delay = nextExpiry(snapshot.answer, now, lease)
      if (delay <= 0) {
        reports.set({ read, snapshot: undefined, access: undefined })
        return
      }
      reports.set({ read, snapshot, access, now })
      expiry = setTimeout(update, Math.ceil(delay))
    }
    update()
  }, machines => {
    if (enrollment(cloud.account) === scope) reports.set({ machines })
  }, reads, bridge, viewer)
  return () => {
    release()
    unsubscribe()
    unlist()
    unhear()
    unwatch()
    globalThis.window?.removeEventListener("focus", changed)
    leave()
  }
}

/** Check the same deadlines as the display selectors, without scheduling any network work. */
function nextExpiry(answer: AccountUsageAnswer, now: number, lease: number) {
  let delay = lease
  function before(end: number | null) {
    if (end !== null && end > now) delay = Math.min(delay, end - now)
  }
  function windows(limit: Pick<UsageLimitReading, "readAt" | "windows">) {
    before(limit.readAt + 30 * 60_000)
    for (const window of limit.windows) before(window.resetsAt)
  }
  for (const { digest } of answer.places) {
    for (const limit of digest.limits) windows(limit)
  }
  for (const limit of answer.verifiedLimits ?? []) {
    before(limit.validUntil)
    windows(limit)
  }
  return delay
}
