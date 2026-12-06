import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { descriptionRefusal, type ApexCreateResult } from "@mako/host/contracts/apexes"
import { errorMessage } from "@mako/host/contracts/error-message"
import { DescriptionField } from "@/components/apexes/description-field"
import { AREA_LABEL, sizingLine } from "@/lib/apex-sizing"
import { cn } from "@/lib/utils"
import { useAccountList } from "./account-list"
import { useWebClient } from "./client"
import { macProjects, places, placeKey, readStartMemory, startable, type Place, type StartProject } from "./places"
import { Sheet, SheetScroll } from "./sheet"
import { macCall, macWorktrees } from "./start"
import { webDefaultHarness } from "./labels"

type Mac = Extract<Place, { kind: "mac" }>

const PLACEHOLDER = "The iOS and Android apps: features, TestFlight builds and crash fixes.\nCovers: apps/mobile, the release lanes, App Store review.\nNot: the API (Backend), web (Web)."

/**
 * New Apex on the phone and in the browser: how big an Apex is, Name, What area does this own? and Folder, from the projects of the Mac it's made
 * on. No device field: an Apex reaches every device. It starts on the harness last started there; that changes later
 * through its chip. Making one runs no turn.
 */
export function NewApexSheet({ open, onDismiss }: { open: boolean; onDismiss: () => void }) {
  const client = useWebClient()
  const list = useAccountList((state) => state)
  const mac = useMemo(() => places(list, false).find((place): place is Mac => place.kind === "mac" && startable(place)), [list])
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [projects, setProjects] = useState<StartProject[] | undefined>(undefined)
  const [folder, setFolder] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const deviceId = mac?.deviceId
  useEffect(() => {
    if (!open || !deviceId) return
    let current = true
    macWorktrees(client.gateway, client.deviceId, deviceId).then(
      (worktrees) => current && setProjects(macProjects(list.rows, deviceId, worktrees)),
      () => current && setProjects(macProjects(list.rows, deviceId, undefined))
    )
    return () => { current = false }
  }, [open, deviceId, client, list.rows])
  // What the account lists of that Mac's projects until it answers; its worktrees, once it does, refine them.
  const listed = projects ?? (deviceId ? macProjects(list.rows, deviceId, undefined) : undefined)
  const remembered = mac ? readStartMemory().loadouts[placeKey(mac)] : undefined
  const sizing = useMemo(() => sizingLine(listed?.map((project) => project.name) ?? []), [listed])
  const chosen = folder ?? listed?.find((project) => project.id === remembered?.project)?.id ?? listed?.[0]?.id
  const refusal = description.trim() ? descriptionRefusal(description) : undefined
  const ready = Boolean(mac && name.trim() && chosen && !refusal && !busy)
  const make = async () => {
    if (!mac || !chosen || !ready) return
    setBusy(true)
    try {
      const made = await macCall<ApexCreateResult>(client.gateway, client.deviceId, mac.deviceId, "mako:apex-create", [{ name: name.trim(), ...(description.trim() && { description: description.trim() }), cwd: chosen, harness: remembered?.harness ?? webDefaultHarness(), ...(remembered?.model && { model: remembered.model }), clientKey: crypto.randomUUID() }])
      if ("refused" in made) return void toast.error(made.why)
      toast(`${made.name} is ready on ${mac.name}`, { description: "Write to it in its Thread when there's work for it." })
      setName("")
      setDescription("")
      onDismiss()
    } catch (error) {
      toast.error("The Apex wasn't made", { description: errorMessage({ error }) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet open={open} onDismiss={onDismiss} label="New Apex">
      <SheetScroll className="flex flex-col gap-5 px-5 pt-2 pb-[calc(env(safe-area-inset-bottom)+20px)]">
        <div className="flex flex-col gap-1">
          <h2 className="text-title font-semibold">New Apex</h2>
          <p data-new-apex-sizing className="text-label text-muted-foreground">{sizing.line}</p>
        </div>
        <label className="flex flex-col gap-1.5">
          <span className="text-label text-muted-foreground">Name</span>
          <input data-new-apex-name value={name} maxLength={60} placeholder={sizing.first} onChange={(event) => setName(event.target.value)} className="h-11 bg-raised px-3 text-ui text-foreground placeholder:text-faint focus:outline-none" />
        </label>
        <div className="flex flex-col gap-1.5">
          <span className="text-label text-muted-foreground">{AREA_LABEL}</span>
          <DescriptionField value={description} onChange={setDescription} placeholder={PLACEHOLDER} label={AREA_LABEL} />
          {refusal ? <p className="text-label text-caution">{refusal}</p> : null}
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-label text-muted-foreground">Folder{mac ? ` on ${mac.name}` : ""}</span>
          {!mac ? (
            <p className="text-label text-faint">Turn on a Mac to make an Apex there.</p>
          ) : listed === undefined ? (
            <p className="text-label text-faint">Asking {mac.name}…</p>
          ) : (
            <ul role="radiogroup" aria-label="Folder" className="flex flex-col">
              {listed.slice(0, 8).map((project) => (
                <li key={project.id}>
                  <button type="button" role="radio" aria-checked={project.id === chosen} onClick={() => setFolder(project.id)}
                    className={cn("web-row flex min-h-11 w-full items-center px-3 text-left text-ui", project.id === chosen ? "bg-raised text-foreground" : "text-muted-foreground")}>
                    <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="text-label text-faint">It can run its Fins on any of your devices. Where it runs, and what it runs on, can change later.</p>
        <button type="button" data-new-apex-make disabled={!ready} onClick={() => void make()} className="h-12 bg-foreground text-ui font-medium text-background disabled:opacity-40">
          {busy ? "Making it…" : "Make Apex"}
        </button>
      </SheetScroll>
    </Sheet>
  )
}
