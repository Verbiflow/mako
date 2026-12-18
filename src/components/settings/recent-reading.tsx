import { useEffect, useState } from "react"
import type { ReadingStatus } from "@mako/host/contracts/sync-status"
import { Action, ListCard, ListCardRow } from "@/components/ui/kit"
import { syncStatus } from "@/state/sync-status"

export function RecentReading({ account, device }: { account: string; device: string }) {
  const [status, setStatus] = useState<ReadingStatus | null>()
  const [saving, setSaving] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  useEffect(() => {
    let active = true
    void syncStatus.readingSettings(account, device).then(value => {
      if (active) setStatus(value)
    }, () => {
      if (active) setUncertain(true)
    })
    return () => { active = false }
  }, [account, device])

  async function check(change?: { on: boolean; previous: string | null }) {
    setSaving(true)
    try {
      const next = await syncStatus.readingSettings(account, device, change)
      setStatus(next)
      setUncertain(!next)
    } catch {
      setUncertain(true)
    } finally {
      setSaving(false)
    }
  }

  if (!status && !uncertain) return null
  return (
    <ListCard>
      <ListCardRow data-setting-row="read-while-this-computer-sleeps">
        <div className="text-ui font-medium">Offline reading</div>
        <p className="mt-0.5 text-label text-muted-foreground">
          Your computers sync shared Sessions directly when both are online. While this computer sleeps, the others can still read recent messages they already received. Longer histories may be partial.
        </p>
        <div className="mt-3">
          <div className="text-ui font-medium">Save recent messages on Mako’s servers</div>
          <p className="mt-0.5 text-label text-muted-foreground">
            This lets trusted computers catch up even if they were offline. Mako can read the text and stores it encrypted for up to seven days after Session activity. Server copies exclude files and tool output.
          </p>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-label text-muted-foreground" role="status">
            {uncertain ? "Couldn’t confirm what’s saved on Mako’s servers."
              : !status?.on ? "Server copies are off for this computer."
              : status.full ? "Server storage is full. Older copies expire automatically."
              : status.count === 0 ? "Server copies are on. No messages saved yet."
              : `Messages saved on Mako’s servers for ${status.count} ${status.count === 1 ? "Session" : "Sessions"}.`}
          </p>
          <div className="flex flex-wrap items-center gap-1">
            {uncertain || status?.on ? <Action disabled={saving} onClick={() => void check()}>Check again</Action> : null}
            {status && !uncertain ? (
              <Action tone="tonal" disabled={saving} onClick={() => void check({ on: !status.on, previous: status.version })}>
                {status.on ? "Turn off and delete server copies" : "Turn on"}
              </Action>
            ) : null}
          </div>
        </div>
      </ListCardRow>
    </ListCard>
  )
}
