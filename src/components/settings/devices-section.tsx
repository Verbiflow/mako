import { useDeviceTrust } from "@/state/device-trust"
import { useThreads } from "@/state/thread-store"
import { useEffect, useMemo, useState } from "react"
import { XIcon } from "lucide-react"
import { Devices, type MachineSheetProps, type OwnWake } from "@/components/settings/devices"
import { DeviceAccessPanel } from "@/components/settings/device-access"
import { DeviceGrantsPanel } from "@/components/settings/device-grants"
import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { pressedAnchor, type PressedPlace } from "@/lib/pressed-anchor"
import { IconAction } from "@/components/ui/kit"
import { useAcp } from "@/state/acp"
import { cloudAccount, useCloudAccount, watchAccountDetail } from "@/state/cloud-account"
import { desktop } from "@/state/desktop"
import { machineSetups, useMachineSetups } from "@/state/machine-setups"
import { deviceEvidence, placeCounts } from "@/lib/device-places"
import { shallowEqual } from "@/state/store"
import type { CloudAccountState, CloudDevice } from "@/lib/types"
import { localWords } from "@mako/protocol/computer-words"
import type { WakeFacts } from "@mako/protocol/wake"
import { ownWake } from "@/state/wake-desk"
import { openScreenView } from "@/state/screen-view"
import { useDeviceFollow, watchDeviceFollow } from "@/state/device-follow"
import { followedRow, type FollowedRow } from "@/lib/device-follow-words"
import { machineSetupLine } from "@mako/host/contracts/machine-setups"

type SignedIn = Extract<CloudAccountState, { status: "signed-in" }>

/** Settings › Devices & sync › Devices on a Mac: the account's devices as its host reads them, and adding a machine of one's own. */
export function DevicesSection() {
  const account = useCloudAccount((state) => state.account)
  useEffect(() => cloudAccount.load(), [])
  if (!account) return <p className="text-ui text-faint">Reading your account…</p>
  if (account.state.status !== "signed-in")
    // Drawn in Settings › Devices & sync under the sign-in, so signed out there is nothing to show.
    return null
  return (
    <div className="flex animate-enter flex-col gap-6" data-testid="devices-section">
      <AccountDevices state={account.state} cloud={account.cloud} />
      <AccessFromElsewhere />
      <DeviceGrantsPanel label={localWords("this Mac")} />
    </div>
  )
}

/**
 * What this window knows runs where, as a few numbers a place (`placeCounts`): compared by its numbers, so a token
 * streaming somewhere wakes nothing.
 */
function usePlaceCounts(): Readonly<Record<string, number>> {
  return useAcp((state) => placeCounts(Object.values(state.conversations)), shallowEqual)
}

/** How this Mac's own row says whether the account's other devices reach it (`runtime`, the link they call it by). */
const REACH_WORDS = {
  connected: undefined,
  connecting: "connecting to your other devices",
  offline: "your other devices can't reach it right now",
  off: "your other devices can't reach it",
} satisfies Record<NonNullable<SignedIn["runtime"]>, string | undefined>

function AccountDevices({ state, cloud }: { state: SignedIn; cloud: string | null }) {
  const devices = useCloudAccount((store) => store.devices)
  const failure = useCloudAccount((store) => store.failure)
  const busy = useCloudAccount((store) => store.busy)
  const joined = useCloudAccount((store) => store.joined)
  const ownWake = useOwnWake()
  const { connection, device: current } = state
  const trust = useDeviceTrust((store) => store.view)
  const paired = trust?.available && trust.key?.listed && !trust.listProblem
    ? new Set(trust.devices.filter((device) => device.listed).map((device) => device.id))
    : undefined
  useEffect(() => {
    if (connection !== "connected") return
    return watchAccountDetail("devices", state.account.id)
  }, [connection, state.account.id])
  useEffect(() => () => cloudAccount.addingMachine(false), [])
  const holders = useCloudAccount((store) => store.holders)
  const names = useThreads((store) => store.descriptors)
  useEffect(() => {
    if (connection === "connected") void cloudAccount.loadHolders()
  }, [connection, devices])
  // What each device holds, by name: a sign-in more than one device holds is offered back from each but this Mac.
  const holds = useMemo(() => {
    const byDevice = new Map<string, Array<{ harness: string; name: string; kind: "sign-in" | "key" }>>()
    for (const holder of holders?.holders ?? [])
      for (const device of holder.devices) {
        const name = holder.harness === "github" ? "GitHub" : (names.find((entry) => entry.provider === holder.harness)?.displayName ?? holder.harness)
        const list = byDevice.get(device) ?? []
        if (!list.some((held) => held.harness === holder.harness)) list.push({ harness: holder.harness, name, kind: holder.kind })
        byDevice.set(device, list)
      }
    return byDevice
  }, [holders, names])
  const setups = useMachineSetups((store) => store.setups)
  const refused = useMachineSetups((store) => store.refused)
  useEffect(() => machineSetups.load(), [])
  const counts = usePlaceCounts()
  // How this Mac's host brings each other device along by itself: its row says Updating…, then Up to date.
  useEffect(() => watchDeviceFollow(), [])
  const followedState = useDeviceFollow((store) => store.followed)
  const followed = useMemo(() => {
    const rows = new Map<string, FollowedRow>()
    for (const [device, each] of Object.entries(followedState)) {
      const name = devices?.list.find((listed) => listed.id === device)?.name ?? "it"
      const setup = each.setup ? setups.find((one) => one.id === each.setup) : undefined
      const row = followedRow(each, name, setup ? machineSetupLine(setup) : undefined)
      if (row) rows.set(device, row)
    }
    return rows
  }, [followedState, devices, setups])
  // The account keeps the version each device joined with; the one it says it runs now, where heard, is newer.
  const list = useMemo<CloudDevice[]>(() => (devices?.list ?? [current]).map((device) => {
    const version = followedState[device.id]?.version
    return version && version !== device.appVersion ? { ...device, appVersion: version } : device
  }), [devices, current, followedState])
  // The account's word on each device counts only while this Mac's link to the account is up (`deviceEvidence`).
  const { runs, quiet, why, heard } = useMemo(() => deviceEvidence(counts, list, current.id, connection === "connected"), [counts, list, current.id, connection])
  return (
    <Devices
      form="desk"
      devices={list}
      current={current.id}
      currentLabel={localWords("This Mac")}
      currentReach={state.runtime ? REACH_WORDS[state.runtime] : undefined}
      runs={runs}
      quiet={quiet}
      quietWhy={why}
      heard={heard}
      removing={busy?.startsWith("remove:") ? busy.slice("remove:".length) : undefined}
      busy={Boolean(busy)}
      failure={failure && /^(remove|api-runs|threads):/.test(failure.action) ? { device: failure.action.slice(failure.action.indexOf(":") + 1), message: failure.message } : undefined}
      unread={!devices && failure?.action === "devices" ? failure.message : undefined}
      eyebrow={false}
      onRemove={(id) => cloudAccount.removeDevice(id)}
      cloud={cloud ?? undefined}
      joined={joined}
      onAdding={(adding) => cloudAccount.addingMachine(adding)}
      openUrl={(url) => void desktop.openUrl(url)}
      Sheet={MachineDialog}
      holds={holds}
      onTakeBack={(harness, deviceId) => void cloudAccount.takeSignInBack(harness, deviceId)}
      paired={paired}
      onThreads={(deviceId, on) => void cloudAccount.setDeviceThreads(deviceId, on)}
      threadsBusy={busy?.startsWith("threads:") ? busy.slice("threads:".length) : undefined}
      onApiRuns={(deviceId, accept) => void cloudAccount.setDeviceApiRuns(deviceId, accept)}
      apiRunsBusy={busy?.startsWith("api-runs:") ? busy.slice("api-runs:".length) : undefined}
      followed={followed}
      ssh={{ setups, refused, start: (input) => machineSetups.start(input), stop: (id) => machineSetups.stop(id) }}
      ownWake={ownWake}
      onScreen={(deviceId, name) => openScreenView(deviceId, name)}
    />
  )
}

/**
 * Whether the account's other devices can wake this Mac, as its host reads it (`mako:wake-facts`), and turning it on
 * once (`mako:wake-turn-on`, which macOS asks the person's password for): read as the section shows, and again after.
 */
function useOwnWake(): OwnWake {
  const [facts, setFacts] = useState<WakeFacts | null>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  useEffect(() => {
    let shown = true
    void ownWake.facts().then((read) => shown && setFacts(read), () => undefined)
    return () => {
      shown = false
    }
  }, [])
  const turnOn = () => {
    setBusy(true)
    setFailure(undefined)
    void ownWake
      .turnOn()
      .then(setFacts)
      .catch((error: Error) => setFailure(error.message))
      .finally(() => setBusy(false))
  }
  return { facts, busy, failure, turnOn }
}

/** This Mac's switch for Threads elsewhere and what they did here, the devices named as the account lists them. */
function AccessFromElsewhere() {
  const devices = useCloudAccount((store) => store.devices)
  return <DeviceAccessPanel devices={devices?.list ?? []} label={localWords("this Mac")} />
}

/** Add a machine at the button that asked, over Settings, closed by its cross, Escape or a press outside. */
function MachineDialog({ open, onDismiss, title, children }: MachineSheetProps) {
  // The press that opened it, read as it opens: it opens there.
  const [shown, setShown] = useState<{ open: boolean; anchor: Element | PressedPlace | null }>({ open: false, anchor: null })
  if (shown.open !== open) setShown({ open, anchor: open ? pressedAnchor() : shown.anchor })
  return (
    <AnchoredPopover
      open={open}
      onOpenChange={(next) => {
        if (!next) onDismiss()
      }}
      anchor={shown.anchor}
      align="end"
      className="max-h-[90vh] w-[min(32rem,calc(100vw-24px))] overflow-y-auto p-5"
      data-machine-sheet
    >
      <header className="mb-4 flex items-center gap-3">
        <AnchoredTitle className="min-w-0 flex-1 truncate">{title}</AnchoredTitle>
        <IconAction label="Close" onClick={onDismiss}>
          <XIcon />
        </IconAction>
      </header>
      {children}
    </AnchoredPopover>
  )
}
