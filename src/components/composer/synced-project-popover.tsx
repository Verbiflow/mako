import type { ProjectPreview } from "@mako/host/contracts/synced-project"
import { useState } from "react"
import { ArrowUpIcon, FolderOpenIcon, LaptopIcon, XIcon } from "lucide-react"
import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { pressedAnchor } from "@/lib/pressed-anchor"
import { Action } from "@/components/ui/kit"
import { workspaceName } from "@/lib/format"
import { acp } from "@/state/acp"
import { useRailAcp } from "@/state/acp-state"
import { useCloudAccount } from "@/state/cloud-account"
import { usePrefs } from "@/state/prefs"
import { actions } from "@/state/session"
import { rememberDraft, useDrafts } from "@/state/drafts"
import { listedDraftKey, syncedProjectStore, type SyncedProject } from "@/state/synced-project"
import { useThreads } from "@/state/thread-store"
import { DeviceChip, DeviceHarnessLineOn } from "./device-harness-picker"

export default function SyncedProjectPopover({ project }: { project: SyncedProject }) {
  const [anchor] = useState(pressedAnchor)
  const [choice, choose] = useState(!project.local && project.devices.length === 1 ? project.devices[0] : undefined)
  const [busy, setBusy] = useState(false)
  const [preview, review] = useState<ProjectPreview>()
  const [problem, explain] = useState("")
  const own = usePrefs(state => state.newThreadsInWorktree)
  const [worktree, setWorktree] = useState(own)
  const harness = useThreads(state => state.composerHarness)
  const account = useCloudAccount(state => state.account?.state)
  const source = choice?.source
  const current = useRailAcp(state => source && state.conversations[source.conversation])
  const draft = choice && account?.status === "signed-in" && account.account.id === choice.source.account
    ? listedDraftKey(choice.source, choice.folder) : undefined
  const text = useDrafts(state => state.drafts.find(entry => entry.key === draft)?.text ?? "")
  const available = draft && source && account?.status === "signed-in" &&
    account.connection === "connected" && current?.rail?.source?.device === source.device &&
    current.rail.source.generation === source.generation && current.sessionId === source.session &&
    current.threadId === source.thread && current.rail.project?.folder === choice?.folder && !current.quietSince
  const close = () => {
    if (syncedProjectStore.get().project === project) syncedProjectStore.set({ project: null })
  }
  const here = async () => {
    if (!choice || !available || busy) return
    setBusy(true)
    explain("")
    try {
      const next = await actions.projectHere(choice, preview)
      if (next) review(next)
      else close()
    } catch {
      review(undefined)
      explain(preview ? "Couldn’t open all repositories. Check Git access and disk space, or choose a local folder." :
        "Couldn’t verify this project’s GitHub repositories. Start on its device or choose a local folder.")
    } finally {
      setBusy(false)
    }
  }
  const send = async () => {
    if (!choice || !available || !text.trim() || busy) return
    setBusy(true)
    try {
      if (await acp.startFresh(harness, choice.folder, text, [], text, undefined, undefined, worktree, undefined, false, { device: source.device, listedProject: source })) close()
    } finally {
      setBusy(false)
    }
  }
  return (
    <AnchoredPopover open anchor={anchor} side="right" onOpenChange={open => { if (!open && !busy) close() }}
      className="w-[min(30rem,calc(100vw-24px))] p-4" data-synced-project="">
      <div className="flex items-center justify-between gap-2">
        <AnchoredTitle className="truncate text-title">New Thread in {workspaceName(project.folder)}</AnchoredTitle>
        <Action aria-label="Close" disabled={busy} onClick={close}><XIcon /></Action>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {project.local && !text.trim() && <Action disabled={busy} title={project.local} onClick={async () => { if (await actions.startHere(project.local)) close() }}>This computer</Action>}
        {project.devices.map(place => (
          <Action key={place.source.device} disabled={busy} aria-pressed={choice === place} tone={choice === place ? "tonal" : "ghost"} onClick={() => { choose(place); review(undefined); explain("") }}>
            <LaptopIcon />{place.name}
          </Action>
        ))}
        {available && !preview && !text.trim() && <Action disabled={busy} onClick={() => void here()}>Start here…</Action>}
        {!text.trim() && <Action disabled={busy} onClick={async () => { if (await actions.startHere()) close() }}><FolderOpenIcon />Choose a local folder…</Action>}
      </div>
      <p className="mt-2 break-all text-label text-muted-foreground">{choice?.folder ?? (project.devices.length ? "Choose a device for this Thread." : "Reconnect the device with this project or choose a local folder.")}</p>
      {choice && !available && <p className="mt-3 text-ui">{choice.name} is offline or the project changed. Reopen the project when the device is connected.</p>}
      {problem && <p role="alert" className="mt-3 text-ui">{problem}</p>}
      {available && preview && account?.status === "signed-in" && preview.device === account.device.id && (
        <div className="mt-4 space-y-3 text-ui">
          <p>Use a matching checkout on {account.device.name} or clone the pushed version with local Git. Work in progress stays on {choice.name}.</p>
          <ul className="max-h-44 overflow-auto break-all text-label">
            {preview.repositories.map(({ remote, path }) => <li key={remote}>{path && <span className="text-muted-foreground">{path} · </span>}{remote}</li>)}
          </ul>
          {preview.github && <p>If local Git needs access, Mako can try your linked GitHub account for read-only access to these repositories.</p>}
          <div className="flex justify-end gap-2">
            <Action disabled={busy} onClick={() => review(undefined)}>Back</Action>
            <Action disabled={busy} tone="solid" onClick={() => void here()}>{busy ? "Opening…" : "Open here"}</Action>
          </div>
        </div>
      )}
      {choice && !preview && (available || text) && <>
        <textarea className="mt-4 min-h-28 w-full resize-none bg-transparent text-ui outline-hidden" aria-label="First message" placeholder={`Message an agent on ${choice.name}…`}
          value={text} disabled={busy} onChange={event => { if (draft) rememberDraft(draft, event.target.value) }}
          onKeyDown={event => {
            if (!(event.ctrlKey || event.metaKey) || event.key !== "Enter" || event.nativeEvent.isComposing) return
            event.preventDefault()
            if (!event.repeat) void send()
          }} />
        {available && <DeviceHarnessLineOn device={choice.source.device} projectOnly />}
        {available && <div className="mt-2 flex items-center gap-2">
          <div className="min-w-0 flex-1"><DeviceChip device={choice.source.device} /></div>
          <label className="flex items-center gap-1.5 text-label text-muted-foreground">
            <input type="checkbox" checked={worktree} disabled={busy} onChange={event => setWorktree(event.target.checked)} />New worktree
          </label>
          <Action tone="solid" disabled={busy || !text.trim()} onClick={() => void send()} aria-label={`Send to ${choice.name}`}><ArrowUpIcon /></Action>
        </div>}
      </>}
    </AnchoredPopover>
  )
}
