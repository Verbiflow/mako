import { localWords } from "@mako/protocol/computer-words"
import { Fragment, useEffect, useState, type ComponentType, type ReactNode } from "react"
import { everyWhileShown } from "@/lib/window-shown"
import { quietFix } from "@/lib/quiet-device"
import { useWake } from "@/lib/wake-state"
import { WakeAction } from "@/components/ui/wake-action"
import type { WakeFacts } from "@mako/protocol/wake"
import type { QuietWhy } from "@mako/protocol/thread-listing"
import { ArrowUpRightIcon, CheckIcon, CopyIcon, GlobeIcon, LaptopIcon, MonitorSmartphoneIcon, PlusIcon, ServerIcon, TerminalIcon } from "lucide-react"
import { toast } from "sonner"
import {
  codePage,
  CONTAINER_APPARMOR_COMMAND,
  CONTAINER_LOGS_COMMAND,
  CONTAINER_START_COMMAND,
  containerCommand,
  deviceFacts,
  deviceFamily,
  deviceHealth,
  healthWords,
  HOST_COMMAND,
  JOIN_CODE_MINUTES,
  joinCommand,
  MACHINE_GUIDE_URL,
  MACHINE_IMAGE,
  needsMakoUpdate,
  type DeviceFamily,
  type DeviceHealth,
  type DeviceRecord,
  type DeviceRuns,
  type JoinedDevice,
} from "@mako/host/contracts/account-devices"
import { devicesNote, joinedLine, joinedWhileAdding, joinWaitLapsed, orderDevices, placeWords, removalWords, runsWords, type MachineAdding } from "@/lib/device-words"
import { Action, Chip, Eyebrow, IconAction, ListCard, ListCardRow, Segmented, Toggle } from "@/components/ui/kit"
import { Shimmer } from "@/components/ui/shimmer"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"
import { Group } from "@/web-client/settings-rows"
import { SshSetup, type SshSetupProps } from "@/components/settings/machine-ssh-setup"
import { FOLLOWED_CHIP, type FollowedRow } from "@/lib/device-follow-words"

/**
 * Settings › Devices & sync › Devices, the one component a Mac's window and the web app both draw: every device of the account, this
 * one first, each with its kind, system, Mako, health and what runs there, and Remove, asked first with what stops.
 * Add a machine opens the lines to run on a machine of one's own, and says so when it joins. It reads nothing itself:
 * whoever shows it hands it the account's devices and how to change them, a Mac from its host and a browser from the
 * gateway. `form` picks the sizes: a window's, or a finger's on a phone or tablet.
 */
export interface DevicesProps {
  form: "desk" | "touch"
  /** Every device of the account; undefined until they're read. */
  devices: readonly DeviceRecord[] | undefined
  /** This device, listed first, and what it's called there: "This Mac", "This browser". */
  current: string | undefined
  currentLabel: string
  /** Whether the account's other devices reach this one, in a few words, when they can't or not yet. */
  currentReach?: string | undefined
  /** When the cloud last heard from each quiet device (its `device-quiet`), where this window hears it. */
  quiet?: ReadonlyMap<string, string>
  /** Why each quiet device went, where it said as it went (`QuietDevice.why`): its row names the stage and its fix. */
  quietWhy?: ReadonlyMap<string, QuietWhy>
  /**
   * The devices this window knows are there now by more than their records: each lists work, and the account doesn't
   * call it quiet. A record's `lastSeenAt` is only as new as its last read, so this wins over it.
   */
  heard?: ReadonlySet<string>
  /** What runs on each device, as far as this window's list of the account says. */
  runs: ReadonlyMap<string, DeviceRuns>
  /** The device being removed now, and whether anything else of the account is under way. */
  removing: string | undefined
  busy: boolean
  /** The removal that failed last, by its device, and why; or why the devices couldn't be read. */
  failure: { device: string; message: string } | undefined
  unread: string | undefined
  /** Whether "Devices" is said above the list: left out where the page's own title says it. */
  eyebrow: boolean
  onRemove(id: string): Promise<boolean>
  /** The account's cloud, as a command names it; undefined where this window can't say. */
  cloud: string | undefined
  /** The device that last joined the account, as its stream said it. */
  joined: JoinedDevice | undefined
  /** Told while Add a machine is open, so its owner says a join there and not twice. */
  onAdding?(adding: boolean): void
  openUrl(url: string): void
  Sheet: ComponentType<MachineSheetProps>
  /** What each device holds of the account's harness sign-ins, by device: names to show, and whether it can be taken back. */
  holds?: ReadonlyMap<string, ReadonlyArray<{ harness: string; name: string; kind: "sign-in" | "key" }>>
  /** Takes a sign-in back from a device (a lost one, or one that isn't the person's any more). */
  onTakeBack?(harness: string, deviceId: string): void
  /** The host verifies each change. This list tells the desk where to offer the controls. */
  paired?: ReadonlySet<string>
  /** "Run cloud Threads here" on a machine of the person's that runs them in its slots (`link.threads`); absent, not offered. */
  onThreads?(deviceId: string, on: boolean): void
  /** The machine whose choice is being said to it now. */
  threadsBusy?: string
  /** "Accept API runs" on a device that runs Mako's host, where its cloud says it (`apiRuns`); absent, not offered. */
  onApiRuns?(deviceId: string, accept: boolean): void
  /** The device whose "Accept API runs" is being set now. */
  apiRunsBusy?: string
  /** Add a machine over SSH from here, where this window's host can reach one (a Mac's); left out in a browser. */
  ssh?: SshSetupProps
  /** Whether the account's other devices can wake this one, and turning that on, where this window's host can (a Mac's). */
  ownWake?: OwnWake
  /** Opens another desktop's screen in this window, live, to drive it; offered for a paired desktop, absent where this window can't. */
  onScreen?(deviceId: string, name: string): void
  /**
   * Each device's Mako as it's brought along by itself (`followedRow`): Updating…, Up to date, or when it goes on. A
   * device left out reads by its record alone.
   */
  followed?: ReadonlyMap<string, FollowedRow>
}

/** This device's own wake facts, as its host reads them, and turning waking on once, as the person allows it there. */
export interface OwnWake {
  facts: WakeFacts | null | undefined
  busy: boolean
  failure?: string | undefined
  turnOn(): void
}

/** What holds Add a machine: a dialog in a window, a sheet from the bottom on a phone. It draws the title. */
export interface MachineSheetProps {
  open: boolean
  onDismiss: () => void
  title: string
  children: ReactNode
}

const FAMILY_ICONS = { mac: LaptopIcon, machine: ServerIcon, terminal: TerminalIcon, browser: GlobeIcon, other: MonitorSmartphoneIcon } satisfies Record<DeviceFamily, typeof LaptopIcon>

/**
 * Health and Add a machine's wait read off a clock: read again as a minute passes and whenever the window comes
 * back to the front, so "Online now" doesn't outlast the device nor a wait its code.
 */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const read = () => setNow(Date.now())
    const stop = everyWhileShown(30_000, read)
    window.addEventListener("focus", read)
    return () => {
      stop()
      window.removeEventListener("focus", read)
    }
  }, [])
  return now
}

export function Devices(props: DevicesProps) {
  const { form, devices, current, runs, quiet, failure, unread } = props
  const [confirming, setConfirming] = useState<string>()
  /**
   * Add a machine, open: the join heard last before it opened and the devices there then (one heard after is what it
   * waits for), and when the wait began, by this window's clock: when it opened, or when a line was last copied.
   */
  const [adding, setAdding] = useState<MachineAdding>()
  const now = useMinuteClock()
  const ordered = orderDevices(devices ?? [], current)
  const add = () => {
    setAdding({ before: props.joined?.at, known: new Set(ordered.map((device) => device.id)), since: now })
    props.onAdding?.(true)
  }
  const dismiss = () => {
    setAdding(undefined)
    props.onAdding?.(false)
  }
  const canManage = (id: string) => id === current || props.paired?.has(id)
  const rows = ordered.map((device) => (
    <DeviceRow
      key={device.id}
      form={form}
      device={device}
      holds={props.holds?.get(device.id)}
      onTakeBack={props.onTakeBack ? (harness) => props.onTakeBack!(harness, device.id) : undefined}
      onThreads={props.onThreads && canManage(device.id) && device.link?.threads ? (on) => props.onThreads!(device.id, on) : undefined}
      threadsBusy={props.threadsBusy === device.id}
      onApiRuns={props.onApiRuns && canManage(device.id) && device.apiRuns !== undefined ? (accept) => props.onApiRuns!(device.id, accept) : undefined}
      apiRunsBusy={props.apiRunsBusy === device.id}
      ownWake={device.id === current ? props.ownWake : undefined}
      onScreen={props.onScreen && device.id !== current && device.kind === "desktop" && props.paired?.has(device.id) ? () => props.onScreen!(device.id, device.name) : undefined}
      followed={device.id === current ? undefined : props.followed?.get(device.id)}
      current={device.id === current}
      currentLabel={props.currentLabel}
      reach={device.id === current ? props.currentReach : undefined}
      health={deviceHealth(device, { current: device.id === current, quietSince: quiet?.get(device.id), heard: props.heard?.has(device.id) ?? false, now })}
      why={quiet?.has(device.id) ? props.quietWhy?.get(device.id) : device.link && !device.link.up ? device.link.why : undefined}
      now={now}
      runs={runs.get(device.id)}
      confirming={confirming === device.id}
      removing={props.removing === device.id}
      busy={props.busy}
      onConfirm={(next) => setConfirming(next ? device.id : undefined)}
      onRemove={() => void props.onRemove(device.id).then((removed) => removed && setConfirming(undefined))}
    />
  ))
  const joined = joinedWhileAdding(adding, props.joined)
  // A removal pressed in the sheet fails in the sheet, where it was pressed, and not behind it as well.
  const failedInSheet = joined !== undefined && failure?.device === joined.id
  const removable = ordered.some((device) => device.id !== current)
  const note =
    failure && !failedInSheet ? (
      <p role="alert" data-device-remove-failed className={cn("text-negative", form === "desk" ? "bg-negative/8 px-3 py-2 text-ui leading-relaxed ring-1 ring-negative/20 ring-inset" : "px-1 text-label")}>
        {failure.message}
      </p>
    ) : unread ? (
      <p className="px-1 text-label text-faint">Your devices couldn't be read: {unread}</p>
    ) : (
      <p data-devices-note className="px-1 text-label leading-relaxed text-pretty text-faint">
        {devicesNote(removable)}
      </p>
    )
  const empty = devices !== undefined && devices.length === 0
  const sheet = (
    <props.Sheet open={adding !== undefined} onDismiss={dismiss} title={joined ? `${joined.name} joined` : "Add a machine"}>
      {joined ? (
        <MachineJoined
          form={form}
          device={joined}
          removing={props.removing === joined.id}
          failure={failedInSheet ? failure?.message : undefined}
          onRemove={() => void props.onRemove(joined.id).then((removed) => removed && dismiss())}
          onDone={dismiss}
        />
      ) : (
        <AddMachine
          form={form}
          ssh={props.ssh}
          cloud={props.cloud}
          lapsed={joinWaitLapsed(adding, now)}
          onCopied={() => setAdding((open) => open && { ...open, since: now })}
          openUrl={props.openUrl}
          onClose={dismiss}
        />
      )}
    </props.Sheet>
  )
  if (form === "touch")
    return (
      <div data-testid="account-devices" data-form="touch" className="flex flex-col gap-2">
        <Group title="Devices">
          {rows}
          {devices ? null : <p className="px-4 py-3 text-ui text-faint">Reading your devices…</p>}
          {empty ? <p data-devices-empty className="px-4 py-3 text-ui text-muted-foreground">No devices yet.</p> : null}
          <button type="button" data-add-machine onClick={add} className="web-row flex min-h-12 w-full items-center gap-3 px-4 text-left text-ui">
            <PlusIcon className="size-4 text-muted-foreground" />
            Add a machine
          </button>
        </Group>
        {note}
        {sheet}
      </div>
    )
  return (
    <div data-testid="account-devices" data-form="desk" className="flex flex-col gap-2">
      <div className={cn("flex items-center gap-3", props.eyebrow ? "justify-between" : "justify-end")}>
        {props.eyebrow ? <Eyebrow>Devices</Eyebrow> : null}
        <Action size="xs" data-add-machine onClick={add}>
          <PlusIcon />
          Add a machine
        </Action>
      </div>
      <ListCard>
        {rows}
        {devices ? null : (
          <ListCardRow>
            <p className="text-ui text-faint">Reading your devices…</p>
          </ListCardRow>
        )}
        {empty ? (
          <ListCardRow>
            <p data-devices-empty className="text-ui text-muted-foreground">No devices yet.</p>
          </ListCardRow>
        ) : null}
      </ListCard>
      {note}
      {sheet}
    </div>
  )
}

const HEALTH_DOTS = { online: "bg-positive", quiet: "bg-faint/70", never: "ring-1 ring-faint ring-inset" } satisfies Record<DeviceHealth["state"], string>

function DeviceRow({
  form,
  device,
  current,
  currentLabel,
  reach,
  health,
  why,
  now,
  runs,
  confirming,
  removing,
  busy,
  onConfirm,
  onRemove,
  holds,
  onTakeBack,
  onThreads,
  threadsBusy,
  onApiRuns,
  apiRunsBusy,
  ownWake,
  followed,
  onScreen,
}: {
  ownWake?: OwnWake | undefined
  onScreen?: (() => void) | undefined
  followed?: FollowedRow | undefined
  form: DevicesProps["form"]
  device: DeviceRecord
  current: boolean
  currentLabel: string
  reach: string | undefined
  health: DeviceHealth
  why: QuietWhy | undefined
  now: number
  runs: DeviceRuns | undefined
  confirming: boolean
  removing: boolean
  busy: boolean
  onConfirm: (confirming: boolean) => void
  onRemove: () => void
  holds?: ReadonlyArray<{ harness: string; name: string; kind: "sign-in" | "key" }>
  onTakeBack?: (harness: string) => void
  onThreads?: (on: boolean) => void
  threadsBusy?: boolean
  onApiRuns?: (accept: boolean) => void
  apiRunsBusy?: boolean
}) {
  const family = deviceFamily(device.kind)
  const Icon = FAMILY_ICONS[family]
  // Brought along by itself, its own word wins: Updating… while it goes, Up to date once it's there.
  const chip = followed?.chip ?? (needsMakoUpdate(device.appVersion) ? "behind" : undefined)
  const joined = joinedLine(device)
  const facts = deviceFacts(device)
  const standing = [healthWords(health, now, why), reach, runsWords(runs)].filter(Boolean).join(" · ")
  // Quiet, the one thing that brings it back: Wake, where another of the account's devices is awake on its network
  // (`useWake`); otherwise what to do on it, and, under it, what would let it be woken from here next time.
  const wake = useWake(health.state === "quiet" ? { id: device.id, name: device.name, quiet: true } : undefined)
  const waking = wake.kind === "ready" || wake.kind === "waking" || wake.kind === "failed"
  const fix = health.state === "quiet" && !waking ? quietFix(device.name, why) : undefined
  const touch = form === "touch"
  const body = (
    <div className="min-w-0 flex-1">
      {/* A chip that doesn't fit beside the name goes under it: the name is never squeezed to nothing. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span data-device-name className={cn("max-w-full truncate text-ui", touch ? "" : "font-medium")}>{device.name}</span>
        {current ? <Chip className="shrink-0 whitespace-nowrap">{currentLabel}</Chip> : null}
        {chip === "behind" ? (
          <Chip tone="caution" data-device-behind className="shrink-0 whitespace-nowrap" title={followed?.title ?? `${device.name} runs Mako ${device.appVersion}, older than this Mako works with. Update Mako there.`}>
            {FOLLOWED_CHIP.behind}
          </Chip>
        ) : chip === "updating" ? (
          <Chip data-device-updating className="shrink-0 whitespace-nowrap" title={followed?.title}>
            <Spinner className="size-3" />
            {FOLLOWED_CHIP.updating}
          </Chip>
        ) : chip === "current" ? (
          <Chip data-device-current className="shrink-0 whitespace-nowrap" title={followed?.title}>
            {FOLLOWED_CHIP.current}
          </Chip>
        ) : null}
      </div>
      {confirming ? (
        <p data-device-stops className="mt-0.5 text-label leading-relaxed text-pretty text-caution">{removalWords(device, runs)}</p>
      ) : (
        <>
          {/*
            Each fact is whole and keeps its dot behind it, and the space between two facts is outside both: a narrow
            row breaks its line there, so no fact runs into Remove and no line starts with a dot.
          */}
          <p data-device-facts className={cn("mt-0.5 text-label text-faint", touch ? "" : "truncate")} title={facts.join(" · ")}>
            {facts.map((fact, index) => (
              <Fragment key={fact}>
                <span className="whitespace-nowrap">
                  {fact}
                  {index < facts.length - 1 ? " ·" : ""}
                </span>
                {index < facts.length - 1 ? " " : null}
              </Fragment>
            ))}
          </p>
          {/* On a phone the line wraps under its dot, which stays on the first line: nothing of it is cut. */}
          <p data-device-health={health.state} className={cn("flex min-w-0 gap-1.5 text-label text-faint", touch ? "items-start" : "items-center")}>
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", touch && "mt-[5px]", HEALTH_DOTS[health.state])} />
            <span className={touch ? "min-w-0 text-pretty" : "truncate"}>{standing}</span>
          </p>
          {followed?.line ? (
            <p data-device-follow={followed.chip} className={cn("text-label text-muted-foreground", touch ? "pl-3 text-pretty" : "truncate pl-3")} title={followed.line}>
              {followed.line}
            </p>
          ) : null}
          {fix ? (
            <p data-device-fix className={cn("text-label text-muted-foreground", touch ? "pl-3 text-pretty" : "truncate pl-3")} title={fix}>
              {fix}
            </p>
          ) : null}
          {health.state === "quiet" ? (
            <div data-device-wake={wake.kind} className="pl-3">
              <WakeAction state={wake} explain className={wake.kind === "unable" ? cn("block text-label text-faint", touch ? "text-pretty" : "truncate") : undefined} />
            </div>
          ) : null}
          {ownWake ? <OwnWakeLine own={ownWake} name={device.name} /> : null}
          {holds?.length ? (
            <p data-device-holds className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-label text-faint">
              <span>{localWords("Signed in to")}</span>
              {holds.map((held) =>
                current || held.kind === "key" || !onTakeBack ? (
                  <span key={held.harness} title={held.kind === "key" ? localWords(`${held.name}'s key came from this device. Revoke it with ${held.name} to cut it.`) : undefined}>
                    {held.name}
                  </span>
                ) : (
                  <button
                    key={held.harness}
                    type="button"
                    data-take-back={held.harness}
                    className="px-1 hover:bg-fill-hover hover:text-foreground"
                    title={localWords(`Take ${held.name}'s sign-in back from ${device.name}: it stops working there, and your other devices keep it`)}
                    onClick={() => onTakeBack(held.harness)}
                  >
                    {held.name} ×
                  </button>
                )
              )}
            </p>
          ) : null}
          {onThreads ? (
            <div data-device-threads={device.link?.threads} className="mt-1 flex items-center gap-2 text-label text-faint">
              <Toggle label={`Run cloud Threads on ${device.name}`} on={device.link?.threads === "on"} disabled={threadsBusy} onChange={() => onThreads(device.link?.threads !== "on")} />
              <span>Run cloud Threads here</span>
            </div>
          ) : null}
          {onApiRuns ? (
            <div data-device-api-runs={device.apiRuns ? "on" : "off"} className="mt-1 flex items-center gap-2 text-label text-faint">
              <Toggle label={`Accept API runs on ${device.name}`} on={device.apiRuns === true} disabled={apiRunsBusy} onChange={() => onApiRuns(device.apiRuns !== true)} />
              <span title={`Runs your API keys start may go to ${device.name}, for a key that names it`}>Accept API runs</span>
            </div>
          ) : null}
          {!onThreads && !onApiRuns && (device.link?.threads || device.apiRuns !== undefined) ? (
            <p className="mt-1 text-label text-faint" data-device-permissions="read-only">
              {[device.link?.threads && `Cloud Threads ${device.link.threads}`, device.apiRuns !== undefined && `API runs ${device.apiRuns ? "on" : "off"}`].filter(Boolean).join(" · ")}
              {" · "}Manage on {device.name} or a trusted desktop.
            </p>
          ) : null}
          {joined ? (
            <p data-device-joined className={cn("text-label text-faint", touch ? "text-pretty" : "truncate")} title={joined}>
              {joined}
            </p>
          ) : null}
        </>
      )}
    </div>
  )
  if (touch)
    return (
      <div data-device-row data-device={device.id} data-device-family={family} className="flex flex-col">
        <div className="flex min-h-12 items-center gap-3 px-4 py-2.5">
          <span className="shrink-0 text-muted-foreground">
            <Icon className="size-4" />
          </span>
          {body}
          {current || confirming ? null : (
            <button type="button" className="web-quiet-button h-9 shrink-0 px-3" disabled={busy} onClick={() => onConfirm(true)}>
              Remove
            </button>
          )}
        </div>
        {confirming ? (
          <div className="flex justify-end gap-2 px-4 pb-3">
            <button type="button" className="web-quiet-button h-9 px-3" disabled={removing} onClick={() => onConfirm(false)}>
              Cancel
            </button>
            <button type="button" className="web-button web-button-negative h-9 px-3" disabled={removing} onClick={onRemove}>
              {removing ? "Removing…" : "Remove"}
            </button>
          </div>
        ) : null}
      </div>
    )
  return (
    <ListCardRow data-device-row data-device={device.id} data-device-family={family} className="flex items-center gap-3">
      <div className="flex size-8 shrink-0 items-center justify-center bg-fill-hover text-muted-foreground [&_svg]:size-4">
        <Icon />
      </div>
      {body}
      {onScreen && !confirming ? (
        <Action size="xs" className="shrink-0" data-device-screen onClick={onScreen} title={localWords(`See ${device.name}'s screen here and use it with this Mac's pointer and keys`)}>
          View screen
        </Action>
      ) : null}
      {current ? null : confirming ? (
        <div className="flex shrink-0 animate-enter items-center gap-1">
          <Action size="xs" disabled={removing} onClick={() => onConfirm(false)}>
            Cancel
          </Action>
          <Action size="xs" tone="danger" disabled={removing} onClick={onRemove}>
            {removing ? <Spinner /> : null}
            Remove
          </Action>
        </div>
      ) : (
        <Action size="xs" className="shrink-0" disabled={busy} onClick={() => onConfirm(true)}>
          Remove
        </Action>
      )}
    </ListCardRow>
  )
}

type Way = "ssh" | "host" | "container"

const WAYS: Array<{ value: Way; label: string }> = [
  { value: "host", label: "Mako's host" },
  { value: "container", label: "Docker" },
]

/**
 * The lines to run on a machine of one's own, and what happens after: it prints a page and a code, the person
 * confirms the code on a device that's signed in, and the machine runs as a device. The lines are the guide's
 * (`docs/linux-device.md`), which also says how the host or its image gets onto the machine.
 */
function AddMachine({
  form,
  ssh,
  cloud,
  lapsed,
  onCopied,
  openUrl,
  onClose,
}: {
  form: DevicesProps["form"]
  ssh: SshSetupProps | undefined
  cloud: string | undefined
  /** It has waited past a code's life with no machine: it stops saying it waits, and says how to try again. */
  lapsed: boolean
  /** A line was copied to run: the wait begins again. */
  onCopied: () => void
  openUrl: (url: string) => void
  onClose: () => void
}) {
  // Over SSH first where this window's host can reach a machine: one field, and Mako does the rest.
  const ways = ssh ? [{ value: "ssh" as const, label: "Over SSH" }, ...WAYS] : WAYS
  const [way, setWay] = useState<Way>(ssh ? "ssh" : "host")
  const touch = form === "touch"
  return (
    <div data-add-machine-sheet className={cn("flex flex-col", touch ? "gap-5" : "gap-4")}>
      <p className="text-ui leading-relaxed text-pretty text-muted-foreground">
        A Linux machine of your own joins your account as a device. Your other devices watch and steer its Threads, and start new ones there.
      </p>
      {touch ? (
        <div role="radiogroup" aria-label="How Mako runs there" className="grid grid-cols-2 gap-1 bg-raised p-1">
          {ways.map((each) => (
            <button key={each.value} type="button" role="radio" aria-checked={way === each.value} onClick={() => setWay(each.value)} className={cn("pressable h-9 text-ui", way === each.value ? "bg-fill-selected font-medium text-foreground" : "text-muted-foreground")}>
              {each.label}
            </button>
          ))}
        </div>
      ) : (
        <div className="flex">
          <Segmented label="How Mako runs there" value={way} options={ways} onChange={setWay} />
        </div>
      )}
      {way !== "ssh" ? (
        <MachineSteps form={form} way={way} cloud={cloud} onCopied={onCopied} openUrl={openUrl} />
      ) : ssh ? (
        <SshSetup {...ssh} openUrl={openUrl} copy={(line) => void navigator.clipboard.writeText(line).then(() => toast("The line is copied"), () => toast.error("The line wasn't copied"))} onDone={onClose} />
      ) : null}
      {way === "ssh" ? null : (
      <div className={cn("flex items-center justify-between gap-3", touch ? "pt-1" : "pt-2")}>
        <MachineWaiting way={way} lapsed={lapsed} />
        {touch ? (
          <button type="button" className="web-quiet-button h-11 shrink-0 px-4" onClick={onClose}>
            Close
          </button>
        ) : (
          <Action tone="tonal" className="shrink-0" onClick={onClose}>
            Close
          </Action>
        )}
      </div>
      )}
    </div>
  )
}

/**
 * The lines to run for one way of running Mako there, in order, and what happens after each. A container's steps
 * begin with its AppArmor profile.
 */
export function MachineSteps({ form, way, cloud, onCopied, openUrl }: { form: DevicesProps["form"]; way: "host" | "container"; cloud: string | undefined; onCopied: () => void; openUrl: (url: string) => void }) {
  const first = way === "container" ? 2 : 1
  const touch = form === "touch"
  const link = (label: string, url: string) => (
    <button type="button" onClick={() => openUrl(url)} className="pressable inline-flex items-center gap-0.5 text-foreground underline decoration-hairline underline-offset-2">
      {label}
      <ArrowUpRightIcon aria-hidden className="size-3" />
    </button>
  )
  return (
    <ol className={cn("flex flex-col text-ui", touch ? "gap-5" : "gap-4")}>
      {way === "container" ? (
        <Step form={form} number={1} title="On Ubuntu or Debian, load its AppArmor profile">
          <Command form={form} text={CONTAINER_APPARMOR_COMMAND} label="The AppArmor line" onCopied={onCopied} />
          <p className="text-label leading-relaxed text-pretty text-faint">
            Once per machine, where Docker has AppArmor; elsewhere, skip it. It's Docker's own profile plus the mounts Codex's sandbox makes.
          </p>
        </Step>
      ) : null}
      <Step form={form} number={first} title={way === "host" ? "On the machine, join your account" : "On the machine, start the container"}>
        <Command form={form} text={way === "host" ? joinCommand(cloud) : containerCommand(cloud)} label={way === "host" ? "The join line" : "The container's line"} onCopied={onCopied} />
        <p className="text-label leading-relaxed text-pretty text-faint">
          {way === "host"
            ? "mako-host is Mako's host, built on the machine from a checkout of Mako. "
            : `${MACHINE_IMAGE} is an image you build on the machine from a checkout of Mako; it isn't published yet. It joins on its first start. `}
          {way === "container" && !cloud ? "Set MAKO_CLOUD_URL to your Mako cloud's address first. " : null}
          {link("How to build it", MACHINE_GUIDE_URL)}
        </p>
      </Step>
      <Step form={form} number={first + 1} title="Confirm the code it prints">
        {way === "container" ? <Command form={form} text={CONTAINER_LOGS_COMMAND} label="The line that shows the code" onCopied={onCopied} /> : null}
        <p className="text-label leading-relaxed text-pretty text-faint">
          It prints a page and a code such as BCDF-GHJK, good for {JOIN_CODE_MINUTES} minutes. Open the page on any device that's signed in, this one included, and approve it only once the code matches the machine in front of you: the name and place it gives are its own word, not verified. Never approve a code someone sent you.
          {cloud ? <> {link("Open the code page", codePage(cloud))}</> : null}
        </p>
      </Step>
      <Step form={form} number={first + 2} title={way === "host" ? "Run the host" : "It runs as a device"}>
        {way === "host" ? <Command form={form} text={HOST_COMMAND} label="The host's line" onCopied={onCopied} /> : null}
        <p className="text-label leading-relaxed text-pretty text-faint">
          {way === "host" ? "It runs as the device it joined as, named by its hostname." : "A new container on the same volume is the same device."} Signing in each agent there is its own step, as on a Mac.
        </p>
      </Step>
    </ol>
  )
}

/**
 * Add a machine's wait, beside Close. The account says when a machine joins, never that one didn't: past a code's
 * life (`lapsed`) the wait isn't claimed, and the words say how to try again. A container whose code ran out has
 * stopped and keeps its name, so the run line can't run again: it's started.
 */
export function MachineWaiting({ way, lapsed }: { way: "host" | "container"; lapsed: boolean }) {
  return lapsed ? (
    <p role="status" data-machine-waiting="lapsed" className="min-w-0 text-label leading-relaxed text-pretty text-muted-foreground">
      No machine yet. A code lasts {JOIN_CODE_MINUTES} minutes, so {way === "host" ? "run the join line again" : <>run <code className="font-mono text-foreground">{CONTAINER_START_COMMAND}</code></>} for a new one.
    </p>
  ) : (
    <p role="status" data-machine-waiting="waiting" className="min-w-0 truncate text-label text-faint">
      <Shimmer text="Waiting for a machine to join" />
    </p>
  )
}

function Step({ form, number, title, children }: { form: DevicesProps["form"]; number: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className={cn("flex shrink-0 items-center justify-center bg-fill-selected text-label font-semibold text-foreground", form === "touch" ? "size-6" : "size-5")}>
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="font-medium">{title}</p>
        {children}
      </div>
    </li>
  )
}

/** A line to run, set as code, with Copy. A long one wraps, and is never cut; Copy gives it as one line. */
function Command({ form, text, label, onCopied }: { form: DevicesProps["form"]; text: string; label: string; onCopied: () => void }) {
  const copy = () =>
    void navigator.clipboard.writeText(text.replace(/\\\n\s*/g, "")).then(
      () => {
        toast(`${label} copied`)
        onCopied()
      },
      () => toast.error("The line wasn't copied")
    )
  return (
    <div data-machine-command className="flex items-start gap-1 bg-raised">
      <pre className={cn("min-w-0 flex-1 px-3 font-mono text-label leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground", form === "touch" ? "py-3" : "py-2")}>{text}</pre>
      {form === "touch" ? (
        <button type="button" aria-label={`Copy: ${label}`} onClick={copy} className="pressable flex size-11 shrink-0 items-center justify-center text-muted-foreground">
          <CopyIcon className="size-4" />
        </button>
      ) : (
        <IconAction label="Copy" size="sm" className="m-0.5" onClick={copy}>
          <CopyIcon />
        </IconAction>
      )}
    </div>
  )
}

const JOINED_KIND = { mac: "A Mac", machine: "A machine", terminal: "A terminal", browser: "A browser", other: "A device" } satisfies Record<DeviceFamily, string>

/** The sheet once the machine joined, as the account's stream said it: what joined, from where, and Remove for one that isn't theirs. */
export function MachineJoined({
  form,
  device,
  removing,
  failure,
  onRemove,
  onDone,
}: {
  form: DevicesProps["form"]
  device: JoinedDevice
  removing: boolean
  /** Why removing it failed, said here where Remove was pressed: it is still on the account. */
  failure: string | undefined
  onRemove: () => void
  onDone: () => void
}) {
  const place = placeWords(device.from)
  const touch = form === "touch"
  return (
    <div data-machine-joined={device.id} className={cn("flex animate-enter flex-col", touch ? "gap-5" : "gap-4")}>
      <div className="flex items-center gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center bg-positive/12 text-positive">
          <CheckIcon className="size-4" strokeWidth={2.5} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-ui font-medium">{device.name} is a device of your account</p>
          <p className="text-label leading-relaxed text-pretty text-faint">
            {JOINED_KIND[deviceFamily(device.kind)]} on {device.platform}
            {place ? `, from ${place}` : ""}, with a code you approved. It's in your devices now.
          </p>
        </div>
      </div>
      {failure ? (
        <p role="alert" data-machine-remove-failed className={cn("leading-relaxed text-pretty text-negative", touch ? "text-label" : "bg-negative/8 px-3 py-2 text-ui ring-1 ring-negative/20 ring-inset")}>
          {device.name} is still on your account: {failure}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        {touch ? (
          <>
            <button type="button" className="web-quiet-button h-11 px-3 text-negative" disabled={removing} onClick={onRemove}>
              {removing ? "Removing…" : "Not yours? Remove"}
            </button>
            <button type="button" className="web-button h-11" onClick={onDone}>
              Done
            </button>
          </>
        ) : (
          <>
            <Action tone="danger" disabled={removing} onClick={onRemove}>
              {removing ? <Spinner /> : null}
              Not yours? Remove
            </Action>
            <Action tone="solid" onClick={onDone}>
              Done
            </Action>
          </>
        )}
      </div>
    </div>
  )
}

/**
 * This device's own row: whether the account's other devices can wake it while it sleeps. Off, the one setup that
 * turns it on (macOS asks for the person's password once); on, but only on Wi-Fi with nothing on its network to
 * answer for it, what would let it wake. Nothing while it reads, or where it can't say.
 */
function OwnWakeLine({ own, name }: { own: OwnWake; name: string }) {
  const facts = own.facts
  if (!facts || facts.links.length === 0) return null
  if (facts.wakes === "off" && facts.setup) {
    return (
      <div data-own-wake="off" className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-faint">
        <span className="min-w-0 flex-1 text-pretty">{`Your other devices can't wake ${name} while it sleeps.`}</span>
        <Action size="xs" tone="ghost" disabled={own.busy} onClick={own.turnOn} data-own-wake-on>
          {own.busy ? <Spinner /> : null}
          Let them wake it
        </Action>
        {own.failure ? <span className="basis-full text-caution">{own.failure}</span> : null}
      </div>
    )
  }
  if (facts.wakes === "off") return null
  const wifiOnly = facts.links.every((link) => link.medium === "wifi")
  const proxied = facts.links.some((link) => link.proxy === true)
  return (
    <p data-own-wake={wifiOnly && !proxied ? "wifi" : "on"} className="mt-0.5 text-label text-pretty text-faint">
      {wifiOnly && !proxied
        ? `Your other devices can wake ${name} over Ethernet, or on Wi-Fi with an Apple TV or HomePod on this network.`
        : `Your other devices on this network can wake ${name} while it sleeps.`}
    </p>
  )
}
