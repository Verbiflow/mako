import { useState } from "react"
import { ArrowUpIcon, FolderOpenIcon, LaptopIcon, XIcon } from "lucide-react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Action } from "@/components/ui/kit"
import { workspaceName } from "@/lib/format"
import { acp } from "@/state/acp"
import { useRailAcp } from "@/state/acp-state"
import { useCloudAccount } from "@/state/cloud-account"
import { usePrefs } from "@/state/prefs"
import { actions } from "@/state/session"
import { syncedProjectStore, type SyncedProject } from "@/state/synced-project"
import { useThreads } from "@/state/thread-store"
import { DeviceChip, DeviceHarnessLineOn } from "./device-harness-picker"

export default function SyncedProjectDialog({ project }: { project: SyncedProject }) {
  const [choice, choose] = useState(project.devices.length === 1 ? project.devices[0] : undefined)
  const [text, edit] = useState("")
  const [busy, setBusy] = useState(false)
  const own = usePrefs(state => state.newThreadsInWorktree)
  const [worktree, setWorktree] = useState(own)
  const harness = useThreads(state => state.composerHarness)
  const account = useCloudAccount(state => state.account?.state)
  const source = choice?.source
  const current = useRailAcp(state => source && state.conversations[source.conversation])
  const available = source && account?.status === "signed-in" && account.account.id === source.account &&
    account.connection === "connected" && current?.rail?.source?.device === source.device &&
    current.rail.source.generation === source.generation && current.sessionId === source.session &&
    current.threadId === source.thread && current.rail.project?.folder === choice?.folder && !current.quietSince
  const close = () => syncedProjectStore.set({ project: null })
  const send = async () => {
    if (!choice || !available || !text.trim() || busy) return
    setBusy(true)
    try {
      if (await acp.startFresh(harness, choice.folder, text, [], text, undefined, undefined, worktree, undefined, false, source.device, source)) close()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
      <DialogContent className="max-w-[32rem] p-4" data-synced-project="">
        <div className="flex items-center justify-between gap-2">
          <DialogTitle className="truncate text-title">New Thread in {workspaceName(project.folder)}</DialogTitle>
          <Action aria-label="Close" disabled={busy} onClick={close}><XIcon /></Action>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {project.devices.map(place => (
            <Action key={place.source.device} disabled={busy} aria-pressed={choice === place} tone={choice === place ? "tonal" : "ghost"} onClick={() => choose(place)}>
              <LaptopIcon />{place.name}
            </Action>
          ))}
          <Action disabled={busy} onClick={() => { close(); void actions.pickWorkspace() }}><FolderOpenIcon />Choose a local folder…</Action>
        </div>
        <p className="mt-2 break-all text-label text-muted-foreground">{choice?.folder ?? (project.devices.length ? "Choose a device for this Thread." : "Reconnect the device with this project or choose a local folder.")}</p>
        {choice && !available && <p className="mt-3 text-ui">{choice.name} is offline or the project changed. Reopen the project when the device is connected.</p>}
        {choice && available && <>
          <textarea className="mt-4 min-h-28 w-full resize-none bg-transparent text-ui outline-hidden" aria-label="First message" placeholder={`Message an agent on ${choice.name}…`}
            value={text} disabled={busy} onChange={event => edit(event.target.value)}
            onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.nativeEvent.isComposing) void send() }} />
          <DeviceHarnessLineOn device={choice.source.device} />
          <div className="mt-2 flex items-center gap-2">
            <div className="min-w-0 flex-1"><DeviceChip device={choice.source.device} /></div>
            <label className="flex items-center gap-1.5 text-label text-muted-foreground">
              <input type="checkbox" checked={worktree} disabled={busy} onChange={event => setWorktree(event.target.checked)} />New worktree
            </label>
            <Action tone="solid" disabled={busy || !text.trim()} onClick={() => void send()} aria-label={`Send to ${choice.name}`}><ArrowUpIcon /></Action>
          </div>
        </>}
      </DialogContent>
    </Dialog>
  )
}
