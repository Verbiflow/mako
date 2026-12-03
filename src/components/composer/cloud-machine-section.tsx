import { useEffect } from "react"
import { Action } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { copyAge, formatTime } from "@/lib/format"
import { formatSpan } from "@/lib/format-span"
import { cn } from "@/lib/utils"
import { useCloudMachines, type MachineSetup } from "@/state/cloud-machines"
import { keepAwake, readMachine, readMachineSetup, readMachineSetupLog, runMachineSetup } from "@/state/cloud-machine-controls"

/**
 * A cloud Thread's machine in its chip's popover, under where it runs: whether it's asleep, waking or awake, keeping it
 * awake for the next hour, what it is and how much it ran this week, and the recipe's setup on it, with its log and a
 * way to run it again when it didn't finish. Read as the popover opens (`readMachine`, `readMachineSetup`, both
 * answered without waking it) and kept current by this Mac's host (`cloud-machine`).
 */
export function CloudMachineSection({ conversation, folder }: { conversation: string; folder: string }) {
  const machine = useCloudMachines((state) => state.machines[conversation])
  const keeping = useCloudMachines((state) => Boolean(state.keeping[conversation]))
  const setup = useCloudMachines((state) => state.setups[folder])
  useEffect(() => {
    void readMachine(conversation)
    void readMachineSetup(folder)
  }, [conversation, folder])
  // Kept awake until a time the cloud said; asleep, it isn't (`machineHeard` lets the time go).
  const kept = machine?.keptAwakeUntil
  const state = machine?.state
  const stateWords = state === "waking" ? "Waking…" : state === "awake" ? (kept ? `Awake until ${formatTime(kept)}` : "Awake") : state === "asleep" ? "Asleep · wakes when you send" : undefined
  const facts = [machine?.size ? `${machine.size.vcpu} CPUs · ${machine.size.memoryGiB} GB` : undefined, machine?.week ? (machine.week.ms ? `${formatSpan(machine.week.ms)} this week` : "No machine time this week") : undefined].filter(Boolean)
  return (
    <div data-cloud-machine-section className="mt-1 flex flex-col gap-0.5 pt-1">
      <p className="px-2 py-1.5 text-label text-faint">Its machine</p>
      <div className="flex items-center gap-2 px-2 py-1" data-cloud-machine-state={state ?? "unknown"}>
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", state === "awake" ? "bg-positive" : state === "waking" ? "bg-caution" : "bg-faint")} />
        <span data-cloud-machine-words className="min-w-0 flex-1 truncate text-ui">{stateWords ?? "Reading…"}</span>
        {kept ? (
          <Action size="xs" data-cloud-keep-awake="off" disabled={keeping} onClick={() => void keepAwake(conversation, false)}>
            Let it sleep
          </Action>
        ) : (
          <Action size="xs" data-cloud-keep-awake="on" disabled={keeping || state === undefined} title="Keeps it running for the next hour, even with nothing to do. Its time counts as machine time." onClick={() => void keepAwake(conversation, true)}>
            {keeping ? <Spinner className="size-3" /> : "Keep awake 1 h"}
          </Action>
        )}
      </div>
      {facts.length ? (
        <p className="px-2 pb-1 text-label text-faint" data-cloud-machine-facts>
          {facts.join(" · ")}
        </p>
      ) : null}
      <SetupRow setup={setup} folder={folder} />
    </div>
  )
}

/**
 * The recipe's setup on the machine: said only where there's some to say. Done, it's a quiet line with its age; not
 * finished, it says which step stopped, with its log and a way to run it again. A machine on a Mako from before its
 * setup was read says nothing of it, rather than a line nobody can act on.
 */
function SetupRow({ setup, folder }: { setup: MachineSetup | undefined; folder: string }) {
  if (setup?.kind !== "read" || !setup.view.recipe) return null
  const { view } = setup
  if (setup.running || view.running) {
    return (
      <p className="flex items-center gap-1.5 px-2 pb-1 text-label text-faint" data-cloud-machine-setup="running">
        <Spinner className="size-3" /> Setting up…
      </p>
    )
  }
  const last = view.last
  if (!last || last.ok)
    return (
      <p className="px-2 pb-1 text-label text-faint" data-cloud-machine-setup="done">
        {last ? `Set up ${copyAge(last.at)}` : "Not set up yet: it sets up as it opens"}
      </p>
    )
  return (
    <div className="flex flex-col gap-1 px-2 pb-1.5" data-cloud-machine-setup="failed">
      <p className="text-label text-caution">Setup didn't finish{last.failed ? `: ${last.failed}` : ""}</p>
      <div className="flex gap-1">
        <Action size="xs" tone="solid" data-cloud-machine-setup-run onClick={() => void runMachineSetup(folder)}>
          Run setup again
        </Action>
        {setup.log === undefined ? (
          <Action size="xs" data-cloud-machine-setup-log onClick={() => void readMachineSetupLog(folder)}>
            Show log
          </Action>
        ) : null}
      </div>
      {setup.log !== undefined ? (
        <div className="max-h-40 overflow-auto bg-raised px-2 py-1.5">
          <pre data-cloud-machine-setup-log-text className="whitespace-pre-wrap font-mono text-label leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{setup.log}</pre>
        </div>
      ) : null}
    </div>
  )
}
