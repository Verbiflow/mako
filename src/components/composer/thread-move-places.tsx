import { useEffect, useMemo } from "react"
import { choosable, CLOUD_PLACE, placeList, type Place } from "@mako/host/contracts/run-places"
import { localWords } from "@mako/protocol/computer-words"
import { deviceEvidence, placeCounts } from "@/lib/device-places"
import { harnessLabel } from "@/lib/harness-label"
import { useAcp } from "@/state/acp"
import { useCloudAccount } from "@/state/cloud-account"
import { chosenKey, installOnDevice, useDeviceHarnesses } from "@/state/device-harnesses"
import { signInOnDevice } from "@/state/device-sign-in"
import { DeviceSignInAnchor } from "./device-sign-in"
import { deviceSetupLine, type MoveSetup } from "@/state/move-setup"
import type { MoveTo } from "@/state/cloud-moves"
import { moveCheckKey, useDeviceMoveChecks, weighDeviceMoves } from "@/state/device-move-checks"
import { shallowEqual } from "@/state/store"
import { setComposerHarness } from "@/state/thread-tuning"
import { usePlaceFixes } from "./place-fixes"
import { PlaceList, type PlaceRow } from "./place-picker"

/**
 * A device place as an open Thread's picker lists it: one of the account's others, or this Mac for a Thread that runs
 * on another, listed as "This Mac" and named to the device that moves it by the name the account knows it by (`called`).
 */
type DevicePlace = { key: string; device: string; name: string; called: string; place: Place }

/**
 * The account's devices an open Thread can move to, by the rules every list reads (`placeList`): the others that run
 * Threads, and this Mac too when the Thread runs on another (`owner`, which is left out). Read from what the window
 * holds, nothing asked.
 */
function useDevicePlaces(owner: string | undefined, now: number): DevicePlace[] {
  const account = useCloudAccount((state) => (state.account?.state.status === "signed-in" ? state.account.state : undefined))
  const devices = useCloudAccount((state) => state.devices)
  const counts = useAcp((state) => placeCounts(Object.values(state.conversations)), shallowEqual)
  return useMemo(() => {
    const current = devices?.current ?? account?.device.id
    const list = devices?.list ?? (account ? [account.device] : [])
    const evidence = deviceEvidence(counts, list, current ?? "", account?.connection === "connected")
    const places = placeList({ devices: list, current, hereName: localWords("This Mac"), quiet: evidence.quiet, why: evidence.why, heard: evidence.heard, cloud: false, now })
    return places.flatMap((place): DevicePlace[] => {
      if (place.kind === "device") return place.name === owner ? [] : [{ key: place.key, device: place.deviceId, name: place.name, called: place.name, place }]
      // This Mac is a place only for a Thread another device runs: one of its own is here already.
      const called = list.find((device) => device.id === current)?.name
      return place.kind === "here" && owner !== undefined && current && called ? [{ key: place.key, device: current, name: place.name, called, place }] : []
    })
  }, [devices, account, counts, owner, now])
}

/**
 * The devices an open Thread's place picker offers (docs/device-network.md, section 5), each weighed before anything
 * moves (`mako:thread-move-check`, asked of the host that runs it as the picker opens): a device that's ready says
 * what the move does, and one that isn't says why with its one fix beside it: Install the harness there, or go on on
 * the nearest harness ready there. A device asleep, off or behind on Mako says so from the account's word, as a new
 * Thread's picker does. `blocked`: what keeps the Thread where it is, wherever to, said on every row. `cloud`: the
 * cloud's row last, with what a move there does, for a Thread another device runs (`onMove` with no device).
 */
export function ThreadMovePlaces({ conversation, open, now, owner, blocked, cloud, setup, onMove }: { conversation: string; open: boolean; now: number; owner?: string | undefined; blocked?: string | undefined; cloud?: string | undefined; setup?: MoveSetup | undefined; onMove: (to?: MoveTo) => void }) {
  const places = useDevicePlaces(owner, now)
  const devicesRead = useCloudAccount((state) => state.account?.state.status !== "signed-in" || state.devices !== undefined)
  const checks = useDeviceMoveChecks((state) => state.checks)
  const fixes = usePlaceFixes()
  const installing = useDeviceHarnesses((state) => state.installing)
  const asked = places.filter((each) => choosable(each.place)).map((each) => `${each.device}\n${each.called}`).join("\t")
  useEffect(() => {
    if (open && blocked === undefined && asked) weighDeviceMoves(conversation, targetsOf(asked))
  }, [open, blocked, asked, conversation])
  // Still settling while the account's devices are on their way or a device's check hasn't answered: its rows grow above
  // the cloud's as they arrive (`data-places-settling`, which a press in a UI check waits out, `pressPoint`).
  const settling = !devicesRead || (open && blocked === undefined && places.some((each) => choosable(each.place) && !checks[moveCheckKey(conversation, each.device)]))
  if (!places.length && cloud === undefined) return settling ? <div data-thread-move-places data-places-settling="" /> : null
  const again = () => weighDeviceMoves(conversation, targetsOf(asked))
  const rows = places.map(({ key, device, name, called, place }): PlaceRow => {
    const base = { key, name, mark: place.mark }
    if (!choosable(place)) return { ...base, ...fixes(place, now), disabled: true }
    if (blocked !== undefined) return { ...base, line: blocked, disabled: true }
    const check = checks[moveCheckKey(conversation, device)]
    if (!check) return { ...base, line: "Checking what it needs there…", disabled: true }
    if (check.kind === "ready") return { ...base, line: localWords(`The worktree and every session go to ${name}. ${deviceSetupLine(setup, device)}`) }
    if (check.kind !== "harness") return { ...base, line: check.reason, disabled: true }
    const { block } = check
    if (block.kind === "install") {
      const busy = installing[chosenKey(device, block.harness)] === true
      return {
        ...base,
        line: block.line,
        disabled: true,
        action: { label: busy ? "Installing…" : `Install ${harnessLabel(block.harness)}`, run: () => void installOnDevice(device, called, block.harness).then(again) },
      }
    }
    if (block.kind === "sign-in") return { ...base, line: block.line, disabled: true, action: { label: "Sign in there", run: () => void signInOnDevice(device, called, block.harness).then(again) } }
    if (block.kind === "switch") return { ...base, line: `${block.line}. ${harnessLabel(block.instead)} is ready there.`, disabled: true, action: { label: `Use ${harnessLabel(block.instead)}`, run: () => setComposerHarness(block.instead) } }
    return { ...base, line: check.reason, disabled: true }
  })
  // A sign-in asked from a row shows its card (its page, its code) beside the list, as the start's line does.
  const signing = places.flatMap(({ device }) => {
    const check = checks[moveCheckKey(conversation, device)]
    return check?.kind === "harness" && check.block.kind === "sign-in" ? [{ device, harness: check.block.harness }] : []
  })[0]
  const list = (
    <div data-thread-move-places data-places-settling={settling ? "" : undefined}>
      <PlaceList
        rows={cloud === undefined ? rows : [...rows, { key: CLOUD_PLACE, name: "Cloud", mark: "cloud", line: cloud }]}
        chosen={undefined}
        held
        onChoose={(key) => {
          if (key === CLOUD_PLACE) return onMove()
          const chosen = places.find((each) => each.key === key)
          if (chosen) onMove({ device: chosen.device, name: chosen.called })
        }}
      />
    </div>
  )
  return signing ? <DeviceSignInAnchor device={signing.device} harness={signing.harness}>{list}</DeviceSignInAnchor> : list
}

/** The devices a picker asks about, as its effect keys them: a line per device, its ID and its name. */
function targetsOf(asked: string): MoveTo[] {
  return asked.split("\t").map((entry) => {
    const [device = "", name = ""] = entry.split("\n")
    return { device, name }
  })
}
