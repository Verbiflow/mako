import { useEffect } from "react"
import { Toggle } from "@/components/ui/kit"
import { formatBytes, formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { providers, useProviders } from "@/state/providers"

/**
 * The sessions daemon that keeps the rail's sessions in step, and whether it starts at login so they stay in step
 * while Mako is closed. On by default; it was a strip on Settings › Agents, which is about sign-ins.
 */
export function SyncDaemonRow() {
  const daemon = useProviders((state) => state.daemon)
  const loginStart = useProviders((state) => state.daemonLogin)
  useEffect(() => {
    void providers.loadStatus()
  }, [])
  return (
    <div data-sync-daemon="" className="mt-2 flex items-center gap-3 bg-raised px-3 py-2">
      <span className={cn("size-1.5 shrink-0 rounded-full", daemon ? "bg-added" : "bg-faint/50")} />
      <div className="min-w-0 flex-1">
        <p className="text-ui">Sessions daemon</p>
        <p className="text-label text-faint">
          {daemon
            ? `Running: ${daemon.sessions} sessions watched · ${daemon.rss === undefined ? "memory unavailable" : `${formatBytes(daemon.rss)} RSS`} · ${daemon.eventLoopP99Ms === undefined ? "event-loop delay unavailable" : `${daemon.eventLoopP99Ms.toFixed(1)} ms event-loop p99`} · up since ${formatRelative(new Date(daemon.startedAt).toISOString())}`
            : "Not running: the app watches sessions itself while it's open."}
        </p>
      </div>
      {loginStart !== null ? (
        <span className="flex shrink-0 items-center gap-2 text-label text-muted-foreground">
          Keep syncing when closed
          <Toggle label="Keep syncing when closed" on={loginStart} onChange={() => void providers.setDaemonLogin(!loginStart)} />
        </span>
      ) : null}
    </div>
  )
}
