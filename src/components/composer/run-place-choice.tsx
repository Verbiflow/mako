import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import type { CarriedFilesView } from "@mako/host/contracts/cloud-carried-files"
import { ArrowRightLeftIcon, CloudDownloadIcon, CloudIcon, CloudUploadIcon, LaptopIcon, ServerIcon, TriangleAlertIcon } from "lucide-react"
import { pathInside, worktreeAt } from "@mako/host/contracts/worktree-paths"
import { openSettings } from "@/lib/open-settings"
import { readMoveSetup, variableSummary, type MoveSetup } from "@/state/move-setup"
import { Spinner } from "@/components/ui/spinner"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { conversationRoster, conversationWork } from "@/state/acp-state"
import { childStateOf, rosterChildren } from "@mako/host/contracts/children"
import { Action } from "@/components/ui/kit"
import { cn } from "@/lib/utils"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { cloudAccount, cloudAccountStore, useCloudAccount } from "@/state/cloud-account"
import { decideCarriedFiles, readCarriedFiles, useCarriedFiles } from "@/state/carried-files"
import { carriedFilesToAsk, carriedQuestionWords } from "@/lib/carried-files-words"
import { bringBack, checkHarnesses, CLOUD_WHERE, moveToCloud, treeKept, useCloudMoves, type MoveTo } from "@/state/cloud-moves"
import { PlaceMark } from "@/components/ui/place-mark"
import { runPlace } from "@mako/host/contracts/account-devices"
import { CodePiece } from "@/components/ui/code-piece"
import { cloudMachineCode, threadMovePlacesCode } from "@/desk/pieces"
import { cloudStartCode } from "@/desk/pieces"
import { shallowEqual } from "@/state/store"
import { useRunPlace } from "@/state/run-place"
import { useSession } from "@/state/session"
import { useOnScreen } from "@/state/thread-sessions"
import { useWorktrees } from "@/state/worktrees"
import { localWords } from "@mako/protocol/computer-words"
import { cloudSwitchLabel } from "@mako/host/contracts/cloud-placement"
import { harnessLabel } from "@/lib/harness-label"
import { setComposerHarness } from "@/state/thread-tuning"
import type { TreePlace } from "@mako/protocol/moves"

const triggerClass = "pressable flex h-7 min-w-0 items-center gap-1.5 px-2 text-ui text-faint hover:bg-fill-hover hover:text-foreground aria-pressed:text-foreground"

/**
 * The composer's place. For a new Thread in a Git project of a signed-in account with somewhere else to run it (the
 * cloud, or another of its devices), the place picker (`NewThreadPicker`): this Mac, the account's other devices and
 * the cloud. For an open Thread, where it runs, and the way to move it.
 */
export function RunPlaceChoice() {
  const here = useOnScreen()
  const folder = useSession((state) => (state.git?.root ? state.meta?.cwd ?? "" : ""))
  const signedIn = useCloudAccount((state) => state.account?.state.status === "signed-in")
  const invited = useCloudAccount((state) => state.account?.state.status === "signed-in" && state.account.state.account.entitlements.includes("cloud"))
  // The account's other devices that run Threads: each a place a new Thread can start.
  const elsewhere = useCloudAccount((state) => (state.devices?.list ?? []).some((device) => device.id !== state.devices?.current && (device.kind === "desktop" || device.kind === "runtime")))
  const listed = useCloudAccount((state) => state.devices !== undefined)
  // On another of the account's devices: its kind and name, as one line so the chip wakes only when either changes.
  const device = useAcp((state) => {
    const active = activeLiveAcp(state)
    return active?.elsewhere && active.elsewhere !== CLOUD_WHERE ? `${active.elsewhereKind ?? ""}\n${active.elsewhere}` : undefined
  })
  const project = useRunPlace(place => place.project)
  const listedOnly = project && (!project.local || !folder && project.devices.length > 0)
  const composing = !here.thread && !here.draft && !here.cwd && Boolean(folder)
  // The account's devices, read once a new Thread's composer shows: what the picker lists besides this Mac and the cloud.
  useEffect(() => {
    if (composing && signedIn && !listed) void cloudAccount.loadDevices()
  }, [composing, signedIn, listed])
  if (here.elsewhere && device !== undefined) return <DeviceRunPlace kind={device.slice(0, device.indexOf("\n")) || undefined} name={device.slice(device.indexOf("\n") + 1)} cloud={invited} />
  if (here.thread && invited) return <ThreadRunPlace thread={here.thread} />
  if (listedOnly && !here.thread && !here.draft && !here.cwd) return <NewThreadChoice cloud={false} />
  if (!composing || !signedIn || !(invited || elsewhere || project?.devices.length)) return null
  return <NewThreadChoice folder={folder} cloud={invited} />
}

/**
 * Where a new Thread in `folder` starts: the place picker, and with the cloud what a cloud start of it starts from and
 * leaves here, which are their own code (`cloudStartCode`), read as the choice first shows. Until it's here the chip
 * says this Mac, where a start goes until the person picks.
 */
function NewThreadChoice({ folder, cloud }: { folder?: string; cloud: boolean }) {
  const code = cloudStartCode.use()
  if (code) return <code.NewThreadRunPlace folder={folder} cloud={cloud} />
  void cloudStartCode.read().catch(() => undefined)
  if (!folder) return null
  return (
    <span data-run-place="local" title={localWords("Runs on this Mac")} className="flex h-7 min-w-0 items-center gap-1.5 px-2 text-ui text-faint">
      <PlaceMark place="device" />
      <span data-collapse="1" className="truncate">
        {localWords("This Mac")}
      </span>
    </span>
  )
}


/**
 * A Thread's place popover, opened once what it lists above the cloud's row is here: the account's devices and the
 * places' code, both read as the chip shows (`usePlacesRead`), so it's almost always at once. Rows that came after it
 * opened grew it above the cloud's row, which the popover then moved back a frame later, and a press in that frame
 * landed on a device's row instead: moves-ui moved its Thread to build-box (2026-12-08). `opened` runs as it opens.
 */
function useOpenWithPlaces(): [boolean, (next: boolean, opened?: () => void) => void] {
  const [open, setOpenState] = useState(false)
  const wanted = useRef(false)
  usePlacesRead()
  const setOpen = useCallback((next: boolean, opened?: () => void) => {
    wanted.current = next
    if (!next) return setOpenState(false)
    const show = () => {
      if (!wanted.current) return
      opened?.()
      setOpenState(true)
    }
    if (placesRead()) show()
    else void readPlaces().then(show)
  }, [])
  return [open, setOpen]
}

/** Signed in, the account's devices are listed and the places' code is here: a place popover draws its rows whole. */
function placesRead(): boolean {
  const { account, devices } = cloudAccountStore.get()
  return threadMovePlacesCode.here() && (account?.state.status !== "signed-in" || devices !== undefined)
}

/** Reads what `placesRead` waits for; a failure is the popover's own to say, as it opens. */
async function readPlaces(): Promise<void> {
  const { account, devices } = cloudAccountStore.get()
  await Promise.all([
    threadMovePlacesCode.read().catch(() => undefined),
    account?.state.status === "signed-in" && devices === undefined ? cloudAccount.loadDevices() : undefined,
  ])
}

/** The account's devices and the places' code, read as a Thread's place chip shows, so its popover opens with them. */
function usePlacesRead(): void {
  const signedIn = useCloudAccount((state) => state.account?.state.status === "signed-in")
  useEffect(() => {
    if (!placesRead()) void readPlaces()
  }, [signedIn])
}

/**
 * Where an open Thread runs when that's another of the account's devices: its name under its kind's glyph, a server
 * for a machine of the person's own and a laptop for a Mac, and every place it can go from there: this Mac, the
 * account's other devices and the cloud. The device that runs it moves it (`mako:thread-move`, asked of it through the
 * account), straight to where it's sent, never through this Mac; each device's row is weighed by it first.
 */
function DeviceRunPlace({ name, kind, cloud }: { name: string; kind: string | undefined; cloud: boolean }) {
  const key = useAcp((state) => activeLiveAcp(state)?.key)
  const running = useAcp((state) => {
    const active = activeLiveAcp(state)
    return !active?.copy && active?.session.status === "running"
  })
  const moveStep = useCloudMoves((state) => (key ? state.moving[key]?.step.kind : undefined))
  const [open, setOpen] = useOpenWithPlaces()
  const [now, setNow] = useState(() => Date.now())
  if (!key) return null
  const moving = moveStep !== undefined
  const runsOn = `Runs on ${name}`
  const go = (to?: MoveTo) => {
    setOpen(false)
    void moveToCloud(key, running && to !== undefined, to)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next, () => setNow(Date.now()))
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" data-run-place="device" disabled={moving} aria-label={moving ? "Moving" : `${runsOn}. Move it`} title={runsOn} className={triggerClass}>
          {moving ? <Spinner className="size-3 shrink-0" /> : <PlaceMark place={runPlace(false, kind)} />}
          <span data-collapse="1" className="truncate">
            {moving ? "Moving…" : name}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="w-80 p-1" data-place-picker>
        <p className="px-2 py-1.5 text-label text-faint">{running ? "Moving to another device pauses this turn and resumes it there." : "Where this thread runs"}</p>
        <CodePiece code={threadMovePlacesCode} what="Its places">
          {({ ThreadMovePlaces }) => <ThreadMovePlaces conversation={key} open={open} now={now} owner={name} cloud={cloud ? `It goes from ${name} straight to a cloud machine, with its worktree and every session, between turns.` : undefined} onMove={go} />}
        </CodePiece>
      </PopoverContent>
    </Popover>
  )
}

/**
 * Where an open Thread runs, and the way to move it: a Thread on this Mac moves to the cloud, all of its sessions,
 * from its own worktree; one in the project folder goes onto its own branch first, in the same move, taking only its
 * own changes, which waits for its turn to end. A Thread in the cloud comes back the same way.
 */
function ThreadRunPlace({ thread }: { thread: string }) {
  const live = useAcp((state) => {
    const active = activeLiveAcp(state)
    return active ? { key: active.key, cwd: active.cwd, harness: active.session.harness, elsewhere: Boolean(active.elsewhere), placedOn: active.placedOn, via: active.via, running: active.session.status === "running", background: conversationWork(state, active) !== null, started: Boolean(active.session.nativeId) } : null
  }, shallowEqual)
  // Its place in a tree of agents, as this window holds it (`TreePlace`): how each Fin its Thread leads stands, by its
  // roster, and the Apex it's filed under, if it's a Fin. Each a line, so the chip wakes only when one of them changes.
  const finKinds = useAcp((state) => {
    const active = activeLiveAcp(state)
    return active ? rosterChildren(conversationRoster(state, active)).map((fin) => childStateOf(fin).kind).join(" ") : ""
  })
  const apex = useAcp((state) => {
    const active = activeLiveAcp(state)
    if (!active?.parent) return undefined
    const led = Object.values(state.conversations).find((each) => each.kind === "live" && each.threadId === active.parent?.thread)
    return (led?.kind === "live" && (led.threadTitle ?? led.title)) || ""
  })
  const worktree = useWorktrees((state) => {
    const own = worktreeAt(state.worktrees, live?.cwd)?.worktree
    return own?.thread === thread ? own.path : undefined
  })
  const outbound = useCloudMoves((state) => (live ? state.moving[live.key] : undefined))
  const moving = outbound !== undefined
  const unconfirmed = outbound?.step.kind === "unsettled"
  const movingLabel = outbound?.to?.name ? `Moving to ${outbound.to.name}` : "Moving to the cloud"
  const returning = useCloudMoves((state) => (live ? Boolean(state.returning[live.key]) : false))
  const check = useCloudMoves((state) => (live ? state.harnesses[live.key] : undefined))
  const [open, setOpen] = useOpenWithPlaces()
  const [now, setNow] = useState(() => Date.now())
  /** The carried-files question, asked before the move it was asked for. */
  const [asking, setAsking] = useState(false)
  const scope = useCloudAccount((state) => {
    const current = state.account?.state
    return current?.status === "signed-in" ? `${current.account.id}/${current.device.id}/${current.connection}` : undefined
  })
  const online = useCloudAccount((state) => state.account?.state.status === "signed-in" && state.account.state.connection === "connected")
  const folder = worktree ?? live?.cwd
  const harness = live?.harness
  const request = JSON.stringify([scope, folder, thread, harness, now])
  const [checked, setChecked] = useState<{ request: string; reading: MoveSetup; carried?: CarriedFilesView }>()
  const setup = checked?.request === request ? checked : undefined
  useEffect(() => {
    if (!open || !scope || !folder || !harness || live?.elsewhere) return
    let current = true
    void Promise.all([readMoveSetup(folder, thread, harness, online), worktree ? readCarriedFiles(worktree) : undefined]).then(([reading, carried]) => {
      if (current) setChecked({ request, reading, carried })
    })
    return () => { current = false }
  }, [open, scope, folder, thread, harness, live?.elsewhere, worktree, request, online])
  const carried = setup?.carried
  const [selected, setSelected] = useState<string[]>([])
  const carriedBusy = useCarriedFiles((state) => (worktree ? state.busy[worktree] : undefined))
  // A cloud Thread's machine is read as its chip draws, its code with it, so the popover opens with its lines in place.
  // Read only as it opened, they arrived under the person's pointer: the popover opens upward, and each line that came
  // moved the way back above it (test-thread-move-ui's "Bring back anyway" missed, 2026-12-03). Opening reads it again.
  const cloudKey = live?.elsewhere && !live.placedOn ? live.key : undefined
  const cloudFolder = cloudKey ? live?.cwd : undefined
  useEffect(() => {
    if (cloudKey === undefined || cloudFolder === undefined) return
    void cloudMachineCode.read().catch(() => undefined)
    void import("@/state/cloud-machine-controls").then(({ readMachine, readMachineSetup }) => Promise.all([readMachine(cloudKey), readMachineSetup(cloudFolder)])).catch(() => undefined)
  }, [cloudKey, cloudFolder])
  if (!live) return null
  if (live.elsewhere) {
    const back = () => {
      setOpen(false)
      void bringBack(live.key)
    }
    // On one of the person's own machines, it's named as that machine, never as the cloud.
    const machine = live.placedOn
    const why = live.running
      ? "Threads come back between turns: wait for this turn to end, or stop it."
      : machine
        ? localWords(`What it did on ${machine} comes into its worktree here, and every session picks up on this Mac. Its place on ${machine} is cleared.`)
        : localWords("What it did in the cloud comes into its worktree here, and every session picks up on this Mac. The cloud machine ends.")
    // A Thread the public run API started says the key that started it, beside its place.
    const via = live.via ? `via ${live.via}` : undefined
    const runsOn = `${machine ? `Runs on ${machine}` : "Runs on a cloud machine"}${via ? `, ${via}` : ""}`
    return (
      <Popover open={open} onOpenChange={(next) => setOpen(next)}>
        <PopoverTrigger asChild>
          <button type="button" data-run-place={machine ? "machine" : "cloud"} disabled={returning} aria-label={returning ? localWords("Coming back to this Mac") : localWords(`${runsOn}. Bring it back to this Mac`)} title={returning ? localWords("Coming back to this Mac") : machine ? runsOn : `Runs on a cloud machine, at the same folder${via ? `, ${via}` : ""}`} className={cn(triggerClass, "text-foreground")}>
            {returning ? <Spinner className="size-3 shrink-0" /> : machine ? <ServerIcon className="size-3 shrink-0" /> : <CloudIcon className="size-3 shrink-0" />}
            <span data-collapse="1" className="truncate">
              {returning ? "Coming back…" : (machine ?? "Cloud")}
            </span>
            {via && !returning ? (
              <span data-run-via data-collapse="2" className="truncate text-faint">
                {via}
              </span>
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" sideOffset={8} className={cn("p-1", machine ? "w-80" : "w-96")}>
          <p className="px-2 py-1.5 text-label text-faint">Where this thread runs</p>
          <OfferRow data={{ "data-thread-return-offer": true }} icon={<CloudDownloadIcon className="mt-0.5 size-3 shrink-0" />} title={localWords("Bring back to this Mac")} detail={why} disabled={live.running} onClick={back} />
          {machine ? null : <CodePiece code={cloudMachineCode} what="Its machine">{({ CloudMachineSection }) => <CloudMachineSection conversation={live.key} folder={live.cwd} />}</CodePiece>}
        </PopoverContent>
      </Popover>
    )
  }
  const inWorktree = worktree !== undefined && pathInside(worktree, live.cwd)
  // Only the host knows which open Fins can report to a moved parent.
  const place: TreePlace = { fins: finKinds.split(" ").filter(Boolean).map((kind) => ({ state: { kind } })), ...apex !== undefined && { apex: { ...apex && { title: apex } } } }
  const kept = treeKept(place, check)
  // A Session on a harness a cloud machine doesn't run keeps the Thread here (`HarnessDefinition.cloud`): said in place
  // of the offer, with the switch to the nearest harness that runs there, taken by the next message.
  const harnessKept = check?.kind === "harness" ? check : undefined
  const instead = harnessKept?.instead
  // Never its harnesses' versions: a Session the destination's build can't read goes on there from Mako's transcript.
  const blocked = kept ?? harnessKept?.refusal ?? (!live.started
    ? "Send a first message before it moves."
    : !inWorktree && (live.running || live.background)
      ? localWords("It works in the project folder, so it goes onto its own branch first, once this turn ends. Move it then; the project folder stays on this Mac.")
      : undefined)
  // At work, it's handed off: its turn pauses, goes along, and continues in the cloud; what it left running in the
  // background stops, and the agent is told there what stopped.
  const handOff = live.running || live.background
  const local = !kept && check?.kind === "moves" && inWorktree && place.fins?.some((fin) => fin.state.kind !== "ended") ? check.local : undefined
  const taking = selected.length > 0
  const quote = check?.kind === "moves" ? check.cloudFins : undefined
  const changed = selected.some((id) => !local?.some((fin) => fin.child === id))
  const machines = selected.length + 1
  const group = taking && quote && quote.available >= machines && !changed ? { cloud: true as const, withFins: selected, centsPerHour: quote.centsPerHour } : undefined
  const move = () => {
    if (taking && !group) return
    setOpen(false)
    setAsking(false)
    void moveToCloud(live.key, handOff, undefined, group)
  }
  // The project's files Git leaves out go too once the person says so, asked here the first time, once per project.
  const unasked = carriedFilesToAsk(carried)
  const start = () => {
    if (unasked) setAsking(true)
    else move()
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setAsking(false)
        setSelected([])
        setOpen(next, () => {
          setNow(Date.now())
          if (live.started) void checkHarnesses(live.key)
          void cloudAccount.loadDevices()
        })
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" data-run-place="local" disabled={moving} aria-label={unconfirmed ? "Move not confirmed. Check its status above the composer." : moving ? movingLabel : localWords("Runs on this Mac. Move it to the cloud")} title={unconfirmed ? "Move not confirmed" : moving ? movingLabel : localWords("Runs on this Mac")} className={triggerClass}>
          {unconfirmed ? <TriangleAlertIcon className="size-3 shrink-0 text-caution" /> : moving ? <Spinner className="size-3 shrink-0" /> : <LaptopIcon className="size-3 shrink-0" />}
          <span data-collapse="1" className="truncate">
            {unconfirmed ? "Move not confirmed" : moving ? "Moving…" : "Local"}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="max-h-[var(--radix-popover-content-available-height)] w-80 overflow-y-auto p-1">
        {asking && unasked ? (
          <CarriedFilesQuestion view={unasked} busy={carriedBusy} onAnswer={async (allowed) => {
            if (await decideCarriedFiles(unasked.project, allowed)) move()
          }} />
        ) : (
        <>
        <p className="px-2 py-1.5 text-label text-faint">Where this thread runs</p>
        {!kept && check?.kind === "moves" && check.fins && place.fins?.some((fin) => fin.state.kind !== "ended") ? (
          <div className="px-2 pb-1.5 text-label text-muted-foreground" data-fin-move>
            <p>{taking ? "Selected Fins move after the Thread. Keep this device online until each move is confirmed. Unselected Fins stay where they are." :
              check.fins === 1 ? "Your Fin keeps running where it is. Keep its device online for reports." : `Your ${check.fins} Fins keep running where they are. Keep their devices online for reports.`}</p>
            {local?.length ? (
              <fieldset className="mt-2">
                <legend className="text-foreground">Move these worktrees with the Thread</legend>
                {local.map(({ child, name }) => (
                  <label className="flex cursor-pointer items-center gap-2 py-1" key={child}>
                    <input type="checkbox" data-move-fin={child} checked={selected.includes(child)}
                      onChange={(event) => setSelected(event.target.checked ? [...selected, child] : selected.filter((id) => id !== child))} />
                    <span className="truncate">{name}</span>
                  </label>
                ))}
              </fieldset>
            ) : null}
          </div>
        ) : null}
        {/* The devices first: the popover opens upward, so the list they load into grows above the cloud's row, never
            moving it under the pointer. */}
        <CodePiece code={threadMovePlacesCode} what="Its places">
          {({ ThreadMovePlaces }) => (
            <ThreadMovePlaces
              conversation={live.key}
              open={open}
              now={now}
              setup={setup?.reading}
              blocked={changed ? "The Fin list changed. Close this menu and choose again." : blocked}
              onMove={(to) => {
                if (changed || (taking && !to)) return
                setOpen(false)
                void moveToCloud(live.key, handOff, taking && to ? { ...to, withFins: selected } : to)
              }}
            />
          )}
        </CodePiece>
        <OfferRow
          data={{ "data-thread-move-offer": true, "data-thread-handoff": handOff || undefined, "data-thread-move-kept": kept !== undefined || undefined }}
          icon={<CloudUploadIcon className="mt-0.5 size-3 shrink-0" />}
          title={handOff && !kept ? "Hand off to the cloud" : "Move to the cloud"}
          detail={blocked ?? (taking ? changed ? "The Fin list changed. Close this menu and choose again."
            : group ? `${machines} cloud machines cost up to ${(machines * group.centsPerHour / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })} per hour while running. Each uses a slot on your plan.`
            : quote ? `Only ${quote.available} cloud slots are available. Select fewer Fins or move just the Thread.`
            : "Cloud group moves are unavailable. Clear the selection to move just the Thread." :
            (check?.kind === "moves" && check.fins && place.fins?.some((fin) => fin.state.kind !== "ended")
              ? localWords("The Thread and its worktree move to the cloud. Fin reports follow the Thread. Wait for confirmation before closing this Mac.")
              : !inWorktree
              ? localWords("It goes onto its own branch first, taking only its own changes; the project folder keeps yours. Then its worktree and every session go to a cloud machine, at the same folder. Wait for confirmation before closing this Mac.")
              : live.running
              ? localWords("The turn pauses after setup. It goes on there automatically. Keep this Mac awake until the move is confirmed.")
              : handOff
              ? localWords("What it left running in the background stops, and its worktree and every session go to a cloud machine at the same folder, where it's told what stopped. Wait for confirmation before closing this Mac.")
              : localWords("Its worktree and every session go to a cloud machine, at the same folder, and pick up where they left off. Wait for confirmation before closing this Mac.")))}
          disabled={blocked !== undefined || !setup || (taking && !group)}
          onClick={start}
        />
        {!blocked && <SetupLine setup={setup?.reading} harness={harnessLabel(live.harness)} />}
        {instead ? (
          <OfferRow
            data={{ "data-thread-move-switch": true }}
            icon={<ArrowRightLeftIcon className="mt-0.5 size-3 shrink-0" />}
            title={cloudSwitchLabel(harnessLabel(instead))}
            detail={`Your next message here goes on on ${harnessLabel(instead)}, which runs in the cloud. Then it can move.`}
            onClick={() => {
              setOpen(false)
              setComposerHarness(instead)
            }}
          />
        ) : null}
        </>
        )}
      </PopoverContent>
    </Popover>
  )
}

function SetupLine({ setup, harness }: { setup: MoveSetup | undefined; harness: string }) {
  const login = setup?.signIn
  const words = login === "reconnect" ? `Reconnect ${harness}` : login === "expired" ? `Check expired ${harness} sign-in` : login === "local" ? "Sign-in sharing off" : login === "configured" ? `${harness} sign-in saved` : `${harness} sign-in unverified`
  return (
    <div data-move-setup className="px-2 py-1.5 text-label text-faint">
      {setup ? <>{variableSummary(setup.count)} · <button type="button" className="pressable underline decoration-hairline underline-offset-2 hover:text-foreground" onClick={() => openSettings("account#devices")}>{words}</button></> : "Checking variables and sign-ins…"}
    </div>
  )
}

/** A place the Thread can go, as the chip's popover offers it: one press moves it. */
function OfferRow({ data, icon, title, detail, disabled, onClick }: { data: Record<`data-${string}`, boolean | undefined>; icon: ReactNode; title: string; detail: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" {...data} disabled={disabled} onClick={onClick} className="pressable flex w-full items-start gap-2 px-2 py-1.5 text-left hover:bg-fill-hover disabled:pointer-events-none disabled:opacity-60">
      {icon}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ui">{title}</span>
        <span className="text-label text-faint">{detail}</span>
      </span>
    </button>
  )
}

/**
 * Asked once per project, the first time one of its Threads moves to the cloud: whether the files its recipe carries,
 * which Git leaves out, go too. Either answer moves the Thread; the answer is kept, and Settings › Projects & Git changes it.
 */
function CarriedFilesQuestion({ view, busy, onAnswer }: { view: CarriedFilesView; busy: string | undefined; onAnswer: (allowed: boolean) => Promise<void> }) {
  const words = carriedQuestionWords(view.files.map((file) => file.path))
  return (
    <div className="flex flex-col gap-2 px-2 pt-1.5 pb-2" data-carried-files-question>
      <p className="text-ui font-medium text-foreground">{words.title}</p>
      <p className="text-label leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{words.detail}</p>
      <div className="mt-1 flex justify-end gap-2">
        <Action tone="ghost" data-carried-files-answer="no" disabled={busy !== undefined} onClick={() => void onAnswer(false)}>
          {words.decline}
        </Action>
        <Action tone="solid" data-carried-files-answer="yes" disabled={busy !== undefined} onClick={() => void onAnswer(true)}>
          {busy === "copying" ? "Copying…" : words.accept}
        </Action>
      </div>
    </div>
  )
}
