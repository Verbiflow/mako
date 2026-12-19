import { useEffect, useRef, useState, type RefObject } from "react"
import {
  ArrowUpRightIcon,
  CheckIcon,
  Clock3Icon,
  CloudIcon,
  RotateCcwIcon,
  CloudUploadIcon,
  ShieldCheckIcon,
  SquareIcon,
  XIcon,
} from "lucide-react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Action, IconAction, Toggle } from "@/components/ui/kit"
import { MakoTile } from "@/components/ui/mako-mark"
import { application, useApplication } from "@/state/application"
import { useCloudMoves } from "@/state/cloud-moves"
import { useHandOff } from "@/state/handoff"
import type { LifecycleBackground, LifecycleState, LifecycleWork } from "@mako/host/contracts/app-lifecycle"
import { finsWord } from "@mako/host/contracts/agents"
import type { HandOffCandidate, HandOffResult, ThreadMoveStep } from "@mako/host/contracts/cloud-threads"
import { localWords } from "@mako/protocol/computer-words"

/** An Apex whose Fins are at work, as one row. */
type ApexRow = NonNullable<LifecycleWork["lead"]> & { fins: number }

interface WorkByApex {
  own: LifecycleWork[]
  apexes: ApexRow[]
}

/** Fins at work, one row per Apex: what the person decides is the Apex's, and the Fins' cut turns continue on their own. */
function byApex(work: readonly LifecycleWork[]): WorkByApex {
  const own: LifecycleWork[] = []
  const apexes = new Map<string, ApexRow>()
  for (const item of work) {
    if (!item.lead) {
      own.push(item)
      continue
    }
    const apex = apexes.get(item.lead.id) ?? { ...item.lead, fins: 0 }
    apex.fins += 1
    apexes.set(apex.id, apex)
  }
  return { own, apexes: [...apexes.values()] }
}

/** A Thread's handoff as its row says it, step by step. */
function stepLabel(step: ThreadMoveStep): string | undefined {
  switch (step.kind) {
    case "packing":
      return "Sending ahead"
    case "pausing":
      return "Pausing its turn"
    case "handing-over":
      return "Handing over"
    case "resuming":
      return "Starting in the cloud"
    default:
      return undefined
  }
}

/** Where one working item stands in a handoff: on its way (the move's step), in the cloud, or here, saying why. */
function handOffState(
  item: LifecycleWork,
  candidate: HandOffCandidate | undefined,
  step: ThreadMoveStep | undefined,
  result: HandOffResult | undefined
): { label: string; done?: boolean; reason?: string } | undefined {
  if (!candidate || candidate.refusal) return undefined
  if (result) {
    if (result.outcome.kind === "moved") return { label: "In the cloud", done: true }
    // This Mac let go of it; its host starts it in the cloud after the window closes.
    if (result.outcome.kind === "released") return { label: "Handed to the cloud", done: true }
    return { label: "Stayed here", reason: result.outcome.reason }
  }
  const label = step && stepLabel(step)
  if (label) return { label }
  return item.status === "running" ? { label: "Waiting to go" } : undefined
}

const statusLabels = {
  running: "Working",
  waiting: "Needs your input",
  queued: "Queued",
  finishing: "Finishing up",
} satisfies Record<LifecycleWork["status"], string>

/** Each background process the action would stop, by what it runs, with the Thread that started it. */
function processRows(background: readonly LifecycleBackground[]): { key: string; label: string; item: LifecycleBackground }[] {
  return background.flatMap((item) => [
    ...item.processes.map((process) => ({ key: `${item.id}:${process.id}`, label: process.label, item })),
    ...(item.unnamed ? [{ key: `${item.id}:unnamed`, label: item.unnamed === 1 ? "A background process" : `${item.unnamed} background processes`, item }] : []),
  ])
}

/** "Review Studio on port 20053 will stop.", "vite and 2 more background processes will stop." */
function processesSentence(rows: readonly { label: string }[]): string {
  const [first] = rows
  if (!first) return ""
  return rows.length === 1 ? `${first.label} will stop.` : `${first.label} and ${rows.length - 1} more background ${rows.length === 2 ? "process" : "processes"} will stop.`
}

/** The sheet takes no choice while a choice is under way, or while the host is stopping or applying one. */
function isLocked(busy: boolean, error: string | null, lifecycle: LifecycleState | null): boolean {
  return busy || (!error && (lifecycle?.operation.kind === "applying" || lifecycle?.operation.kind === "stopping"))
}

export function ApplicationDialog() {
  const action = useApplication((state) => state.dialog)
  const lifecycle = useApplication((state) => state.lifecycle)
  const busy = useApplication((state) => state.busy)
  const error = useApplication((state) => state.error)
  const safeAction = useRef<HTMLButtonElement>(null)
  const locked = isLocked(busy, error, lifecycle)
  useEffect(() => {
    if (
      action &&
      !locked &&
      (document.activeElement === document.body ||
        document.activeElement?.classList.contains("application-dialog"))
    )
      safeAction.current?.focus()
  }, [action, locked])
  return (
    <Dialog
      open={action !== null}
      onOpenChange={(open) => {
        if (!open) application.dismiss()
      }}
    >
      <DialogContent
        className="application-dialog overflow-hidden"
        aria-describedby="application-exit-description"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          safeAction.current?.focus()
        }}
        onEscapeKeyDown={(event) => {
          if (locked) event.preventDefault()
        }}
        onInteractOutside={(event) => {
          if (locked) event.preventDefault()
        }}
      >
        <ApplicationSheet safeAction={safeAction} />
      </DialogContent>
    </Dialog>
  )
}

/**
 * What the quit, install and restart sheet says and offers, inside its dialog: the work across every window (an
 * Apex's Fins as one row), each Thread's way to the cloud, and the choices, the safe one first (`safeAction`).
 */
export function ApplicationSheet({ safeAction }: { safeAction?: RefObject<HTMLButtonElement | null> }) {
  const action = useApplication((state) => state.dialog)
  const lifecycle = useApplication((state) => state.lifecycle)
  const busy = useApplication((state) => state.busy)
  const error = useApplication((state) => state.error)
  const candidates = useHandOff((state) => state.candidates)
  const running = useHandOff((state) => state.running)
  const moving = useCloudMoves((state) => state.moving)
  const [remember, setRemember] = useState(false)
  const quitting = action === "quit"
  const installing = action === "install"
  const work = lifecycle?.work ?? []
  const rows = byApex(work)
  // Processes agents left running (a dev server), listed apart from turns: a restart or an install stops them; Quit's
  // first choice keeps them running with Mako in the menu bar, and its last stops them.
  const processes = processRows(lifecycle?.background ?? [])
  const onlyProcesses = !work.length && processes.length > 0
  const byConversation = new Map((candidates ?? []).map((candidate) => [candidate.conversationId, candidate]))
  const results = new Map((running?.results ?? []).map((result) => [result.conversationId, result]))
  // The cloud is on and at least one Thread at work can go: the sheet offers to hand them over.
  const canHandOff = quitting && (candidates ?? []).some((candidate) => !candidate.refusal)
  const handingOff = quitting && running !== null && !running.results
  const stayed = [...results.values()].filter((result) => result.outcome.kind !== "moved" && result.outcome.kind !== "released")
  const locked = isLocked(busy, error, lifecycle)
  const title = quitting
    ? "Quit Mako?"
    : installing
      ? "Install your update?"
      : "Restart Mako?"
  const primary = quitting
    ? onlyProcesses ? `Quit and keep ${processes.length === 1 ? "it" : "them"} running` : "Quit and keep agents running"
    : installing
      ? onlyProcesses ? "Install now" : "Install when agents finish"
      : onlyProcesses ? "Restart now" : "Restart when agents finish"
  const destructive = quitting
    ? "Stop agents and quit"
    : installing
      ? "Stop agents and install"
      : "Stop agents and restart"

  return (
      <>
        <div className="flex items-start justify-between px-6 pt-6">
          <MakoTile className="size-11" />
          <IconAction
            label={quitting ? "Cancel quitting" : "Not now"}
            disabled={locked}
            onClick={application.dismiss}
          >
            <XIcon />
          </IconAction>
        </div>
        <div className="px-6 pt-4 pb-5">
          <DialogTitle className="text-title">{title}</DialogTitle>
          <p
            id="application-exit-description"
            className="mt-2 text-ui leading-relaxed text-muted-foreground"
          >
            {!lifecycle
              ? "Checking the agent host before making any changes."
              : handingOff
                ? "Each agent's turn is paused, its Thread moves to a cloud machine, and the turn goes on there."
                : stayed.length
                  ? localWords(`${results.size - stayed.length} went to the cloud. ${stayed.length === 1 ? "One stayed" : `${stayed.length} stayed`} on this Mac, still working: keep ${stayed.length === 1 ? "it" : "them"} running here, or stop ${stayed.length === 1 ? "it" : "them"}.`)
                  : work.length
                    ? `${work.length} ${work.length === 1 ? "operation is" : "operations are"} still active. ${quitting ? (canHandOff ? localWords(`Keep ${work.length === 1 ? "it" : "them"} working on this Mac, or hand ${work.length === 1 ? "it" : "them"} to the cloud so ${work.length === 1 ? "it goes" : "they go"} on while it's off.`) : `Close the window without stopping ${work.length === 1 ? "its" : "their"} work.`) : `Your update can wait. No need to interrupt ${work.length === 1 ? "its" : "their"} work.`}${processes.length && !quitting ? ` ${processesSentence(processes)}` : ""}`
                    : onlyProcesses
                      ? `No agents are working. ${processesSentence(processes)}${quitting ? " Keep it running with Mako in the menu bar, or stop it and quit." : ""}`
                      : "No agents are working. Your saved conversations will be here when you return."}
          </p>
        </div>
        {work.length > 0 && (
          <div className="mx-6 overflow-hidden bg-raised">
            <div className="flex items-center justify-between px-3 py-2 text-label text-faint">
              <span>Across all Mako windows</span>
              <span>{work.length} active</span>
            </div>
            <ul className="max-h-48 overflow-y-auto overscroll-contain px-3">
              {rows.apexes.map((apex) => (
                <li key={`apex:${apex.id}`} data-apex-fins={apex.fins} className="contain-turn flex items-center gap-3 py-3">
                  <span className="mx-1 size-1.5 shrink-0 rounded-full bg-foreground/45" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-ui" title={apex.title}>
                      {apex.title}: {finsWord(apex.fins)} working
                    </p>
                    <p className="mt-0.5 truncate text-label text-faint">
                      {apex.fins === 1 ? "It continues" : "They continue"} {quitting ? "when Mako opens again" : installing ? "after the update" : "after the restart"}, from the step they were on
                    </p>
                  </div>
                </li>
              ))}
              {rows.own.slice(0, 100).map((item) => {
                const candidate = byConversation.get(item.id)
                const handing = running ? handOffState(item, candidate, moving[item.id]?.step, results.get(item.id)) : undefined
                const refusal = quitting && candidate?.refusal
                return (
                  <li
                    key={item.id}
                    data-handoff={handing ? (handing.done ? "moved" : handing.reason ? "stayed" : "going") : candidate && !candidate.refusal ? "can" : undefined}
                    className="contain-turn flex items-center gap-3 py-3"
                  >
                    {canHandOff && candidate && !candidate.refusal ? (
                      <CloudIcon className="size-3.5 shrink-0 text-faint" aria-label="Can go to the cloud" />
                    ) : (
                      <span
                        className="mx-1 size-1.5 shrink-0 rounded-full bg-foreground/45"
                        aria-hidden
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-ui" title={item.title}>
                        {item.title}
                      </p>
                      <p
                        className="mt-0.5 truncate text-label text-faint"
                        title={handing?.reason ?? (refusal || item.cwd)}
                      >
                        {handing?.reason ??
                          (canHandOff && refusal
                            ? `Stays here: ${refusal}`
                            : [
                                item.provider,
                                item.cwd.split("/").filter(Boolean).at(-1),
                              ]
                                .filter(Boolean)
                                .join(" · ") || "Mako")}
                      </p>
                    </div>
                    <span className="flex shrink-0 items-center gap-1 text-label text-muted-foreground">
                      {handing?.done ? <CheckIcon className="size-3.5" /> : null}
                      {handing?.label ?? statusLabels[item.status]}
                    </span>
                  </li>
                )
              })}
              {rows.own.length > 100 && (
                <li className="py-2 text-label text-faint">
                  And {rows.own.length - 100} more active operations. This choice
                  applies to all of them.
                </li>
              )}
            </ul>
          </div>
        )}
        {processes.length > 0 && (
          <div data-background-processes={processes.length} className={`mx-6 overflow-hidden bg-raised${work.length ? " mt-2" : ""}`}>
            <div className="flex items-center justify-between px-3 py-2 text-label text-faint">
              <span>Left running by agents</span>
              <span>{processes.length === 1 ? "1 process" : `${processes.length} processes`}</span>
            </div>
            <ul className="max-h-40 overflow-y-auto overscroll-contain px-3">
              {processes.slice(0, 100).map((row) => (
                <li key={row.key} data-background-process className="contain-turn flex items-center gap-3 py-3">
                  <span className="mx-1 size-1.5 shrink-0 rounded-full bg-foreground/25" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-ui" title={row.label}>
                      {row.label}
                    </p>
                    <p className="mt-0.5 truncate text-label text-faint" title={row.item.cwd}>
                      {[row.item.title, row.item.cwd.split(/[\\/]/).filter(Boolean).at(-1)].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <span className="shrink-0 text-label text-muted-foreground">{quitting ? "Running" : "Will stop"}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex items-start gap-2 px-6 py-4 text-label leading-relaxed text-muted-foreground">
          <ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0" />
          <p>
            {quitting
              ? canHandOff
                ? "Agents kept running here need this computer to stay on. Handed to the cloud, they go on while it's off; bring a Thread back from its Cloud chip."
                : "Agents kept running will need Mako's host and this computer to stay on. Reopen Mako to pick up where you left off."
              : `Installation closes all Mako windows and replaces the agent host. Conversations are kept; stopped work is not automatically resumed${rows.apexes.length ? ", except Fins' turns, which continue" : ""}.`}
          </p>
        </div>
        {error && (
          <p
            role="alert"
            className="mx-6 mb-4 bg-negative/10 p-3 text-ui text-negative"
          >
            {error}
          </p>
        )}
        <div className="flex flex-col gap-2 bg-surface p-4">
          <Action
            ref={safeAction}
            tone="solid"
            size="md"
            className="h-10 w-full"
            disabled={locked || (!quitting && !lifecycle)}
            onClick={() => {
              if (quitting) void application.keepRunning(remember)
              else if (action) void application.wait(action)
            }}
          >
            {quitting ? <ArrowUpRightIcon /> : onlyProcesses ? <RotateCcwIcon /> : <Clock3Icon />}
            {locked && !handingOff ? "Preparing safely…" : stayed.length ? `Quit and keep ${stayed.length === 1 ? "it" : "them"} running here` : primary}
          </Action>
          {canHandOff && !stayed.length && (
            <Action
              size="md"
              className="h-10 w-full"
              data-handoff-action
              disabled={locked}
              onClick={() => void application.handOffAndQuit(remember)}
            >
              <CloudUploadIcon />
              {handingOff ? "Handing off to the cloud…" : "Hand off to the cloud and quit"}
            </Action>
          )}
          {quitting && !stayed.length && (
            <label className="flex items-center justify-between gap-3 px-1 py-1 text-label text-muted-foreground">
              <span>Do this every time I quit while agents work</span>
              <Toggle label="Do this every time I quit while agents work" on={remember} disabled={locked} onChange={() => setRemember((value) => !value)} />
            </label>
          )}
          <div className="flex items-center justify-between gap-2">
            <Action size="md" disabled={locked} onClick={application.dismiss}>
              {quitting ? "Cancel" : "Not now"}
            </Action>
            {(work.length > 0 || (quitting && onlyProcesses)) && (
              <Action
                tone="danger"
                size="md"
                disabled={
                  locked || !lifecycle || work.some((item) => !item.stoppable)
                }
                onClick={() => {
                  if (action && lifecycle)
                    void application.stop(action, lifecycle.revision)
                }}
              >
                <SquareIcon />
                {onlyProcesses ? `Stop ${processes.length === 1 ? "it" : "them"} and quit` : destructive}
              </Action>
            )}
          </div>
          {work.some((item) => !item.stoppable) && (
            <p className="px-1 text-label leading-relaxed text-faint">
              A build, provider startup, or workspace operation must finish
              before Mako can stop safely.
            </p>
          )}
        </div>
      </>
  )
}
