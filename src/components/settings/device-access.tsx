import { useEffect } from "react"
import type { DeviceAuditEntry } from "@mako/host/contracts/device-access"
import { Eyebrow, ListCard, ListCardRow, Toggle } from "@/components/ui/kit"
import { deviceAccess, useDeviceAccess } from "@/state/device-access"
import type { CloudDevice } from "@/lib/types"

/** How long ago, in the fewest words. */
function ago(at: string, now: number): string {
  const ms = now - Date.parse(at)
  if (!Number.isFinite(ms) || ms < 60_000) return "just now"
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m ago`
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)}h ago`
  return `${Math.round(ms / 86_400_000)}d ago`
}

/** Where a call came from, as the person reads it: the device's name, or the cloud. */
function fromWords(entry: DeviceAuditEntry, devices: readonly CloudDevice[]): string {
  if (entry.from === "cloud") return "Cloud"
  return devices.find((device) => device.id === entry.via.replace(/^desktop:/, ""))?.name ?? "Another device"
}

const OUTCOME_WORDS = { done: undefined, refused: "refused", failed: "failed" } satisfies Record<DeviceAuditEntry["outcome"], string | undefined>

/**
 * This Mac's switch for Threads elsewhere, and the newest of what they did here: who, which Thread, what and when.
 * The switch is this Mac's own: another device or the cloud can't turn it on.
 */
export function DeviceAccessPanel({ devices, label }: { devices: readonly CloudDevice[]; label: string }) {
  const view = useDeviceAccess((state) => state.view)
  const busy = useDeviceAccess((state) => state.busy)
  const failure = useDeviceAccess((state) => state.failure)
  const now = useDeviceAccess((state) => state.readAt ?? 0)
  useEffect(() => deviceAccess.load(), [])
  if (!view) return failure ? <p className="text-label text-faint">{failure}</p> : null
  const on = view.setting.elsewhere
  return (
    <div className="flex flex-col gap-2" data-device-access>
      <Eyebrow>Use from elsewhere</Eyebrow>
      <ListCard>
        <ListCardRow className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-ui">Threads on your other devices and in the cloud can use {label}</p>
            <p className="text-label text-faint">Only Threads at full access: commands, files, its network and its browser. Each use is listed below.</p>
          </div>
          <Toggle label={`Threads elsewhere can use ${label}`} on={on} disabled={busy} onChange={() => void deviceAccess.set(!on)} />
        </ListCardRow>
        {view.recent.slice(0, 12).map((entry, index) => (
          <ListCardRow key={`${entry.at}-${index}`} data-device-audit className="flex items-baseline gap-3">
            <span className="w-16 shrink-0 text-label text-faint tabular-nums">{ago(entry.at, now)}</span>
            <span className="min-w-0 flex-1 truncate text-label" title={entry.what ?? entry.action}>
              <span className="text-foreground">{fromWords(entry, devices)}</span>
              <span className="text-faint"> · {entry.label} · </span>
              {entry.what ?? entry.action}
            </span>
            {OUTCOME_WORDS[entry.outcome] ? <span className="shrink-0 text-label text-faint">{OUTCOME_WORDS[entry.outcome]}</span> : null}
          </ListCardRow>
        ))}
      </ListCard>
      {failure ? <p className="text-label text-faint">{failure}</p> : null}
    </div>
  )
}
