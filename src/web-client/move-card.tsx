import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { comingBackWords, MOVE_WORDS, moveAway, stillOnWords } from "@/lib/move-words"
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, CloudIcon, LaptopIcon, MoonIcon, RotateCwIcon, ServerIcon } from "lucide-react"
import type { DeviceMoveCheck } from "@mako/host/contracts/device-move-check"
import { cloudSwitchLabel } from "@mako/host/contracts/cloud-placement"
import type { PlaceHarnessBlock } from "@mako/host/contracts/place-harnesses"
import { setComposerHarness } from "@/state/thread-tuning"
import { choosable, placeLine } from "@mako/host/contracts/run-places"
import { harnessLabel } from "@/lib/harness-label"
import { continuedWords, continueLostDetail, continueStepDetail, continueStepWords, continueTitle } from "@mako/host/contracts/cloud-continues"
import { cn } from "@/lib/utils"
import { useAccountList } from "./account-list"
import { useWebClient } from "./client"
import { lastSeen } from "./diagnosis"
import { barFrom, forward, percentWords, sentWords, stepFraction, stepWords, type MoveBar, type MoveWay } from "./move-progress"
import { dismissMove, listedMove, settledEnd, useMoves, type WebMove } from "./moves"
import { askAgain, checkDeviceMove, installOnDevice, startMove, type MoveMac } from "./move-actions"
import { CLOUD_PLACE, places, type DevicePlace } from "./places"
import { useWebPlaceFixes } from "./place-fixes"
import { DeviceSignIn } from "./device-sign-in"
import { startContinue } from "./continue-actions"
import { useForm } from "./route"
import { Sheet } from "./sheet"
import type { WebSession, WebThread } from "./threads"
import { hereOf, useNow } from "./trouble-state"

/** A move as its strip draws it: one this browser follows, or the list's word on one, naming its Mac when it can. */
export type ShownMove = Pick<WebMove, "way" | "step" | "stepAt" | "sent" | "move" | "handOff" | "end" | "ours" | "continued" | "to"> & { mac: { name: string } }

/** What each step means for the Thread: the desk's words (`thread-move-notice.tsx`), naming the Mac and this end. */
function stepDetail(move: ShownMove, here: string): string {
  const mac = move.mac.name
  if (move.continued) return continueDetail(move, here)
  if (move.end?.kind === "unconfirmed") return `${here} lost the answer on the way (${move.end.reason}). The move goes on on ${mac} all the same, and ${here.toLowerCase()} asks it how it went until it hears.`
  // Straight to another of the person's devices: its steps are a move's, there in place of a cloud machine.
  const there = move.to?.name
  if (move.way === "cloud" && there)
    switch (move.step) {
      case "asking":
        return `Mako on ${mac} starts it; ${here.toLowerCase()} follows each step.`
      case "own-branch":
        return `Only its own changes leave the project folder; the rest stay. It moves to ${there} from its new worktree.`
      case "packing":
        return move.handOff ? `Its worktree and sessions go ahead while its agent keeps working on ${mac}.` : `Its worktree and sessions go ahead while it still runs on ${mac}.`
      case "pausing":
        return "Its turn stops where it is. What it did so far is saved and goes with it."
      case "handing-over":
      case "moving":
        return `${mac} let go of it; nothing runs it until ${there} takes it.`
      case "resuming":
        return move.handOff ? `${there} took it. Its turn goes on there from where it paused.` : `${there} took it. Its sessions pick up where they left off.`
      default:
        return ""
    }
  if (move.way === "cloud")
    switch (move.step) {
      case "asking":
        return `Mako on ${mac} starts it; ${here.toLowerCase()} follows each step.`
      case "own-branch":
        return "Only its own changes leave the project folder; the rest stay. It moves to the cloud from its new worktree."
      case "packing":
        return move.handOff ? `Its worktree and sessions go ahead while its agent keeps working on ${mac}.` : `Its worktree and sessions go ahead while it still runs on ${mac}.`
      case "pausing":
        return "Its turn stops where it is. What it did so far is saved and goes with it."
      case "handing-over":
      case "moving":
        return `${mac} let go of it; nothing runs it until a cloud machine takes it.`
      case "resuming":
        return move.handOff ? "A cloud machine took it. Its turn goes on there from where it paused, at the same folder." : "A cloud machine took it. Its sessions pick up where they left off, at the same folder."
      default:
        return ""
    }
  switch (move.step) {
    case "asking":
      return `Mako on ${mac} starts it; ${here.toLowerCase()} follows each step.`
    case "packing":
      return "Its cloud machine takes no new work and sends back its worktree and sessions. Until they're sent, it's still the cloud's."
    case "bringing":
    case "moving":
      return `The cloud let go of it. Its worktree and sessions are arriving on ${mac}; nothing runs it until they have.`
    default:
      return ""
  }
}

/** What each step of a continue means, while its Mac is off and the account carries it. */
function continueDetail(move: ShownMove, here: string): string {
  if (move.end?.kind === "unconfirmed") return continueLostDetail(here, move.end.reason)
  return move.step === "asking" || move.step === "making" || move.step === "arriving" ? continueStepDetail(move.step, move.mac.name) : ""
}

/** How often a move's bar creeps on while it waits: written straight to the bar and its percent, never re-rendered. */
const BAR_EVERY_MS = 250

/**
 * The bar's place, drawn through refs: the step's own span, by its bytes or its time so far, and never behind where it
 * stood, across the list's word giving way to the steps heard. A different move (a retry) starts a bar of its own.
 */
function useBar(move: ShownMove, ended: boolean, done: boolean) {
  const fill = useRef<HTMLSpanElement>(null)
  const percent = useRef<HTMLSpanElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const best = useRef<MoveBar>({ move: move.move, fraction: 0 })
  const { way, step, stepAt, sent } = move
  const id = move.move
  useLayoutEffect(() => {
    best.current = barFrom(best.current, id)
    const draw = () => {
      // Ended (or its answer lost), it holds where its step had reached, drawn once.
      const fraction = done ? 1 : forward(best.current.fraction, stepFraction(way, step, Date.now() - stepAt, sent))
      best.current.fraction = fraction
      if (fill.current) fill.current.style.transform = `scaleX(${fraction})`
      if (percent.current) percent.current.textContent = percentWords(fraction, done)
      track.current?.setAttribute("aria-valuenow", String(Math.round(fraction * 100)))
    }
    draw()
    if (ended || done) return
    // Hidden, the page draws nothing; back, it catches up at once.
    const timer = setInterval(() => document.visibilityState === "visible" && draw(), BAR_EVERY_MS)
    return () => clearInterval(timer)
  }, [id, way, step, stepAt, sent, ended, done])
  return { fill, percent, track }
}

/** The Mac a Session runs on, or that a cloud Thread came from as far as this browser can tell: named, by its device. */
function macOf(session: WebSession, devices: ReadonlyMap<string, { kind: string; name: string }>): MoveMac | undefined {
  if (session.owner.kind === "device") return { deviceId: session.owner.deviceId, name: session.where }
  const macs = [...devices.entries()].filter(([, device]) => device.kind === "desktop")
  return macs.length === 1 ? { deviceId: macs[0]![0], name: macs[0]![1].name } : undefined
}

/**
 * A Thread's move while it goes, in a strip above its transcript, which stays with its composer: the agent keeps
 * working through most of a move, and a message sent meanwhile goes with it. The same on every account and form: a
 * move this browser follows, or the list's word on one. Its owner is followed for the move's steps meanwhile, the
 * forked conversation's once a Thread in the main checkout forked onto its own branch.
 */
export function ThreadMove({ thread, session }: { thread: WebThread; session: WebSession }) {
  const client = useWebClient()
  const devices = useAccountList((state) => state.devices)
  const followed = useMoves((state) => state.moves.get(thread.id))
  const listed = followed ? undefined : listedMove(thread)
  const mac = followed?.mac ?? macOf(session, devices)
  const move: ShownMove | undefined = followed ?? (listed && { ...listed, handOff: !listed.continued && session.row.state === "working", mac: mac ?? { name: "your Mac" }, ours: false })
  const deviceId = session.owner.kind === "device" ? session.owner.deviceId : undefined
  // A continue's Mac is off: the account says its steps, and there's nothing to follow on the Mac.
  const watched = move && !move.continued && !settledEnd(move.end) && move.way === "cloud" && deviceId ? (followed?.conversation ?? session.row.conversation) : undefined
  useEffect(() => {
    if (!watched || !deviceId) return
    let stop: (() => void) | undefined
    let left = false
    void client.conversations().then((conversations) => {
      if (!left) stop = conversations.followMac(deviceId, watched)
    })
    return () => {
      left = true
      stop?.()
    }
  }, [client, deviceId, watched])
  if (!move) return null
  const end = followed?.end
  const retry =
    end?.kind === "failed" && followed?.continued
      ? () => void startContinue(client, { thread, session, mac: followed.mac })
      : end?.kind === "failed" && followed && !end.tree
      ? () => void startMove(client, { thread, conversation: session.row.conversation, way: followed.way, mac: followed.mac, handOff: session.row.state === "working", to: followed.to })
      : end?.kind === "unconfirmed" && followed?.move && !followed.continued
        ? () => askAgain(followed.move!)
        : undefined
  return <MoveStrip thread={thread.id} move={move} onRetry={retry} />
}

/**
 * A move in a strip: where to, how far in words with a thin bar that only moves forward, the step it's on (what that
 * means a tap away); at its end, the outcome: moved, or the owner's reason with Retry. Not confirmed, it says so and
 * asks again.
 */
export function MoveStrip({ thread, move, onRetry }: { thread: string; move: ShownMove; onRetry: (() => void) | undefined }) {
  const form = useForm()
  const here = hereOf(form)
  const [open, setOpen] = useState(form !== "phone")
  const end = move.end
  const done = end?.kind === "done"
  const problem = end?.kind === "failed" || end?.kind === "unsettled" ? end : undefined
  const unconfirmed = end?.kind === "unconfirmed"
  const { fill, percent, track } = useBar(move, end !== undefined, done)
  const up = move.way === "cloud"
  const there = move.to?.name
  const Arrow = up ? ArrowUpIcon : ArrowDownIcon
  const title = move.continued
    ? continueTitle(end?.kind === "failed" ? "failed" : done ? "continued" : undefined)
    : end?.kind === "failed"
    ? up ? stillOnWords(moveAway(move.mac.name)) : "It stayed in the cloud"
    : end?.kind === "unsettled" ? MOVE_WORDS.cloudAnswer
    : unconfirmed ? MOVE_WORDS.unconfirmed
    : done ? (up ? (there ? `Moved to ${there}` : "Moved to the cloud") : `Back on ${move.mac.name}`)
    : up ? (there ? `${move.handOff ? "Handing off" : "Moving"} to ${there}` : move.handOff ? MOVE_WORDS.handingOff : MOVE_WORDS.moving) : comingBackWords(moveAway(move.mac.name))
  const words = unconfirmed
    ? `Not confirmed · asking ${move.continued ? "your account" : move.mac.name} again`
    : done ? (move.continued ? continuedWords(move.mac.name) : up ? (there ? `It goes on on ${there}, in a folder of its own there.` : "It goes on in a cloud machine, at the same folder.") : `It goes on on ${move.mac.name}.`)
    : move.continued && move.step === "asking" ? continueStepWords("asking")
    : there && move.step === "resuming" ? `Resuming on ${there}`
    : stepWords(move.way, move.step, move.mac.name, move.handOff)
  const detail = problem || done ? "" : stepDetail(move, here)
  return (
    <section className="web-move" data-move={move.way} data-move-to={there ? "device" : undefined} data-move-step={end ? end.kind : move.step} aria-label={title}>
      <button type="button" className="web-move-head" onClick={() => setOpen((shown) => !shown)} aria-expanded={detail ? open : undefined} disabled={!detail}>
        <span className={cn("web-move-mark", end?.kind === "failed" && "text-negative")} aria-hidden>
          {end?.kind === "failed" ? up ? <LaptopIcon className="size-4" /> : <CloudIcon className="size-4" /> : <Arrow className="size-4" />}
        </span>
        <span className="min-w-0 flex-1 text-left">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-ui font-semibold text-foreground">{title}</span>
            {problem ? null : <span ref={percent} className="tabular shrink-0 text-label text-faint" />}
            {detail ? <ChevronDownIcon aria-hidden className="web-move-chevron size-4 shrink-0 self-center text-faint" /> : null}
          </span>
          {problem ? null : (
            <span className={cn("block truncate text-label", unconfirmed ? "text-caution" : "text-muted-foreground")}>
              {words}
              {!done && !unconfirmed && move.step === "packing" && move.sent ? <span className="tabular text-faint"> · {sentWords(move.sent)}</span> : null}
            </span>
          )}
        </span>
      </button>
      {problem ? (
        <p className={cn("web-move-reason text-ui", problem.kind === "failed" ? "text-muted-foreground" : "text-caution")}>{problem.reason}</p>
      ) : (
        <div ref={track} className="web-move-track" role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100}>
          <span ref={fill} className="web-move-fill" />
        </div>
      )}
      {detail && open ? <p className="web-move-detail text-label text-muted-foreground">{detail}</p> : null}
      {problem || unconfirmed ? (
        <div className="web-move-actions">
          {onRetry && (end?.kind === "failed" || unconfirmed) ? (
            <button type="button" className={unconfirmed ? "web-quiet-button" : "web-button"} onClick={onRetry}>
              <RotateCwIcon className="size-4" />
              {unconfirmed ? MOVE_WORDS.checkStatus : MOVE_WORDS.retry}
            </button>
          ) : null}
          {problem ? (
            <button type="button" className="web-quiet-button" onClick={() => dismissMove(thread)}>
              Dismiss
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

/** A device's harness block on its row: what stops the move, and for a switch the harness ready there. */
function harnessLine(block: PlaceHarnessBlock): string {
  return block.kind === "switch" ? `${block.line}. ${harnessLabel(block.instead)} is ready there.` : `${block.line}.`
}

/** What the sheet knows of a move to one device: asked of the Thread's device, its answer, or no answer to weigh. */
type DeviceCheck = { kind: "installing"; harness: string } | { kind: "said"; check: DeviceMoveCheck } | { kind: "unasked" }

/** How often a device installing a harness for the move is asked again, and for how long at most. */
const INSTALL_CHECK_MS = 4_000
const INSTALL_CHECKS = 45

/**
 * Before a move: what happens to the Thread and to its turn, said plainly, and the one button that does it. A Thread a
 * device runs goes to any place the account has (`places`): the cloud, or another of the person's devices that runs
 * Threads, each weighed by the Thread's device as the sheet opens (`checkDeviceMove`) and said on its row with its one
 * fix. Bringing it back asks which Mac when the account has several; one asleep or offline is listed, and can't be
 * chosen. A Thread its tree of agents keeps on its device (`kept`) is told so here, with no button.
 */
export function MoveSheet({ open, way, working, from, kept, conversation, cloud = true, onDismiss, onMove }: {
  open: boolean
  way: MoveWay
  working: boolean
  from: MoveMac | undefined
  kept?: string | undefined
  /** The conversation a move to another device is weighed for, on `from`. */
  conversation?: string | undefined
  /** The account has the cloud: its row is offered. */
  cloud?: boolean
  onDismiss: () => void
  onMove: (mac: MoveMac, to?: MoveMac) => void
}) {
  // A device ready on another harness: the Thread goes on on it with its next message, as the desk's fix does
  // (`setComposerHarness`, which the composer's harness chip reads); then it can move. The sheet closes on the composer.
  const onSwitch = (harness: string) => {
    setComposerHarness(harness)
    onDismiss()
  }
  const client = useWebClient()
  const fixes = useWebPlaceFixes()
  const devices = useAccountList((state) => state.devices)
  const quiet = useAccountList((state) => state.quiet)
  const rows = useAccountList((state) => state.rows)
  const phase = useAccountList((state) => state.phase)
  const asOf = useAccountList((state) => state.asOf)
  // Where a cloud Thread goes: any of the account's devices that runs Threads takes it (`mako:thread-return` there),
  // its Macs first, then the person's own machines.
  const macs = [...devices.values()].filter((device) => device.kind === "desktop" || device.kind === "runtime").sort((left, right) => Number(quiet.has(left.id)) - Number(quiet.has(right.id)) || Number(left.kind === "runtime") - Number(right.kind === "runtime"))
  const [chosen, setChosen] = useState<string | undefined>(undefined)
  const [checks, setChecks] = useState<ReadonlyMap<string, DeviceCheck>>(new Map())
  /** The device a harness is being signed in on from here, for the move (`DeviceSignIn`). */
  const [signingIn, setSigningIn] = useState<string | undefined>(undefined)
  const now = useNow()
  const up = way === "cloud"
  // Every other device that runs Threads, as every client lists them; the Thread's own device is where it is.
  const others = up && from ? places({ rows, devices, quiet, phase, asOf }, false, now).filter((place): place is DevicePlace => place.kind === "device" && place.deviceId !== from.deviceId) : []
  const awake = others.filter((place) => choosable(place)).map((place) => `${place.deviceId}\n${place.name}`).join("\t")
  // Asked once per opening, for each device that can take a Thread now: what moving it there would meet. A device not
  // yet answered reads "Checking…".
  const fromId = from?.deviceId
  const fromName = from?.name ?? ""
  useEffect(() => {
    if (!open || !fromId || !conversation || !awake) return
    const owner = { deviceId: fromId, name: fromName }
    let left = false
    const targets = awake.split("\t").map((entry) => ({ deviceId: entry.slice(0, entry.indexOf("\n")), name: entry.slice(entry.indexOf("\n") + 1) }))
    for (const target of targets)
      void checkDeviceMove(client, owner, conversation, target).then((check) => {
        if (!left) setChecks((held) => new Map(held).set(target.deviceId, check ? { kind: "said", check } : { kind: "unasked" }))
      })
    // Closed, its answers go: the next opening asks again, and nothing said before stands for it.
    return () => {
      left = true
      setChecks(new Map())
    }
  }, [open, client, fromId, fromName, conversation, awake])
  // A harness installed there for the move: asked again until the device says something else of it.
  const install = (target: MoveMac, harness: string) => {
    if (!from || !conversation) return
    setChecks((held) => new Map(held).set(target.deviceId, { kind: "installing", harness }))
    void (async () => {
      try {
        await installOnDevice(client, target, harness)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        setChecks((held) => new Map(held).set(target.deviceId, { kind: "said", check: { kind: "unreachable", reason: `${harnessLabel(harness)} couldn't be installed on ${target.name}: ${reason}` } }))
        return
      }
      for (let tries = 0; tries < INSTALL_CHECKS; tries++) {
        const check = await checkDeviceMove(client, from, conversation, target)
        const still = check?.kind === "harness" && check.block.kind === "install" && check.block.harness === harness
        if (!still || tries === INSTALL_CHECKS - 1) {
          setChecks((held) => new Map(held).set(target.deviceId, check ? { kind: "said", check } : { kind: "unasked" }))
          return
        }
        await new Promise((resolve) => setTimeout(resolve, INSTALL_CHECK_MS))
      }
    })()
  }
  // Signed in there: the Thread's device weighs the move to it again.
  const signedIn = (target: MoveMac) => {
    setSigningIn(undefined)
    if (!from || !conversation) return
    void checkDeviceMove(client, from, conversation, target).then((check) => setChecks((held) => new Map(held).set(target.deviceId, check ? { kind: "said", check } : { kind: "unasked" })))
  }
  const offered = up && others.length > 0
  const ready = (place: DevicePlace) => {
    const check = checks.get(place.deviceId)
    return choosable(place) && (check?.kind === "unasked" || (check?.kind === "said" && check.check.kind === "ready"))
  }
  const pickedDevice = offered ? others.find((place) => place.deviceId === chosen && ready(place)) : undefined
  const toCloud = up && cloud && !pickedDevice && (chosen === undefined || chosen === CLOUD_PLACE)
  const picked = macs.find((mac) => mac.id === chosen) ?? macs.find((mac) => !quiet.has(mac.id))
  const target: MoveMac | undefined = up ? from : picked && { deviceId: picked.id, name: picked.name }
  const name = target?.name ?? "your Mac"
  const to = pickedDevice ? { deviceId: pickedDevice.deviceId, name: pickedDevice.name } : undefined
  // Kept on its device by its tree of agents (`moveKept`): the reason in place of what a move would do, and no button to press.
  const stays = up ? kept : undefined
  const title = stays ? `It stays on ${name}` : !up ? `Bring it back to ${name}?` : offered ? "Move this Thread?" : "Move to the cloud?"
  const body = stays ?? (up
    ? to
      ? working
        ? `Its turn is working now. It pauses on ${name}, goes to ${to.name} with its worktree and sessions, and carries on there where it left off.`
        : `It goes on on ${to.name}, in a folder of its own there, with its worktree and sessions. ${name} can close once it's there.`
      : working
        ? `Its turn is working now. It pauses on ${name}, goes up with its worktree and sessions, and carries on in a cloud machine where it left off.`
        : `It goes on in a cloud machine, at the same folder, with its worktree and sessions. Its worktree on ${name} follows each turn there.`
    : working
      ? `Its turn is working in the cloud. It comes back between turns: if that turn is still going, the cloud says so and nothing moves.`
      : `Its cloud machine stops taking work and packs up. It comes back into its worktree on ${name}, with what it did in the cloud, and the machine is gone.`)
  const away = target ? quiet.get(target.deviceId) : undefined
  const movable = up ? (to !== undefined || toCloud) : true
  return (
    <Sheet open={open} onDismiss={onDismiss} label={title}>
      <div className="web-move-ask" data-move-ask={way} data-move-kept={stays ? true : undefined}>
        <p className="web-sheet-title px-0">{title}</p>
        <p className="text-ui text-muted-foreground">{body}</p>
        {offered && !stays ? (
          <div role="radiogroup" aria-label="Move it to" className="mt-4 flex max-h-[45dvh] flex-col gap-1 overflow-y-auto overscroll-contain" data-move-places>
            {cloud ? (
              <button type="button" role="radio" aria-checked={toCloud} data-move-place={CLOUD_PLACE} onClick={() => setChosen(CLOUD_PLACE)} className={cn("web-move-mac pressable", toCloud && "web-move-mac-on")}>
                <CloudIcon className="size-4 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-left">Cloud</span>
              </button>
            ) : null}
            {others.map((place) => {
              const check = checks.get(place.deviceId)
              const block = check?.kind === "said" && check.check.kind === "harness" ? check.check.block : undefined
              const fix = block?.kind === "install" ? block.harness : undefined
              const signIn = block?.kind === "sign-in" ? block.harness : undefined
              // Ready there on another harness: the Thread's next message goes on on it here, then it moves.
              const instead = block?.kind === "switch" ? block.instead : undefined
              // A device that can't take a Thread now, or whose Mako takes no such move: the picker's own fix for it
              // (`placeRowFix`): Update, Wake, or what to do on the device.
              const stopped = !choosable(place) ? fixes(place, now) : check?.kind === "said" && check.check.kind === "update" ? fixes({ ...place, stop: { kind: "update" } }, now) : undefined
              const line = !choosable(place) ? (stopped?.line ?? placeLine(place, now))
                : check === undefined ? "Checking…"
                : check?.kind === "installing" ? `Installing ${harnessLabel(check.harness)} there…`
                : check?.kind === "said" && check.check.kind !== "ready" ? (check.check.kind === "harness" ? harnessLine(check.check.block) : check.check.reason)
                : "Online"
              const on = pickedDevice?.deviceId === place.deviceId
              const Glyph = place.family === "machine" ? ServerIcon : LaptopIcon
              return (
                <div key={place.deviceId} className="flex flex-col">
                <div className="flex items-center gap-1">
                  <button type="button" role="radio" aria-checked={on} disabled={!ready(place)} data-move-place={place.deviceId} data-move-check={!choosable(place) ? undefined : check === undefined ? "checking" : check.kind === "said" ? check.check.kind : check.kind} onClick={() => setChosen(place.deviceId)} className={cn("web-move-mac pressable min-w-0 flex-1", on && "web-move-mac-on")}>
                    {place.stop?.kind === "quiet" || place.stop?.kind === "never" ? <MoonIcon className="size-4 shrink-0 text-faint" /> : <Glyph className={cn("size-4 shrink-0", choosable(place) ? "text-muted-foreground" : "text-faint")} />}
                    <span className="flex min-w-0 flex-1 flex-col text-left">
                      <span className="truncate">{place.name}</span>
                      {line ? <span className="text-label text-faint [overflow-wrap:anywhere]">{line}</span> : null}
                      {stopped?.fix ? <span data-place-fix={place.deviceId} className="text-label text-muted-foreground">{stopped.fix}</span> : null}
                    </span>
                  </button>
                  {stopped?.action ? (
                    <button type="button" className="web-quiet-button shrink-0" data-place-action={place.deviceId} onClick={stopped.action.run}>
                      {stopped.action.label}
                    </button>
                  ) : null}
                  {fix ? (
                    <button type="button" className="web-quiet-button shrink-0" data-move-fix={place.deviceId} onClick={() => install({ deviceId: place.deviceId, name: place.name }, fix)}>
                      Install {harnessLabel(fix)}
                    </button>
                  ) : null}
                  {instead ? (
                    <button type="button" className="web-quiet-button shrink-0" data-move-switch={place.deviceId} onClick={() => onSwitch(instead)}>
                      {cloudSwitchLabel(harnessLabel(instead))}
                    </button>
                  ) : null}
                  {signIn && signingIn !== place.deviceId ? (
                    <button type="button" className="web-quiet-button shrink-0" data-move-sign-in={place.deviceId} onClick={() => setSigningIn(place.deviceId)}>
                      Sign in
                    </button>
                  ) : null}
                </div>
                {signIn && signingIn === place.deviceId ? (
                  <DeviceSignIn gateway={client.gateway} webDeviceId={client.deviceId} deviceId={place.deviceId} name={place.name} harness={signIn} onDone={() => signedIn({ deviceId: place.deviceId, name: place.name })} onDismiss={() => setSigningIn(undefined)} />
                ) : null}
                </div>
              )
            })}
          </div>
        ) : null}
        {!up && macs.length > 1 ? (
          <div role="radiogroup" aria-label="Bring it back to" className="mt-4 flex flex-col gap-1">
            {macs.map((mac) => {
              const asleep = quiet.get(mac.id)
              return (
                <button key={mac.id} type="button" role="radio" aria-checked={target?.deviceId === mac.id} disabled={asleep !== undefined} onClick={() => setChosen(mac.id)} className={cn("web-move-mac pressable", target?.deviceId === mac.id && "web-move-mac-on")}>
                  {asleep ? <MoonIcon className="size-4 text-faint" /> : mac.kind === "runtime" ? <ServerIcon className="size-4 text-muted-foreground" /> : <LaptopIcon className="size-4 text-muted-foreground" />}
                  <span className="min-w-0 flex-1 truncate text-left">{mac.name}</span>
                  {asleep ? <span className="text-label text-faint">Asleep or offline · seen {lastSeen(asleep, now)}</span> : null}
                </button>
              )
            })}
          </div>
        ) : null}
        {away && !stays ? <p className="mt-3 text-label text-caution">{name} is asleep or offline (seen {lastSeen(away, now)}). It has to be awake and online to {up ? "move it" : "take it back"}.</p> : null}
        <div className="mt-6 flex flex-col gap-2">
          {stays ? null : (
            <button type="button" className="web-button justify-center" disabled={!target || away !== undefined || !movable} onClick={() => target && onMove(target, to)}>
              {up ? <ArrowUpIcon className="size-4" /> : <ArrowDownIcon className="size-4" />}
              {up ? (to ? `Move to ${to.name}` : "Move to the cloud") : `Bring back to ${name}`}
            </button>
          )}
          <button type="button" className="web-quiet-button justify-center" onClick={onDismiss}>
            {stays ? "Close" : "Cancel"}
          </button>
        </div>
      </div>
    </Sheet>
  )
}
