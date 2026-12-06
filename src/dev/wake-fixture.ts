// Explicit isolated fixture for the web app's Wake; never imported by the application entry point.
import { wakeTrouble, type WakeFacts } from "@mako/protocol/wake"
import { setWakeDriver } from "@/lib/wake-device"
import { accountListStore } from "@/web-client/account-list"
import { webWakeDevices } from "@/web-client/wake-web"

/** The network the fixtures' sleeper and its peer share, as the account names it. */
export const FIXTURE_LAN = "a1b2c3d4e5f60718"

/** A device's facts on a fixture's network: wired, set to wake. */
export function fixtureWakeFacts(mac: string, lan = FIXTURE_LAN): WakeFacts {
  return { links: [{ mac, medium: "ethernet", lan }], wakes: "on", setup: true, at: Date.now() }
}

/**
 * A browser's Wake with no gateway (`?wake=ready|fail|slow`): the account's devices as the page's list holds them, and a
 * wake that answers after a moment (the device there again on the list, and `answered`, what else the page does as
 * a device comes back), never (`fail`, with why and the fix
 * after a moment), or not for ten minutes (`slow`, to see "Waking Studio…").
 */
export function installFixtureWake(self: string, mode: string | null, answered?: () => void): void {
  if (mode === null) return
  setWakeDriver({
    subscribe: (listener) => accountListStore.subscribe(listener),
    devices: webWakeDevices(self),
    wake: async (target, plan) => {
      await new Promise((resolve) => setTimeout(resolve, mode === "slow" ? 600_000 : 1_500))
      if (mode === "fail") {
        const trouble = wakeTrouble(target.name, target.wake, plan.links)
        return { answered: false, why: trouble.why, fix: trouble.fix }
      }
      // It answered: the account hears it again, its link up and its quiet over.
      const list = accountListStore.get()
      const devices = new Map(list.devices)
      const woken = devices.get(target.id)
      if (woken) devices.set(target.id, { ...woken, lastSeenAt: new Date().toISOString(), link: { up: true, at: new Date().toISOString(), quiet: false } })
      const quiet = new Map(list.quiet)
      quiet.delete(target.id)
      accountListStore.set({ devices, quiet })
      answered?.()
      return { answered: true }
    },
  })
}
