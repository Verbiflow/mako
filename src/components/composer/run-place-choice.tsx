import { useEffect, useState, type ReactNode } from "react"
import type { CarriedFilesView } from "@mako/host/contracts/cloud-carried-files"
import { ArrowRightLeftIcon, CloudDownloadIcon, CloudIcon, CloudUploadIcon, LaptopIcon, ServerIcon, TriangleAlertIcon } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { conversationRoster, conversationWork } from "@/state/acp-state"
import { childStateOf, rosterChildren } from "@mako/host/contracts/children"
import { Action } from "@/components/ui/kit"
import { cn } from "@/lib/utils"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { cloudAccount, useCloudAccount } from "@/state/cloud-account"
import { decideCarriedFiles, readCarriedFiles, useCarriedFiles } from "@/state/carried-files"
import { bringBack, checkHarnesses, CLOUD_WHERE, moveToCloud, treeKept, updateThen, useCloudMoves } from "@/state/cloud-moves"
import { PlaceMark } from "@/components/ui/place-mark"
import { runPlace } from "@mako/host/contracts/account-devices"
import { CodePiece } from "@/components/ui/code-piece"
import { cloudMachineCode } from "@/desk/pieces"
import { HarnessesBehind } from "./harnesses-behind"
import { runPlaceStore, useRunPlace } from "@/state/run-place"
import { cloudStartCode } from "@/desk/pieces"
import { shallowEqual } from "@/state/store"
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
 * The composer's Local/Cloud choice for a new Thread in a Git project, for an
 * account with the cloud. In the cloud it runs on a machine of the account's,
 * in a clone of the folder's GitHub repository on its upstream branch.
 */
export function RunPlaceChoice() {
  const here = useOnScreen()
  const folder = useSession((state) => (state.git?.root ? state.meta?.cwd ?? "" : ""))
  const invited = useCloudAccount((state) => state.account?.state.status === "signed-in" && state.account.state.account.entitlements.includes("cloud"))
  // On another of the account's devices: its kind and name, as one line so the chip wakes only when either changes.
  const device = useAcp((state) => {
    const active = activeLiveAcp(state)
    return active?.elsewhere && active.elsewhere !== CLOUD_WHERE ? `${active.elsewhereKind ?? ""}\n${active.elsewhere}` : undefined
  })
  if (device !== undefined) return <DeviceRunPlace kind={device.slice(0, device.indexOf("\n")) || undefined} name={device.slice(device.indexOf("\n") + 1)} />
  if (here.thread && invited) return <ThreadRunPlace thread={here.thread} />
  if (here.thread || here.draft || here.cwd || !folder || !invited) return null
  return <NewThreadChoice folder={folder} />
}

/**
 * Local or Cloud for a new Thread in `folder`. What a cloud start of it starts from and leaves here is its own code
 * (`cloudStartCode`), read as the choice first shows: until it's here, the choice is the plain toggle it draws as.
 */
function NewThreadChoice({ folder }: { folder: string }) {
  const cloud = useRunPlace((state) => state.cloud)
  const code = cloudStartCode.use()
  if (code) return <code.NewThreadRunPlace folder={folder} Toggle={RunPlaceToggle} />
  void cloudStartCode.read().catch(() => undefined)
  return <RunPlaceToggle cloud={cloud} />
}

/**
 * The Local/Cloud toggle itself. `away`: why no machine can clone the folder, said on the chip in place of the choice,
 * which then stays on this Mac and presses to nothing.
 */
export function RunPlaceToggle({ cloud, away, blocked }: { cloud: boolean; away?: string; blocked?: string }) {
  const inCloud = cloud && !away
  // `blocked`: the composer's harness doesn't run in the cloud, why, said beside Cloud with the switch that fixes it.
  const describe = away ?? blocked ?? (inCloud ? "Runs in the cloud, in a clone of this project's GitHub repository" : localWords("Runs on this Mac"))
  return (
    <button
      type="button"
      data-run-place={inCloud ? "cloud" : "local"}
      data-run-place-away={away ? "" : undefined}
      data-run-place-blocked={blocked ? "" : undefined}
      aria-pressed={inCloud}
      aria-disabled={away ? true : undefined}
      aria-label={away ? `${localWords("Runs on this Mac")}. ${away}` : `${describe}. Switch to ${inCloud ? localWords("this Mac") : "the cloud"}`}
      title={describe}
      onClick={() => {
        if (!away) runPlaceStore.set({ cloud: !inCloud, bring: false })
      }}
      className={cn(triggerClass, away && "cursor-default hover:bg-transparent hover:text-faint")}
    >
      {inCloud ? <CloudIcon className="size-3 shrink-0" /> : <LaptopIcon className="size-3 shrink-0" />}
      <span data-collapse="1" className="truncate">
        {inCloud ? "Cloud" : "Local"}
      </span>
    </button>
  )
}

/**
 * Where an open Thread runs when that's another of the account's devices: its name under its kind's glyph, a server
 * for a machine of the person's own and a laptop for a Mac. It says where and offers nothing: a Thread moves between
 * this Mac and the cloud, not yet between devices.
 */
function DeviceRunPlace({ name, kind }: { name: string; kind: string | undefined }) {
  return (
    <span data-run-place="device" title={`Runs on ${name}`} className="flex h-7 min-w-0 items-center gap-1.5 px-2 text-ui text-faint">
      <PlaceMark place={runPlace(false, kind)} />
      <span data-collapse="1" className="truncate">
        {name}
      </span>
    </span>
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
    return active ? { key: active.key, cwd: active.cwd, elsewhere: Boolean(active.elsewhere), placedOn: active.placedOn, running: active.session.status === "running", background: conversationWork(state, active) !== null, started: Boolean(active.session.nativeId) } : null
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
  const worktree = useWorktrees((state) => state.worktrees.find((entry) => entry.thread === thread)?.path)
  const moveStep = useCloudMoves((state) => (live ? state.moving[live.key]?.step.kind : undefined))
  const moving = moveStep !== undefined
  const unconfirmed = moveStep === "unsettled"
  const returning = useCloudMoves((state) => (live ? Boolean(state.returning[live.key]) : false))
  const check = useCloudMoves((state) => (live ? state.harnesses[live.key] : undefined))
  const [open, setOpen] = useState(false)
  /** The carried-files question, asked before the move it was asked for: with this Mac's harnesses updated first, or without. */
  const [asking, setAsking] = useState<"move" | "update" | false>(false)
  // The person's own machines that run cloud Threads now ("Run cloud Threads here", their link up): each a place to go.
  const machines = useCloudAccount((state) => (state.devices?.list ?? []).filter((device) => device.id !== state.devices?.current && device.link?.up && device.link.threads === "on").map((device) => `${device.id}\n${device.name}`).join("\t"))
  const carried = useCarriedFiles((state) => (worktree ? state.byFolder[worktree] : undefined))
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
  const known = check?.kind === "known" ? check : undefined
  if (live.elsewhere) {
    const behind = known?.behind ?? []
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
    const runsOn = machine ? `Runs on ${machine}` : "Runs on a cloud machine"
    return (
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) void checkHarnesses(live.key)
        }}
      >
        <PopoverTrigger asChild>
          <button type="button" data-run-place={machine ? "machine" : "cloud"} disabled={returning} aria-label={returning ? localWords("Coming back to this Mac") : localWords(`${runsOn}. Bring it back to this Mac`)} title={returning ? localWords("Coming back to this Mac") : machine ? runsOn : "Runs on a cloud machine, at the same folder"} className={cn(triggerClass, "text-foreground")}>
            {returning ? <Spinner className="size-3 shrink-0" /> : machine ? <ServerIcon className="size-3 shrink-0" /> : <CloudIcon className="size-3 shrink-0" />}
            <span data-collapse="1" className="truncate">
              {returning ? "Coming back…" : (machine ?? "Cloud")}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" sideOffset={8} className={cn("p-1", behind.length || !machine ? "w-96" : "w-80")}>
          <p className="px-2 py-1.5 text-label text-faint">Where this thread runs</p>
          <OfferRow data={{ "data-thread-return-offer": true }} icon={<CloudDownloadIcon className="mt-0.5 size-3 shrink-0" />} title={localWords("Bring back to this Mac")} detail={why} disabled={live.running} onClick={behind.length ? undefined : back} />
          {behind.length ? (
            <HarnessesBehind
              behind={behind}
              way="back"
              disabled={live.running}
              onUpdate={() => {
                setOpen(false)
                void updateThen(live.key, "back")
              }}
              onAnyway={back}
              onCheckAgain={() => void checkHarnesses(live.key)}
            />
          ) : null}
          {machine ? null : <CodePiece code={cloudMachineCode} what="Its machine">{({ CloudMachineSection }) => <CloudMachineSection conversation={live.key} folder={live.cwd} />}</CodePiece>}
        </PopoverContent>
      </Popover>
    )
  }
  const inWorktree = worktree !== undefined && (live.cwd === worktree || live.cwd.startsWith(`${worktree}/`))
  // A Fin, or an Apex with Fins that haven't ended, stays with its tree: said in place of the offer, never after a press.
  const place: TreePlace = { fins: finKinds.split(" ").filter(Boolean).map((kind) => ({ state: { kind } })), ...apex !== undefined && { apex: { ...apex && { title: apex } } } }
  const kept = treeKept(place, check)
  // A Session on a harness a cloud machine doesn't run keeps the Thread here (`HarnessDefinition.cloud`): said in place
  // of the offer, with the switch to the nearest harness that runs there, taken by the next message.
  const harnessKept = check?.kind === "harness" ? check : undefined
  const instead = harnessKept?.instead
  // The cloud can't resume a Session a newer harness here wrote: said here, before anything is made (`ThreadHarnessCheck`).
  const blocked = kept ?? harnessKept?.refusal ?? (!live.started
    ? "Send a first message before it moves."
    : !inWorktree && (live.running || live.background)
      ? localWords("It works in the project folder, so it goes onto its own branch first, once this turn ends. Move it then; the project folder stays on this Mac.")
      : known?.refusal)
  // This Mac's harnesses older than the cloud's: the way back will need them updated, said before it goes.
  const behind = blocked === undefined ? known?.behind ?? [] : []
  // At work, it's handed off: its turn pauses, goes along, and continues in the cloud; what it left running in the
  // background stops, and the agent is told there what stopped.
  const handOff = live.running || live.background
  const move = (update: boolean) => {
    setOpen(false)
    setAsking(false)
    if (update) void updateThen(live.key, "move", handOff)
    else void moveToCloud(live.key, handOff)
  }
  // The project's files Git leaves out go too once the person says so, asked here the first time, once per project.
  const unasked = carried && carried.decision === "unasked" && carried.repository !== null && carried.files.length > 0 ? carried : undefined
  const start = (update: boolean) => {
    if (unasked) setAsking(update ? "update" : "move")
    else move(update)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        setAsking(false)
        if (next && inWorktree && worktree) void readCarriedFiles(worktree)
        if (next && live.started) void checkHarnesses(live.key)
        if (next) void cloudAccount.loadDevices()
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" data-run-place="local" disabled={moving} aria-label={unconfirmed ? "Move not confirmed. Check its status above the composer." : moving ? "Moving to the cloud" : localWords("Runs on this Mac. Move it to the cloud")} title={unconfirmed ? "Move not confirmed" : moving ? "Moving to the cloud" : localWords("Runs on this Mac")} className={triggerClass}>
          {unconfirmed ? <TriangleAlertIcon className="size-3 shrink-0 text-caution" /> : moving ? <Spinner className="size-3 shrink-0" /> : <LaptopIcon className="size-3 shrink-0" />}
          <span data-collapse="1" className="truncate">
            {unconfirmed ? "Move not confirmed" : moving ? "Moving…" : "Local"}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className={cn("p-1", behind.length && !asking ? "w-96" : "w-80")}>
        {asking && unasked ? (
          <CarriedFilesQuestion view={unasked} busy={carriedBusy} onAnswer={async (allowed) => {
            if (await decideCarriedFiles(unasked.project, allowed)) move(asking === "update")
          }} />
        ) : (
        <>
        <p className="px-2 py-1.5 text-label text-faint">Where this thread runs</p>
        <OfferRow
          data={{ "data-thread-move-offer": true, "data-thread-handoff": handOff || undefined, "data-thread-move-kept": kept !== undefined || undefined }}
          icon={<CloudUploadIcon className="mt-0.5 size-3 shrink-0" />}
          title={handOff && !kept ? "Hand off to the cloud" : "Move to the cloud"}
          detail={blocked ??
            (!inWorktree
              ? localWords("It goes onto its own branch first, taking only its own changes; the project folder keeps yours. Then its worktree and every session go to a cloud machine, at the same folder. Your Mac can close.")
              : live.running
              ? localWords("Its turn pauses, and its worktree and every session go to a cloud machine at the same folder. The turn goes on there from where it paused. Your Mac can close.")
              : handOff
              ? localWords("What it left running in the background stops, and its worktree and every session go to a cloud machine at the same folder, where it's told what stopped. Your Mac can close.")
              : localWords("Its worktree and every session go to a cloud machine, at the same folder, and pick up where they left off. Your Mac can close."))}
          disabled={blocked !== undefined}
          onClick={behind.length ? undefined : () => start(false)}
        />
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
        {behind.length ? (
          <HarnessesBehind behind={behind} way="move" handOff={handOff} onUpdate={() => start(true)} onAnyway={() => start(false)} onCheckAgain={() => void checkHarnesses(live.key)} />
        ) : null}
        {machines
          ? machines.split("\t").map((entry) => {
              const [device = "", name = ""] = entry.split("\n")
              return (
                <OfferRow
                  key={device}
                  data={{ "data-thread-move-device": true }}
                  icon={<ServerIcon className="mt-0.5 size-3 shrink-0" />}
                  title={`Move to ${name}`}
                  detail={blocked ?? (behind.length ? localWords("Update this Mac's harnesses first, as for the cloud.") : localWords(`Its worktree and every session go to ${name}, in a folder of its own there, and pick up where they left off. Your Mac can close.`))}
                  disabled={blocked !== undefined || behind.length > 0}
                  onClick={() => {
                    setOpen(false)
                    void moveToCloud(live.key, handOff, { device, name })
                  }}
                />
              )
            })
          : null}
        </>
        )}
      </PopoverContent>
    </Popover>
  )
}

/**
 * A place the Thread can go, as the chip's popover offers it: pressed to go, or, with this Mac's harnesses to weigh
 * first (`HarnessesBehind`), only said, its choices under it.
 */
function OfferRow({ data, icon, title, detail, disabled, onClick }: { data: Record<`data-${string}`, boolean | undefined>; icon: ReactNode; title: string; detail: string; disabled?: boolean; onClick?: () => void }) {
  const body = (
    <>
      {icon}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ui">{title}</span>
        <span className="text-label text-faint">{detail}</span>
      </span>
    </>
  )
  if (!onClick) return <div {...data} aria-disabled={disabled || undefined} className={cn("flex w-full items-start gap-2 px-2 py-1.5", disabled && "opacity-60")}>{body}</div>
  return (
    <button type="button" {...data} disabled={disabled} onClick={onClick} className="pressable flex w-full items-start gap-2 px-2 py-1.5 text-left hover:bg-fill-hover disabled:pointer-events-none disabled:opacity-60">
      {body}
    </button>
  )
}

/**
 * Asked once per project, the first time one of its Threads moves to the cloud: whether the files its recipe carries,
 * which Git leaves out, go too. Either answer moves the Thread; the answer is kept, and Settings › Projects changes it.
 */
function CarriedFilesQuestion({ view, busy, onAnswer }: { view: CarriedFilesView; busy: string | undefined; onAnswer: (allowed: boolean) => Promise<void> }) {
  const paths = view.files.map((file) => file.path)
  const named = paths.length > 3 ? `${paths.slice(0, 3).join(", ")} and ${paths.length - 3} more` : paths.length > 1 ? `${paths.slice(0, -1).join(", ")} and ${paths.at(-1)}` : paths[0]
  const one = paths.length === 1
  return (
    <div className="flex flex-col gap-2 px-2 pt-1.5 pb-2" data-carried-files-question>
      <p className="text-ui font-medium text-foreground">Copy {one ? "this file" : "these files"} to the cloud too?</p>
      <p className="text-label leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
        Git leaves out {named}, so {one ? "it doesn’t" : "they don’t"} go with the worktree. Mako can keep an encrypted copy in your account and give {one ? "it" : "them"} to this project’s cloud Threads. Agents never see the values. Asked once; change it in Settings › Projects.
      </p>
      <div className="mt-1 flex justify-end gap-2">
        <Action tone="ghost" data-carried-files-answer="no" disabled={busy !== undefined} onClick={() => void onAnswer(false)}>
          Move without {one ? "it" : "them"}
        </Action>
        <Action tone="solid" data-carried-files-answer="yes" disabled={busy !== undefined} onClick={() => void onAnswer(true)}>
          {busy === "copying" ? "Copying…" : "Copy and move"}
        </Action>
      </div>
    </div>
  )
}
