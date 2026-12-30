import { useWebPreferences } from "./account-preferences"
import { useEffect, useMemo, useRef, useState } from "react"
import { loadWebApexes, useEveryWebApex, webRoute } from "./apexes"
import { ROUTE_MIN_WORDS } from "@mako/host/contracts/routing"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { ApexMark } from "@/components/ui/apex-mark"
import { CheckIcon, ChevronDownIcon, FolderIcon, ShieldAlertIcon, ShieldIcon, XIcon } from "lucide-react"
import { PlaceMark } from "@/components/ui/place-mark"
import { WindowBackdrop } from "@/components/ui/window-backdrop"
import { useBackground } from "@/state/appearance"
import { OceanScene } from "@/components/ui/ocean-scene"
import { Welcome } from "@/components/transcript/transcript"
import { modelByIdentity } from "@mako/sessions/settings"
import { startFailure } from "@mako/host/contracts/cloud-threads"
import { errorMessage } from "@mako/host/contracts/error-message"
import { cloudSwitchLabel } from "@mako/host/contracts/cloud-placement"
import type { LiveSessionMode, PromptAttachment } from "@mako/host/contracts/providers-acp"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { titleFromPrompt } from "@/state/acp-start"
import { accessTierInfo } from "@mako/host/contracts/access"
import { chooseAccess, macLadders, readAccessChoices, startAccess, startingModes, type AccessChoices, type AccessInEffect, type CarriedAccess, type Ladder } from "./access"
import { accountProjects, cloudHarnesses, typedRepository } from "./account"
import type { AddingTo } from "./threads"
import { useAccountList } from "./account-list"
import { useWebClient } from "./client"
import { webGitHubCloud } from "./github-cloud"
import { ConnectGitHub } from "@/components/github/connect-github"
import { Composer, type ComposerHandle } from "./composer"
import { newDraftKey } from "./drafts"
import { FilesGoing } from "./file-tiles"
import { filesTo, useSendsFiles } from "./files-client"
import { filesThere, heldFile, releaseFiles, sendFiles, type FilesTo } from "./held-files"
import { holdMessage } from "./held-messages"
import { WebHarnessIcon } from "./harness-icon"
import { addingWords, webHarnessLabel } from "./labels"
import { CLOUD_PLACE, defaultPlace, draftProject, orderedHarnesses, placeKey, places, readStartMemory, rememberStart, startable, type DevicePlace, type Place, type PlaceKey, type StartProject } from "./places"
import { placeLine } from "@mako/host/contracts/run-places"
import type { ThreadWorktrees } from "@mako/host/contracts/thread-worktrees"
import { DeviceProjects, projectLocations, projectRoot, sameSource, setUpChoice, setUpOf, projectName as folderName, type DeviceProject } from "./device-projects"
import { useWebPlaceFixes } from "./place-fixes"
import { Sheet, SheetScroll } from "./sheet"
import { DeviceSignIn } from "./device-sign-in"
import { WEB_HARNESSES } from "./labels"
import { addSession, checkStart, cloudCatalog, deviceCheckout, deviceProjectCheckout, macCatalog, macWorktrees, startTuning, startInCloud, startOnDevice, type Catalog, type CloudStep, type HostCalling, type OfferedHarness, type Owner, type Started } from "./start"

const CLOUD_ENTITLEMENT = "cloud"
const CLOUD_STEPS = { making: "Making its Thread…", preparing: "Starting a machine…", starting: "Starting the harness…" } satisfies Record<CloudStep, string>

/** A new Thread asked for in one project (a rail folder's +): where it runs and its folder, chosen to begin with. */
export interface StartIn {
  place: PlaceKey | undefined
  project: string
}

/** The sheet's chips' own sheets: one open at a time, over the composer. */
type Picking = "place" | "project" | "loadout" | "access" | undefined

/**
 * New shows the destination, any remembered project and the settings for the start. The
 * harness, model and access level can be changed in the bar below the field. A new tab uses the same sheet with
 * the Thread's place and project fixed.
 */
export function StartSheet({ open, onDismiss, onStarted, adding }: { open: boolean; onDismiss: () => void; onStarted: (started: Started, where: string) => void; adding?: AddingTo }) {
  return (
    <Sheet open={open} onDismiss={onDismiss} label={adding ? addingWords(adding) : "New thread"} className="web-start-sheet">
      {open ? <StartForm onStarted={onStarted} adding={adding} /> : null}
    </Sheet>
  )
}

/**
 * New on a tablet: the pane beside the list, as the desk's new Thread is (`DeskStart`): the opening screen's headline
 * over the engraving, and the composer at the pane's foot, which the keyboard lifts. Its bar keeps Close, a finger's
 * way out where the desk has Escape.
 */
export function StartPane({ onDismiss, onStarted, startIn }: { startIn?: StartIn; onDismiss: () => void; onStarted: (started: Started, where: string) => void }) {
  const painted = useBackground((state) => !!state.style)
  return (
    <section aria-label="New thread" className="web-start-pane flex min-h-0 flex-1 flex-col bg-surface">
      <header className="web-bar flex shrink-0 items-center gap-1 pr-1.5 pl-5">
        <h1 className="min-w-0 flex-1 truncate text-ui font-semibold">New thread</h1>
        <button type="button" aria-label="Close" onClick={onDismiss} className="web-icon-button">
          <XIcon className="size-[18px]" />
        </button>
      </header>
      <div className="agent-surface relative isolate flex min-h-0 flex-1 flex-col overflow-hidden">
        {painted ? <WindowBackdrop /> : <OceanScene />}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Welcome />
        </div>
        <StartForm startIn={startIn} onStarted={onStarted} />
      </div>
    </section>
  )
}

export function StartForm({ onStarted, adding: target, startIn, desk = false }: { onStarted: (started: Started, where: string) => void; adding?: AddingTo; startIn?: StartIn; desk?: boolean }) {
  // Pin the Session the sheet opened on. A move or a tab switch must never retarget its draft.
  const [adding] = useState(target)
  const client = useWebClient()
  const list = useAccountList((state) => state)
  const cloud = client.account.entitlements.includes(CLOUD_ENTITLEMENT)
  const memory = useMemo(() => readStartMemory(client.account.id), [client.account.id])
  const defaults = useWebPreferences((state) => state.values["models.defaults"])
  const all = useMemo(() => places(list, cloud), [list, cloud])
  const [chosenPlace, setChosenPlace] = useState<string | undefined>(() => {
    if (adding) return adding.row.runsOn.kind === "cloud" ? CLOUD_PLACE : adding.row.runsOn.deviceId
    if (startIn) return startIn.place
    const first = defaultPlace(all, memory.place)
    return first ? placeKey(first) : undefined
  })
  const place = all.find((each) => placeKey(each) === chosenPlace) ?? (adding?.row.runsOn.kind === "cloud" ? ({ kind: "cloud", key: CLOUD_PLACE, name: "Cloud", mark: "cloud" } as const) : undefined)
  const key = place ? placeKey(place) : undefined
  const remembered = key ? memory.loadouts[key] : undefined

  const [hosted, setHosted] = useState<StartProject[] | undefined>(undefined)
  const [account] = useState(client.account.id)
  const online = list.accountId === account && client.account.id === account && list.phase === "live" && !!place && startable(place)
  const routedDevice = place?.kind === "device" ? place.deviceId : undefined
  // An older owner's raw folder could be a worktree. Only use its answer for the same set of legacy rows.
  const legacy = !adding && online && routedDevice ? list.rows.filter((row) =>
    row.runsOn.kind === "device" && row.runsOn.deviceId === routedDevice && !row.project && row.folder && !row.move && row.state !== "moving") : []
  const lookupKey = legacy.length ? JSON.stringify([routedDevice, ...legacy.map((row) => [row.session, row.generation, row.folder])]) : undefined
  const [retry, setRetry] = useState(0)
  // A reconnect or retry asks again, even when exactly the same paths reappear.
  const lookup = useMemo(() => lookupKey ? { key: lookupKey, retry } : undefined, [lookupKey, retry])
  const [answer, setAnswer] = useState<{ lookup: NonNullable<typeof lookup>; trees?: ThreadWorktrees }>()
  const known = useMemo(() => routedDevice && answer?.trees && answer.lookup === lookup ? new Map([[routedDevice, answer.trees]]) : undefined, [routedDevice, answer, lookup])
  const [index] = useState(() => new DeviceProjects())
  const locations = useMemo(() => index.read(list.rows, known), [index, list.rows, known])
  const local = locations.filter((each) => each.device === key)
  const projects = place?.kind === "cloud" ? hosted : local
  const [catalog, setCatalog] = useState<Catalog | undefined>(undefined)
  // Each harness signed in on the device from here: its harnesses are read again.
  const [signedIn, setSignedIn] = useState(0)
  const [pickedProject, setPickedProject] = useState<string | null | undefined>(startIn && !startIn.place ? null : undefined)
  const [source, setSource] = useState<ListedSession>()
  const [picked, setPicked] = useState<{ harness: string; model: string | undefined } | undefined>(undefined)
  const [picking, setPicking] = useState<Picking>(undefined)
  // The chip a choice was opened from: wide, its choices grow from it.
  const [chip, setChip] = useState<HTMLElement | null>(null)
  // When the place sheet was opened: what its lines say "since" against.
  const [placesAt, setPlacesAt] = useState(0)
  const pick = (which: Exclude<Picking, undefined>) => (from: HTMLElement) => {
    setChip(from)
    setPicking(which)
    if (which === "place") setPlacesAt(Date.now())
  }
  const [status, setStatus] = useState<string | undefined>(undefined)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  // Files too large to go inside the first message are sent to the chosen computer as they're picked, and the start
  // waits for them. The cloud has no machine until its Thread is made: there they wait in this browser till it's up.
  useSendsFiles()
  const [going, setGoing] = useState<{ files: string[]; to: string; stop: AbortController }>()
  const runsOn = adding?.row.runsOn
  const addingOwner = useMemo((): Owner | undefined => (runsOn ? (runsOn.kind === "cloud" ? { kind: "cloud", threadId: runsOn.threadId } : { kind: "mac", deviceId: runsOn.deviceId }) : undefined), [runsOn])
  const filesGo = useMemo(() => filesTo(addingOwner ?? (routedDevice ? { kind: "mac", deviceId: routedDevice } : undefined)), [addingOwner, routedDevice])
  // A message one of the person's Apexes handles: offered to it before a new Thread starts (`webRoute`), once per message.
  const apexes = useEveryWebApex()
  const [routing, setRouting] = useState<Awaited<ReturnType<typeof webRoute>>>([])
  // Its words and files are back in the field meanwhile, so what the person answers sends them from there.
  const composer = useRef<ComposerHandle>(null)
  useEffect(() => {
    if (routedDevice) void loadWebApexes(client, routedDevice)
  }, [client, routedDevice])
  // The person's access choices, as the account keeps them; each harness's ladder, as a Mac of theirs declares it.
  const [choices, setChoices] = useState<AccessChoices | undefined>(undefined)
  const [ladders, setLadders] = useState<Record<string, Ladder> | undefined>(undefined)
  // A `+` starts on its Thread's harness and live mode; a level picked in its sheet is for this start alone, as the
  // desk's draft keeps it, never the account's choice for every new session.
  const live = useLiveMode(adding?.row.conversation)
  const [pickedHere, setPickedHere] = useState<CarriedAccess | undefined>(undefined)
  const carried: CarriedAccess | undefined = pickedHere ?? (adding ? { harness: adding.row.harness, ...(live && { mode: live.id, ...(live.access && { access: live.access }) }) } : undefined)

  useEffect(() => {
    let current = true
    readAccessChoices(client.gateway).then(
      (found) => current && setChoices(found),
      () => current && setChoices({})
    )
    return () => {
      current = false
    }
  }, [client])

  useEffect(() => {
    if (!lookup || !routedDevice) return
    let current = true
    void macWorktrees(client.gateway, client.deviceId, routedDevice).then(
      (trees) => current && setAnswer({ lookup, trees }),
      () => current && setAnswer({ lookup })
    )
    return () => { current = false }
  }, [client, lookup, routedDevice])

  // Live project updates don't restart the harness reads.
  const asked = useRef({ place, all, adding })
  useEffect(() => {
    asked.current = { place, all, adding }
  })
  useEffect(() => {
    const { place: at, all: every, adding: into } = asked.current
    if (!at || !online) return
    let current = true
    // The access ladders, from the device itself, else a Mac of the person's that can answer.
    const mac = at.kind === "device" ? at : every.find((each): each is DevicePlace => each.kind === "device" && each.family === "mac" && startable(each))
    if (mac)
      void macLadders(client.gateway, client.deviceId, mac.deviceId).then(
        (found) => current && setLadders(found),
        () => undefined
      )
    if (at.kind === "device") void macCatalog(client.gateway, client.deviceId, at.deviceId, into?.row.folder, (found) => current && setCatalog(found))
    else {
      // The cloud's harnesses, with the models the person's most recent Mac lists for each.
      let macs: Catalog | undefined
      let cloudHarnessList: string[] | undefined
      const tell = () => current && cloudHarnessList && setCatalog(cloudCatalog(cloudHarnessList, macs))
      void cloudHarnesses(client.gateway).then(
        (found) => {
          cloudHarnessList = found.length ? found : [...WEB_HARNESSES]
          tell()
        },
        (error) => current && setFailure(errorMessage({ error }))
      )
      if (mac)
        void macCatalog(client.gateway, client.deviceId, mac.deviceId, undefined, (found) => {
          macs = found
          tell()
        }).catch(() => undefined)
    }
    if (!into && at.kind === "cloud") {
      accountProjects(client.gateway).then(
        (found) => current && setHosted(found.map((each) => ({ id: each.url, name: each.name, usedAt: Date.parse(each.usedAt) }))),
        () => current && setHosted([])
      )
    }
    return () => {
      current = false
    }
  }, [key, client, signedIn, online])

  // Pin a remembered choice. A routed or changed destination never inherits one.
  const initial = startIn ? startIn.project : key === memory.place ? remembered?.project : undefined
  const selected = draftProject(projects, pickedProject, initial)
  if (!adding && online && pickedProject === undefined && selected) {
    setPickedProject(selected)
    setSource(local.find((each) => each.id === selected)?.source)
  }
  const stale = source && (!selected || !list.rows.some((row) => sameSource(source, row)) ||
    (!source.project && routedDevice && projectRoot(source, known?.get(routedDevice)) !== selected))
  const project = adding ? adding.row.folder : stale ? undefined : selected
  const offered = useMemo(() => (catalog ? orderedHarnesses(catalog, list.rows) : []), [catalog, list.rows])
  const usable = offered.filter((each) => each.available || each.pending)
  const preferred = picked
    ? offered.find((each) => each.harness === picked.harness)
    : usable.find((each) => each.harness === adding?.row.harness) ?? usable.find((each) => each.harness === remembered?.harness) ?? usable[0]
  const chosenHarness = preferred?.available ? preferred : undefined
  const harness = chosenHarness?.harness
  const resolved = chosenHarness && startTuning(chosenHarness, defaults?.[chosenHarness.harness], picked?.model, !picked && remembered?.harness === chosenHarness.harness ? remembered.model : undefined)
  const tuning = resolved?.settings
  const model = tuning?.model
  const listedModel = chosenHarness && modelByIdentity(chosenHarness.models, model)
  const modelLabel = listedModel?.label ?? model ?? "Default model"
  const issue = picked && catalog && !preferred?.pending && !chosenHarness
    ? `${webHarnessLabel(picked.harness)} isn't available here. Choose another harness or place.`
    : resolved?.issues[0]?.message
  const access = harness && choices ? startAccess(harness, carried, choices, ladders?.[harness]) : undefined
  const projectName = adding && project ? folderName(project) : (projects?.find((each) => each.id === project)?.name ?? setUpOf(project)?.name ?? (project ? typedRepository(project)?.url.split("/").slice(-2).join("/") : undefined))
  const problem = issue ?? failure ?? (stale ? "The checkout changed. Choose the project again." : undefined)
  const ready = online && !issue && project !== undefined && harness !== undefined && status === undefined

  const sendToApex = async (apex: (typeof routing)[number], text: string, attachments: PromptAttachment[], files: string[]): Promise<boolean> => {
    if (!apex.conversation) return false
    setRouting([])
    if (files.length && filesGo) {
      holdMessage({ id: crypto.randomUUID(), conversation: apex.conversation, owner: filesGo.owner, name: filesGo.name, text, files, how: { kind: "message" } })
      onStarted({ conversationId: apex.conversation, threadId: apex.thread }, apex.name)
      return true
    }
    setStatus(`Sending to ${apex.name}…`)
    try {
      const conversations = await client.conversations()
      checkStart(account, routedDevice, source)
      checkStart(account, routedDevice, apex.row)
      await conversations.call(apex.conversation, "mako:live-prompt", [apex.conversation, crypto.randomUUID(), text, attachments])
      setStatus(undefined)
      onStarted({ conversationId: apex.conversation, threadId: apex.thread }, apex.name)
      return true
    } catch (error) {
      setStatus(undefined)
      setFailure(error instanceof Error ? error.message : String(error))
      return false
    }
  }

  const begin = async (text: string, inside: PromptAttachment[], files: string[], asked: boolean): Promise<boolean> => {
    if (!ready || !place || !project || !harness) return false
    if (!text && !inside.length && !files.length) return false
    setFailure(undefined)
    setRouting([])
    const stop = new AbortController()
    /** The files as the first message names them, once they're all on its computer. */
    const carried = async (to: FilesTo | undefined): Promise<PromptAttachment[]> => {
      if (!files.length) return inside
      if (!to) throw new Error("Choose where the Thread runs before sending its files.")
      sendFiles(files, to)
      setGoing({ files, to: to.name, stop })
      try {
        const attachments = await filesThere(files, stop.signal)
        if (!text && !attachments.length) stop.abort()
        stop.signal.throwIfAborted()
        return attachments
      } finally {
        setGoing(undefined)
      }
    }
    try {
      checkStart(account, routedDevice, source)
      // No owner named: the Apex the Mac's router says handles it is offered first, with the second it may be.
      if (!adding && !asked && place.kind === "device" && text.trim().split(/\s+/).length >= ROUTE_MIN_WORDS) {
        setStatus("Starting…")
        const to = await webRoute(client, place.deviceId, text, project, apexes, source)
        setStatus(undefined)
        if (to.length) {
          setRouting(to)
          return false
        }
      }
      // Named from the message until its harness or Mako names it, as the desk's New does: not the Thread's own name.
      const message = { text, attachments: inside, title: titleFromPrompt(text || inside[0]?.name || heldFile(files[0] ?? "")?.name || "New thread"), placeholderTitle: true }
      let started: Started
      if (place.kind === "device" || adding) {
        setStatus("Sending its files…")
        message.attachments = await carried(filesGo)
      }
      if (adding) {
        setStatus(`Starting ${webHarnessLabel(harness)} ${adding.apex ? "in this Apex" : "beside this Thread"}…`)
        started = await addSession(client, adding.row, { harness, tuning, mode: access?.mode, message })
      } else if (place.kind === "device") {
        // A repository the device has no Thread in yet: its checkout found there, or cloned, first. A project another
        // device has: its own folder of it there, or its repositories cloned there whole.
        const setUp = source ? undefined : setUpOf(project)
        const repository = source || setUp ? undefined : typedRepository(project)
        if (!source && !repository && !setUp) throw new Error("Choose the project again before starting a Thread.")
        if (source && !source.project) {
          setStatus("Checking project folders…")
          const trees = await macWorktrees(client.gateway, client.deviceId, place.deviceId)
          if (projectRoot(source, trees) !== project) throw new Error("The checkout changed. Choose the project again.")
        }
        let folder = project
        if (repository) {
          setStatus(`Getting ${repository.url.split("/").slice(-2).join("/")} on ${place.name}…`)
          folder = await deviceCheckout(client.gateway, client.deviceId, place.deviceId, repository.url)
        }
        if (setUp) {
          setStatus(`Setting up ${setUp.name} on ${place.name}…`)
          folder = await deviceProjectCheckout(client.gateway, client.deviceId, setUp.device, setUp.folder, place.deviceId, place.name, setUp.identity)
        }
        const webSource = checkStart(account, place.deviceId, source)
        setStatus(`Starting on ${place.name}…`)
        started = await startOnDevice(client.gateway, client.deviceId, place.deviceId, { folder, webSource, harness, tuning, mode: access?.mode, message })
      } else {
        const repository = typedRepository(project)
        if (!repository) throw new Error("That isn't a GitHub repository: owner/repository")
        started = await startInCloud(client.gateway, client.deviceId, { repository, harness, tuning, mode: access?.mode, message, ...(files.length && { files: (owner) => carried(filesTo(owner)) }) }, (step) => setStatus(CLOUD_STEPS[step]))
      }
      // A saved default must disappear when cleared on another device, even after a start here.
      if (!adding) rememberStart(client.account.id, placeKey(place), { project, harness, model: resolved?.model.kind === "known" && resolved.model.source === "override" ? model : undefined })
      setStatus(undefined)
      onStarted(started, adding ? adding.where : place.kind === "cloud" ? "the cloud" : place.name)
      return true
    } catch (error) {
      setStatus(undefined)
      if (!stop.signal.aborted) setFailure(error instanceof Error ? error.message : String(error))
      return false
    }
  }

  // Where and how it runs, on the status line under the box as the desktop's new Thread says them: the place, its
  // project (both fixed when adding to a Thread) and the access level in words, full access in the caution hue.
  const choose = (next: string, folder?: string) => {
    if (status) return
    setRouting([])
    setFailure(undefined)
    if (next !== chosenPlace) {
      // Keep an explicit harness and model until the new catalog confirms they are available.
      setCatalog(undefined)
      setLadders(undefined)
      setPickedHere(undefined)
      setHosted(undefined)
      setChosenPlace(next)
    }
    if (folder || next !== chosenPlace) setSource(locations.find((each) => each.device === next && each.id === folder)?.source)
    if (folder) setPickedProject(folder)
    // An origin groups choices for display. It cannot choose a checkout on another device.
    else if (next !== chosenPlace) setPickedProject(null)
    setPicking(undefined)
  }
  const where = (
    <>
      <Chip label="Where it runs" disabled={Boolean(adding || status)} onClick={pick("place")} quiet>
        <PlaceMark place={place?.mark ?? "device"} className="size-3" />
        <span>{adding ? adding.where : place ? place.name : "Choose where"}</span>
      </Chip>
      <Chip label="Project" disabled={Boolean(adding || status)} onClick={pick("project")} quiet>
        <FolderIcon className="size-3" />
        {projectName ? <span>{projectName}</span> : projects === undefined && place && startable(place) ? <Skeleton className="h-3 w-12" /> : <span>Choose a project</span>}
      </Chip>
      <Chip label={access ? `Access: ${access.label}` : "Access"} disabled={!harness} onClick={pick("access")} quiet access={access?.tier ?? (access ? "default" : undefined)}>
        {access?.tier === "full" ? <ShieldAlertIcon className="size-3" /> : <ShieldIcon className="size-3" />}
        {access ? <span>{access.label}</span> : <Skeleton className="h-3 w-14" />}
      </Chip>
    </>
  )
  // With what, in the control row: the harness's mark, the model by name, as a Thread's composer reads it.
  const how = (
    <Chip label="Harness and model" onClick={pick("loadout")} shrinks>
      {preferred ? <WebHarnessIcon harness={preferred.harness} className="size-3.5" /> : null}
      {chosenHarness ? <span className="font-semibold text-foreground">{modelLabel}</span> : preferred?.pending || !catalog ? <Skeleton className="h-3 w-16" /> : <span>Choose a model</span>}
    </Chip>
  )

  return (
    <div className="web-start-form flex min-h-0 flex-col">
      <h2 className="sr-only">{adding ? addingWords(adding) : "New thread"}</h2>
      {going ? (
        <div className="web-start-line flex items-start gap-2" data-start-files>
          <FilesGoing ids={going.files} to={going.to} onRemove={(file) => releaseFiles([file])} />
          <button type="button" className="web-quiet-button web-unsent-action" onClick={() => going.stop.abort()}>
            Cancel
          </button>
        </div>
      ) : status ? (
        <p role="status" className="web-start-line flex items-center gap-2 text-label text-muted-foreground">
          <Spinner aria-hidden className="size-3.5" />
          {status}
        </p>
      ) : problem ? (
        <StartFailed message={problem} />
      ) : routing.length ? (
        <div data-web-route={routing.length === 1 ? "one" : "two"} className="web-start-line flex flex-wrap items-center gap-2 text-label text-muted-foreground">
          <ApexMark className="size-3.5" />
          <span className="min-w-0 flex-1">{routing.length === 1 ? `${routing[0]!.name} covers this.` : "Two of your Apexes cover this. Which one?"}</span>
          {routing.map((apex) => (
            <button key={apex.thread} type="button" data-web-route-to={apex.name} onClick={() => composer.current?.send((text, attachments, _id, files) => sendToApex(apex, text, attachments, files))} className="pressable flex h-9 items-center bg-foreground px-3 text-label text-background">
              Send to {apex.name}
            </button>
          ))}
          <button type="button" data-web-route-new onClick={() => composer.current?.send((text, attachments, _id, files) => begin(text, attachments, files, true))} className="pressable flex h-9 items-center px-3 text-label text-foreground">
            New Thread
          </button>
        </div>
      ) : null}
      <Composer offered={offered} ref={composer} autoFocus placeholder="Ask anything" tools={how} status={where} sendable={ready} onSend={(text, attachments, _id, files) => begin(text, attachments, files, false)} filesGo={filesGo} sendLabel="Start" desk={desk} draftKey={newDraftKey(client.account.id, adding ? `add:${adding.row.thread}` : "thread")} />
      <PlaceSheet anchor={chip} open={picking === "place"} onDismiss={() => setPicking(undefined)} all={all} chosen={chosenPlace} now={placesAt} onPick={choose} />
      <ProjectSheet anchor={chip} open={picking === "project"} onDismiss={() => setPicking(undefined)} place={place} all={all} live={list.phase === "live"} locations={locations} resolving={Boolean(lookup && answer?.lookup !== lookup)} retry={lookup && answer?.lookup === lookup && !answer.trees ? () => setRetry((count) => count + 1) : undefined} hosted={hosted} chosen={project} onPick={choose} />
      <AccessSheet
        anchor={chip}
        open={picking === "access"}
        onDismiss={() => setPicking(undefined)}
        harness={harness}
        ladder={harness ? ladders?.[harness] : undefined}
        access={access}
        onPick={async (mode) => {
          if (!harness) return
          if (adding) {
            setPickedHere({ harness, mode: mode.id, ...(mode.access && { access: mode.access }) })
            setPicking(undefined)
            return
          }
          const before = choices
          setChoices({ ...choices, [harness]: mode.access ? { mode: mode.id, access: mode.access } : { mode: mode.id } })
          setPicking(undefined)
          try {
            setChoices(await chooseAccess(client.gateway, harness, mode))
          } catch (error) {
            setChoices(before)
            setFailure(`Access wasn't changed: ${errorMessage({ error })}`)
          }
        }}
      />
      <LoadoutSheet
        anchor={chip}
        open={picking === "loadout"}
        onDismiss={() => setPicking(undefined)}
        offered={offered}
        harness={preferred?.harness}
        model={listedModel?.id}
        onPick={(nextHarness, nextModel) => {
          setPicked({ harness: nextHarness, model: nextModel })
          setPicking(undefined)
        }}
        signInOn={place?.kind === "device" ? { gateway: client.gateway, webDeviceId: client.deviceId, deviceId: place.deviceId, name: place.name, signedIn: () => setSignedIn((at) => at + 1) } : undefined}
      />
    </div>
  )
}

/** The mode a conversation runs in now, while it's the one on screen; undefined for any other or before it says. */
function useLiveMode(conversation: string | undefined): LiveSessionMode | undefined {
  return useAcp((state) => {
    const live = activeLiveAcp(state)
    if (!conversation || live?.key !== conversation) return undefined
    return live.session.modes?.find((mode) => mode.id === live.session.currentMode)
  })
}

/**
 * Why a start didn't go, in its own words; with the GitHub page that gives Mako's GitHub App access to the repository
 * beside them when that's what it lacks, as the turn-on card offers it, so the person can fix it and start again.
 */
function StartFailed({ message }: { message: string }) {
  const { said, install, connect } = startFailure(message)
  const client = useWebClient()
  const github = useMemo(() => webGitHubCloud(client.gateway, client.account.id), [client])
  return (
    <div role="alert" className="web-start-line flex items-start gap-3">
      <p className="min-w-0 flex-1 text-label text-pretty text-negative">{said}</p>
      {connect ? (
        <span className="shrink-0" data-start-fix="connect-github">
          <ConnectGitHub client={github} touch />
        </span>
      ) : install ? (
        <a href={install} target="_blank" rel="noopener noreferrer" className="web-button h-8 shrink-0 px-3 text-label" data-start-fix="give-access">
          Give access
        </a>
      ) : null}
    </div>
  )
}

/**
 * A choice in the composer. In the control row it ends in a chevron, as the desktop's model chip does; on the status
 * line (`quiet`) it is a fact in words with its glyph, as the desktop's place and access are.
 */
function Chip({ label, disabled, onClick, children, shrinks, quiet, access }: { label: string; disabled?: boolean; onClick: (chip: HTMLElement) => void; children: React.ReactNode; shrinks?: boolean; quiet?: boolean; access?: string }) {
  return (
    <button type="button" aria-label={label} disabled={disabled} onClick={(event) => onClick(event.currentTarget)} data-access={access} className={cn("web-chip", shrinks && "web-chip-shrinks")}>
      <span className="flex min-w-0 items-center gap-1.5 [&>span:last-child]:truncate">{children}</span>
      {disabled || quiet ? null : <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-50" />}
    </button>
  )
}

function Choice({ chosen, disabled, onClick, children, detail, place }: { chosen: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode; detail?: string; place?: string }) {
  return (
    <button type="button" aria-pressed={chosen} disabled={disabled} onClick={onClick} data-place-option={place} className="web-choice">
      <span className="flex min-w-0 flex-1 items-center gap-3">{children}</span>
      {detail ? <span className="shrink-0 text-label text-faint">{detail}</span> : null}
      <CheckIcon aria-hidden className={cn("size-4 shrink-0 text-foreground", !chosen && "invisible")} />
    </button>
  )
}

/**
 * Where it runs: the account's devices that run Threads and the cloud, as every client lists them (`placeList`), each
 * with its state under its name. One that can't take a Thread now is listed, its line saying why, and can't be chosen;
 * under it, what brings it back (`useWebPlaceFixes`): its action, else what to do on it. The devices are read again as it opens, so a machine that came back since the page did is offered.
 */
function PlaceSheet({ anchor, open, onDismiss, all, chosen, now, onPick }: { anchor: HTMLElement | null; open: boolean; onDismiss: () => void; all: Place[]; chosen: string | undefined; now: number; onPick: (place: string) => void }) {
  const client = useWebClient()
  const fixes = useWebPlaceFixes()
  useEffect(() => {
    if (open) void client.list.refreshDevices().catch(() => undefined)
  }, [open, client])
  return (
    <Sheet open={open} onDismiss={onDismiss} label="Where it runs" anchor={anchor}>
      <h3 className="web-sheet-title">Where it runs</h3>
      <SheetScroll className="flex flex-col px-2 pb-[calc(var(--safe-bottom,env(safe-area-inset-bottom))+12px)]">
        {all.length === 0 ? <p className="px-3 py-4 text-ui text-muted-foreground">No computer is signed in to this account yet, and the cloud isn't on for it.</p> : null}
        {all.map((place) => {
          const { line, fix, action } = place.kind === "cloud" ? { line: "On a machine of Mako's, in a clone of a GitHub repository", fix: undefined, action: undefined } : fixes(place, now)
          return (
            <div key={placeKey(place)} className="flex flex-col">
              <Choice chosen={chosen === placeKey(place)} disabled={!startable(place)} onClick={() => onPick(placeKey(place))} place={placeKey(place)}>
                <PlaceMark place={place.mark} className="size-[18px] shrink-0 self-start text-muted-foreground" />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{place.name}</span>
                  {line ? <span className="text-label text-faint">{line}</span> : null}
                  {fix ? <span data-place-fix={placeKey(place)} className="text-label text-muted-foreground">{fix}</span> : null}
                </span>
              </Choice>
              {action ? (
                <button type="button" data-place-action={placeKey(place)} onClick={action.run} className="pressable mb-1 ml-[42px] self-start px-2 py-1 text-label text-foreground hover:bg-fill-hover">
                  {action.label}
                </button>
              ) : null}
            </div>
          )
        })}
      </SheetScroll>
    </Sheet>
  )
}

function ProjectSheet({ anchor, open, onDismiss, place, all, live, locations, resolving, retry, hosted, chosen, onPick }: {
  anchor: HTMLElement | null
  open: boolean
  onDismiss: () => void
  place: Place | undefined
  all: Place[]
  live: boolean
  locations: readonly DeviceProject[]
  resolving: boolean
  retry?: () => void
  hosted?: StartProject[]
  chosen: string | undefined
  onPick: (place: string, project: string) => void
}) {
  const [typed, setTyped] = useState("")
  const repository = typed.trim() ? typedRepository(typed) : undefined
  const devices = new Map(all.flatMap((each) => each.kind === "device" ? [[each.deviceId, each] as const] : []))
  const groups = useMemo(() => projectLocations(locations, new Set(all.map(placeKey))), [locations, all])
  // The chosen device, when it's there to take a Thread: a project only another device has can be set up on it.
  const setUpHere = place?.kind === "device" && live && startable(place) ? place : undefined
  return (
    <Sheet open={open} onDismiss={onDismiss} label="Project" tall anchor={anchor}>
      <h3 className="web-sheet-title">Project</h3>
      <SheetScroll className="flex flex-col px-2 pb-[calc(var(--safe-bottom,env(safe-area-inset-bottom))+12px)]">
        {place?.kind === "cloud" && (hosted === undefined ? (
          <span className="mx-3 my-2 flex items-center gap-2 text-ui text-muted-foreground">
            <Spinner className="size-3.5" /> Reading cloud projects…
          </span>
        ) : hosted.map((each) => (
          <Choice key={each.id} chosen={chosen === each.id} onClick={() => onPick(place.key, each.id)} detail="Cloud">
            <PlaceMark place={place.mark} className="size-[18px] text-muted-foreground" />
            <span className="truncate">{each.name}</span>
          </Choice>
        )))}
        {!live && <p className="web-sheet-note">Reconnecting. You can browse projects while you wait.</p>}
        {resolving && <p className="web-sheet-note">Checking project folders…</p>}
        {retry && <button type="button" className="pressable h-10 text-ui" onClick={retry}>Try reading project folders again</button>}
        {!resolving && !retry && groups.length === 0 && place?.kind === "device" && live && <p className="web-sheet-note">No projects yet. Name a GitHub repository to clone on {place.name}.</p>}
        {groups.map((group) => (
          <div key={group[0]!.repository ?? group[0]!.device + group[0]!.id}>
            {group.length > 1 && <div className="mx-3 mt-2 truncate text-label font-medium text-muted-foreground">{group[0]!.repository?.split("/").slice(-2).join("/") ?? group[0]!.name}</div>}
            {group.map((each) => {
              const device = devices.get(each.device)!
              return (
                <Choice key={each.device + each.id} chosen={place?.key === each.device && chosen === each.id} disabled={!live || !startable(device)} onClick={() => onPick(each.device, each.id)} detail={startable(device) ? formatRelative(each.usedAt) : undefined}>
                  <PlaceMark place={device.mark} className="size-[18px] shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-col items-start">
                    <span className="max-w-full truncate">{each.name} · {device.name}</span>
                    <span className="max-w-full truncate text-label text-muted-foreground" title={each.id}>{each.id}</span>
                    {device.stop && <span className="text-label text-muted-foreground">{placeLine(device, Date.now())}</span>}
                  </span>
                </Choice>
              )
            })}
            {setUpHere && !group.some((each) => each.device === setUpHere.deviceId) && (
              <Choice chosen={place?.key === setUpHere.key && chosen === setUpChoice(group[0]!)} disabled={!live} onClick={() => onPick(setUpHere.key, setUpChoice(group[0]!))} detail={undefined}>
                <PlaceMark place={setUpHere.mark} className="size-[18px] shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-col items-start" data-set-up-on={setUpHere.deviceId}>
                  <span className="max-w-full truncate">Set up {group[0]!.name} on {setUpHere.name}</span>
                  <span className="max-w-full text-label text-muted-foreground">Uses its folder of this project, or clones it there</span>
                </span>
              </Choice>
            )}
          </div>
        ))}
        {place && live && startable(place) ? (
          <form
            className="flex gap-2 px-2 pt-3"
            onSubmit={(event) => {
              event.preventDefault()
              if (repository) onPick(place.key, repository.url)
            }}
          >
            <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="owner/repository" aria-label="Another GitHub repository" autoCapitalize="off" autoCorrect="off" spellCheck={false} inputMode="url" className={cn("web-field", typed.trim() && !repository && "ring-negative/60")} />
            <button type="submit" disabled={!repository} className="web-button shrink-0">
              Use
            </button>
          </form>
        ) : null}
      </SheetScroll>
    </Sheet>
  )
}

/** A device the sheet's harnesses are on, which signs a harness in at this client's ask (`DeviceSignIn`). */
type SignInOn = { gateway: HostCalling; webDeviceId: string; deviceId: string; name: string; signedIn: () => void }

function LoadoutSheet({ anchor, open, onDismiss, offered, harness, model, onPick, signInOn }: { anchor: HTMLElement | null; open: boolean; onDismiss: () => void; offered: OfferedHarness[]; harness: string | undefined; model: string | undefined; onPick: (harness: string, model: string | undefined) => void; signInOn?: SignInOn | undefined }) {
  // The harness whose models are shown: the chosen one until another is tapped, and again each time it opens.
  const [tapped, setTapped] = useState<string | undefined>(undefined)
  // The harness being signed in on the device from here, while its sign-in shows.
  const [signingIn, setSigningIn] = useState<string | undefined>(undefined)
  const shown = tapped ?? harness
  const current = offered.find((each) => each.harness === shown)
  // A harness the cloud can't take offers the nearest that it can, never a dead end; one installed on the device and
  // not signed in there is signed in there from here first.
  const instead = current && !current.available ? current.instead : undefined
  const signIn = current && !current.available && current.signIn && signInOn ? signInOn : undefined
  const close = () => {
    setTapped(undefined)
    setSigningIn(undefined)
    onDismiss()
  }
  const pick = (next: string, nextModel: string | undefined) => {
    setTapped(undefined)
    onPick(next, nextModel)
  }
  return (
    <Sheet open={open} onDismiss={close} label="Harness and model" tall anchor={anchor}>
      <h3 className="web-sheet-title">Harness and model</h3>
      <div className="web-scroll web-fade-x flex shrink-0 gap-1.5 overflow-x-auto px-4 pb-3" role="tablist" aria-label="Harness">
        {offered.map((each) => (
          <button key={each.harness} type="button" role="tab" aria-selected={each.harness === shown} disabled={!each.available && !each.pending && !each.instead && !(each.signIn && signInOn)} onClick={() => (each.models.length || !each.available ? setTapped(each.harness) : pick(each.harness, undefined))} className="web-chip web-chip-tab">
            <WebHarnessIcon harness={each.harness} className="size-4" />
            {webHarnessLabel(each.harness)}
          </button>
        ))}
      </div>
      <SheetScroll className="flex flex-col px-2 pb-[calc(var(--safe-bottom,env(safe-area-inset-bottom))+12px)]">
        {current && !current.available && signingIn !== current.harness ? <p className="px-3 py-2 text-ui text-muted-foreground">{current.pending ? "Still checking this harness there…" : (current.error ?? "Not signed in there.")}</p> : null}
        {current && signIn && signingIn === current.harness ? (
          <DeviceSignIn
            gateway={signIn.gateway}
            webDeviceId={signIn.webDeviceId}
            deviceId={signIn.deviceId}
            name={signIn.name}
            harness={current.harness}
            onDone={() => {
              setSigningIn(undefined)
              signIn.signedIn()
            }}
            onDismiss={() => setSigningIn(undefined)}
          />
        ) : current && signIn ? (
          <Choice chosen={false} onClick={() => setSigningIn(current.harness)}>
            <span className="truncate" data-device-sign-in-offer={current.harness}>
              Sign in on {signIn.name}
            </span>
          </Choice>
        ) : null}
        {instead ? (
          <Choice chosen={false} onClick={() => pick(instead, undefined)}>
            <span className="truncate">{cloudSwitchLabel(webHarnessLabel(instead))}</span>
          </Choice>
        ) : null}
        {current?.available
          ? current.models.map((each) => (
              <Choice key={each.id} chosen={current.harness === harness && model === each.id} onClick={() => pick(current.harness, each.id)} detail={each.id === current.defaultModel ? "Default" : undefined}>
                <span className="truncate">{each.label}</span>
              </Choice>
            ))
          : null}
        {current?.available && current.models.length === 0 ? (
          <Choice chosen={current.harness === harness} onClick={() => pick(current.harness, undefined)}>
            <span className="truncate">Its default model</span>
          </Choice>
        ) : null}
      </SheetScroll>
    </Sheet>
  )
}

/**
 * The access a new session of the chosen harness runs with, as its ladder lists it: a pick is the person's choice for
 * that harness on every device, the desk's composer included. Without a Mac to list the ladder, it says what's in
 * effect and where to change it.
 */
function AccessSheet({ anchor, open, onDismiss, harness, ladder, access, onPick }: { anchor: HTMLElement | null; open: boolean; onDismiss: () => void; harness: string | undefined; ladder: Ladder | undefined; access: AccessInEffect | undefined; onPick: (mode: Ladder["modes"][number]) => void }) {
  const name = harness ? webHarnessLabel(harness) : "this harness"
  return (
    <Sheet open={open} onDismiss={onDismiss} label="Access" anchor={anchor}>
      <h3 className="web-sheet-title pb-0">Access</h3>
      <p className="web-sheet-note">Every new {name} session starts with it, on any of your devices.</p>
      <SheetScroll className="flex flex-col px-2 pb-[calc(var(--safe-bottom,env(safe-area-inset-bottom))+12px)]">
        {ladder ? (
          startingModes(ladder.modes).map((mode) => (
            <Choice key={mode.id} chosen={access?.mode === mode.id} onClick={() => onPick(mode)} detail={mode.access && mode.name !== accessTierInfo(mode.access).label ? mode.name : undefined}>
              {mode.access === "full" ? <ShieldAlertIcon className="size-[18px] shrink-0 text-caution" /> : <ShieldIcon className="size-[18px] shrink-0 text-muted-foreground" />}
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{mode.access ? accessTierInfo(mode.access).label : mode.name}</span>
                {mode.access ? <span className="truncate text-label text-faint">{accessTierInfo(mode.access).summary}</span> : null}
              </span>
            </Choice>
          ))
        ) : (
          <p className="px-3 py-2 text-ui text-muted-foreground">
            {access ? `${access.label} now. ` : ""}To change it here, turn on one of your Macs with Mako: it lists what {name} offers.
          </p>
        )}
      </SheetScroll>
    </Sheet>
  )
}
