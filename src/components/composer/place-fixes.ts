import { useCallback, useEffect } from "react"
import { machineSetupLine, type MachineSetup } from "@mako/host/contracts/machine-setups"
import type { Place } from "@mako/host/contracts/run-places"
import { placeRowFix, type PlaceRowFix, type PlaceUpdating } from "@/lib/place-fixes"
import { useDeviceWaker } from "@/state/device-wake"
import { useDeviceUpdates } from "@/state/device-updates"
import { useMachineSetups } from "@/state/machine-setups"
import { useDeviceFollow, watchDeviceFollow } from "@/state/device-follow"
import { followedUpdating } from "@/lib/device-follow-words"
import { asksUpdatesHere, openPage, readDevicesAgain, readSetUp, setUpAgain, updateSelf } from "@/state/place-fix-actions"

/** A setup this Mac runs of a device, as its row says it (`PlaceUpdating`). */
function setupUpdating(setup: MachineSetup): PlaceUpdating {
  const state = setup.state
  const line = machineSetupLine(setup)
  if (state.step === "approve") return { kind: "setup", line, step: "approve", page: state.page }
  if (state.step === "failed") return { kind: "setup", line, step: "failed", ...state.fix.kind === "run" && { run: state.fix.line } }
  return { kind: "setup", line, step: "working" }
}

/**
 * The desk's rows' fixes (`placeRowFix`), for any place picker on a Mac: a new Thread's and an open Thread's. A machine
 * this Mac set up over SSH is set up again from here; a Mac is asked to update itself over the account; a quiet device
 * is woken where something can (`provideDeviceWake`), else its row says how, on it.
 */
export function usePlaceFixes(): (place: Place, now: number) => PlaceRowFix {
  const waker = useDeviceWaker()
  const setUp = useDeviceUpdates((state) => state.setUp)
  const updating = useDeviceUpdates((state) => state.updating)
  const setupIds = useDeviceUpdates((state) => state.setups)
  const setups = useMachineSetups((state) => state.setups)
  useEffect(() => readSetUp(), [])
  // What this Mac's host is bringing along by itself: such a row reads Updating… rather than offering Update.
  useEffect(() => watchDeviceFollow(), [])
  const followed = useDeviceFollow((state) => state.followed)
  // A setup that's ready: the list is read again, so its row says Online once the account hears the machine.
  const ready = Object.values(setupIds).filter((id) => setups.find((setup) => setup.id === id)?.state.step === "ready").join(",")
  useEffect(() => {
    if (ready) readDevicesAgain()
  }, [ready])
  return useCallback(
    (place: Place, now: number) => {
      return placeRowFix(place, now, {
        reach: (device) => ({ setUp: setUp?.includes(device) === true, asksUpdates: asksUpdatesHere() }),
        updating: (device) => {
          // A setup that's ready has done its part: from then the device's own state says how it is.
          const setupId = setupIds[device] ?? (followed[device]?.state === "updating" ? followed[device]?.setup : undefined)
          const setup = setupId === undefined ? undefined : setups.find((each) => each.id === setupId)
          return setup ? (setup.state.step === "ready" ? undefined : setupUpdating(setup)) : (updating[device] ?? followedUpdating(followed[device]))
        },
        waker,
        run: (device, fix) => {
          if (fix === "setup") void setUpAgain(device)
          else updateSelf(device)
        },
        open: openPage,
      })
    },
    [setUp, updating, setupIds, setups, waker, followed],
  )
}
