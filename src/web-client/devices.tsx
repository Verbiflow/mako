import { pageRefetch } from "@/state/view-refetch"
import { useEffect, useMemo, useState } from "react"
import { errorMessage } from "@mako/host/contracts/error-message"
import { Devices, type MachineSheetProps } from "@/components/settings/devices"
import { accountListStore, useAccountList } from "./account-list"
import { useWebClient } from "./client"
import { deviceReadings } from "./device-readings"
import { useForm } from "./route"
import { Sheet, SheetScroll } from "./sheet"
import { macCall } from "./start"
import { PlaceVersionSchema, type PlaceVersion } from "@mako/host/contracts/place-update"
import { versionRow } from "@/lib/device-follow-words"
import { heardVersion, useDeviceFollow } from "@/state/device-follow"

/** How often the devices' records are read again while Settings › Devices & sync › Devices shows. */
const DEVICES_EVERY_MS = 60_000

/**
 * Settings › Devices & sync › Devices in a browser: the desktop's own component (`Devices`), fed from the account's list this browser
 * follows. The devices and what each runs are the list's; while the list is current, a quiet device is the account's
 * own word (`device-quiet`) and one that lists work and isn't quiet is there, whatever its record's last sign-in says
 * (`deviceReadings`). A list from this browser's cache, or one being followed again, leaves each record to speak;
 * a machine that joins is heard on the account's stream, so Add a machine says so as it happens. Removing one asks
 * the gateway, as any device of the account may.
 */
export function WebDevices() {
  const client = useWebClient()
  const form = useForm()
  const devices = useAccountList((state) => state.devices)
  const rows = useAccountList((state) => state.rows)
  const quiet = useAccountList((state) => state.quiet)
  const quietWhy = useAccountList((state) => state.quietWhy)
  const phase = useAccountList((state) => state.phase)
  const joined = useAccountList((state) => state.joined)
  const [removing, setRemoving] = useState<string>()
  const [failure, setFailure] = useState<{ device: string; message: string }>()
  // The cloud's own address is the gateway's word, said with this browser's connection: the page's origin passes on
  // only the app's routes, so a machine can't join there. Until it's said, the lines leave the cloud to the machine.
  const [cloud, setCloud] = useState<string>()
  useEffect(() => {
    let shown = true
    void client.gateway.connection().then(
      (connection) => shown && setCloud(connection.cloud),
      () => undefined
    )
    return () => {
      shown = false
    }
  }, [client])
  const asOf = useAccountList((state) => state.asOf)
  // This window's clock for how current the list is: read again with each re-read of the devices.
  const [now, setNow] = useState(() => Date.now())
  const readings = useMemo(() => deviceReadings({ rows, quiet, phase, asOf }, now), [rows, quiet, phase, asOf, now])
  // The devices' own records (their Mako, when each last signed in) are read again while this shows: once a minute and
  // whenever the window comes back to the front, as a Mac's Settings does. A read that fails keeps the last one.
  useEffect(() => {
    const lease = pageRefetch().watch(`web:devices:${client.deviceId}`, {
      scope: `web:${client.deviceId}`, domain: "devices", fields: ["all"],
      every: () => DEVICES_EVERY_MS,
      read: async (current) => {
        await client.list.refreshDevices(current)
        if (current()) setNow(Date.now())
        // Each device's Mako as it says it now, and how its own update goes: the account keeps only the version it
        // joined with. A host older than the call says nothing, and its row reads by its record.
        const awake = [...accountListStore.get().devices.values()].filter((device) => device.id !== client.deviceId && (device.kind === "desktop" || device.kind === "runtime") && device.link?.up)
        await Promise.all(
          awake.map((device) =>
            macCall<PlaceVersion>(client.gateway, client.deviceId, device.id, "mako:place-version", [])
              .then((answer) => PlaceVersionSchema.safeParse(answer).data, () => undefined)
              .then((version) => current() && heardVersion(device.id, version))
          )
        )
      },
    })
    return () => lease.release()
  }, [client])
  const versions = useDeviceFollow((state) => state.versions)
  // A device's Mako as it said it, in place of the one it joined with; and Updating… or Up to date by its own word.
  const list = useMemo(() => [...devices.values()].map((device) => (versions[device.id] ? { ...device, appVersion: versions[device.id]!.version } : device)), [devices, versions])
  const followed = useMemo(() => new Map(list.flatMap((device) => {
    const row = versionRow(versions[device.id], device.name)
    return row ? [[device.id, row] as const] : []
  })), [list, versions])
  // "Run cloud Threads here", said to that machine's host through the account, then the list read again.
  const [threadsBusy, setThreadsBusy] = useState<string>()
  const setThreads = async (id: string, on: boolean): Promise<void> => {
    setThreadsBusy(id)
    setFailure(undefined)
    try {
      await macCall(client.gateway, client.deviceId, id, "mako:machine-slots-set", [on])
      await client.list.refreshDevices(() => true)
    } catch (error) {
      setFailure({ device: id, message: errorMessage({ error }) })
    } finally {
      setThreadsBusy(undefined)
    }
  }
  // "Accept API runs", said to the account with this browser's own connection.
  const [apiRunsBusy, setApiRunsBusy] = useState<string>()
  const setApiRuns = async (id: string, accept: boolean): Promise<void> => {
    setApiRunsBusy(id)
    setFailure(undefined)
    try {
      await client.list.setApiRuns(id, accept)
    } catch (error) {
      setFailure({ device: id, message: errorMessage({ error }) })
    } finally {
      setApiRunsBusy(undefined)
    }
  }
  const remove = async (id: string): Promise<boolean> => {
    setRemoving(id)
    setFailure(undefined)
    try {
      await client.list.removeDevice(id)
      return true
    } catch (error) {
      setFailure({ device: id, message: errorMessage({ error }) })
      return false
    } finally {
      setRemoving(undefined)
    }
  }
  return (
    <Devices
      form={form === "desk" ? "desk" : "touch"}
      devices={list.length || phase === "live" || phase === "reconnecting" ? list : undefined}
      current={client.deviceId}
      currentLabel="This browser"
      quiet={readings.quiet}
      quietWhy={quietWhy}
      heard={readings.heard}
      runs={readings.runs}
      removing={removing}
      busy={removing !== undefined}
      failure={failure}
      unread={undefined}
      eyebrow
      onRemove={remove}
      onThreads={(id, on) => void setThreads(id, on)}
      threadsBusy={threadsBusy}
      onApiRuns={(id, accept) => void setApiRuns(id, accept)}
      apiRunsBusy={apiRunsBusy}
      cloud={cloud}
      joined={joined}
      openUrl={(url) => void window.open(url, "_blank", "noopener")}
      Sheet={MachineSheet}
      followed={followed}
    />
  )
}

/**
 * Add a machine in a browser: a sheet from the bottom on a phone, a dialog in the middle on a tablet and a laptop. Its
 * steps and what it's waiting for are read together, so it's let stand taller than a choice's sheet before it scrolls.
 */
function MachineSheet({ open, onDismiss, title, children }: MachineSheetProps) {
  return (
    <Sheet open={open} onDismiss={onDismiss} label={title} className="max-h-[min(780px,calc(100%-32px))]!">
      <h2 className="web-sheet-title">{title}</h2>
      <SheetScroll className="px-5 pb-[calc(env(safe-area-inset-bottom)+20px)]">{children}</SheetScroll>
    </Sheet>
  )
}
