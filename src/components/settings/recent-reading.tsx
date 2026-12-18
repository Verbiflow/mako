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
      <ListCardRow className="flex items-start justify-between gap-4">
        <div>
          <div className="text-ui font-medium">Read while this computer sleeps</div>
          <p className="mt-0.5 text-label text-muted-foreground">
            Your other trusted computers can read recent messages from shared Sessions. Mako can read this text and stores it encrypted for up to seven days after activity. Files and tool output stay here.
          </p>
          <p className="mt-1 text-label text-muted-foreground" role="status">
            {uncertain ? "Couldn’t confirm what’s saved. Check again before changing this setting."
              : !status?.on ? "Off on this computer."
              : status.full ? "Storage is full. Older copies expire automatically."
              : status.count === 0 ? "On. No copies saved yet."
              : `On. ${status.count} ${status.count === 1 ? "Session has" : "Sessions have"} saved messages. Longer histories may be partial.`}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {status && !uncertain ? (
            <Action tone="tonal" disabled={saving} onClick={() => void check({ on: !status.on, previous: status.version })}>
              {status.on ? "Turn off and delete copies" : "Turn on"}
            </Action>
          ) : null}
          {uncertain || status?.on ? <Action disabled={saving} onClick={() => void check()}>Check again</Action> : null}
        </div>
      </ListCardRow>
    </ListCard>
  )
}
