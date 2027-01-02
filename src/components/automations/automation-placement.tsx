import { useState } from "react"
import { ChevronDownIcon, CheckIcon, CloudIcon, MonitorIcon } from "lucide-react"
import type { AutomationDefinition, AutomationRun, AutomationView } from "@mako/host/contracts/automations"
import { automationGrace, awayOrderOf, placeIsSelf } from "@mako/host/contracts/automations"
import { AWAY_STEPS, graceWords, type AwayStep } from "@mako/protocol/automations-cloud"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { PlaceMark } from "@/components/ui/place-mark"
import { Action, Toggle } from "@/components/ui/kit"
import { cloudAllowed, nextPlace, placeName, runsOnLine, waitingRun } from "@/lib/automation-placement-words"
import { type NextRun, runDateTime, triggersLine, zoneWords } from "@/lib/automation-words"
import { scheduleWords } from "@/lib/automation-form"
import { cn } from "@/lib/utils"
import { automations } from "@/state/automations"
import { usePlaceChoices, type PlaceChoice } from "@/state/automation-places"

/**
 * Where an automation runs (`docs/automations.md`, "Where a run happens"): the page's Runs on line, a control whose
 * popover, anchored to it, picks the preferred place and the steps after it; the same fields in the editor; and a
 * waiting run's Run here now and Run in the cloud now.
 */

/** Its order with `step` in or out, in the canonical order every step keeps. */
function withStep(order: readonly AwayStep[], step: AwayStep, on: boolean): AwayStep[] {
  const kept = new Set(order)
  if (on) kept.add(step)
  else kept.delete(step)
  return AWAY_STEPS.filter((each) => kept.has(each))
}

/** Whether a choice is the place a definition names: this device for `here` or its own name, another by name. */
function chosen(choice: PlaceChoice, place: string, self: string | undefined): boolean {
  if (choice.self) return placeIsSelf(place, self)
  return choice.place.toLowerCase() === place.toLowerCase()
}

/**
 * The preferred place, picked from the person's devices (live, online first) and the cloud, then the steps when it's
 * away: another device, the cloud, waiting up to its grace. A place the file names that isn't among the devices now
 * is kept and shown, so nothing is lost by opening it.
 */
export function PlacementFields({ place, away, grace, onChange }: { place: string; away: readonly AwayStep[]; grace: number; onChange: (place: string, away: AwayStep[]) => void }) {
  const { choices, self } = usePlaceChoices()
  // The place it named as it opened stays a choice, so a pick can be undone while that device isn't among the live ones.
  const [named] = useState(place)
  const kept = [place, named].filter((each, index, all) => all.indexOf(each) === index && !choices.some((choice) => chosen(choice, each, self)))
  const shown: PlaceChoice[] = [...choices.slice(0, -1), ...kept.map((each): PlaceChoice => ({ place: each, name: placeName(each, self), kind: "device", online: false, self: false })), ...choices.slice(-1)]
  const preferred = place === "cloud" ? "the cloud" : placeName(place, self)
  const steps: Array<{ step: AwayStep; label: string }> = [
    { step: "devices", label: "Another of your devices" },
    ...(place === "cloud" ? [] : [{ step: "cloud" as const, label: "The cloud" }]),
    { step: "wait", label: `Wait up to ${graceWords(grace)}` },
  ]
  return (
    <div data-placement-fields className="flex flex-col gap-3">
      <div role="radiogroup" aria-label="Runs on" className="flex flex-col">
        {shown.map((choice) => {
          const on = chosen(choice, place, self)
          return (
            <button
              key={choice.place}
              type="button"
              role="radio"
              aria-checked={on}
              data-place-choice={choice.place}
              onClick={() => onChange(choice.self ? "here" : choice.place, [...away])}
              className={cn("pressable flex h-8 min-w-0 items-center gap-2 px-2 text-left text-ui hover:bg-fill-hover", on ? "text-foreground" : "text-muted-foreground")}
            >
              {choice.kind === "cloud" ? <CloudIcon aria-hidden className="size-3.5 shrink-0" /> : choice.self ? <MonitorIcon aria-hidden className="size-3.5 shrink-0" /> : <PlaceMark place={choice.kind === "machine" ? "machine" : "device"} className="size-3.5" />}
              <span className="min-w-0 flex-1 truncate">
                {choice.name}
                {choice.self && self ? <span className="text-faint"> · this one</span> : null}
              </span>
              {choice.kind !== "cloud" && !choice.self ? (
                <span className={cn("flex shrink-0 items-center gap-1 text-label", choice.online ? "text-muted-foreground" : "text-faint")}>
                  <span aria-hidden className={cn("size-1.5 rounded-full", choice.online ? "bg-positive" : "bg-foreground/25")} />
                  {choice.online ? "online" : "offline"}
                </span>
              ) : null}
              <CheckIcon aria-hidden className={cn("size-3.5 shrink-0", on ? "opacity-100" : "opacity-0")} />
            </button>
          )
        })}
      </div>
      <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5">
        <p className="px-2 text-label text-faint">If {preferred} is away, in order</p>
        {steps.map(({ step, label }) => {
          const on = away.includes(step)
          return (
            <label key={step} data-away-step={step} className="flex h-7 items-center gap-2.5 px-2 text-ui text-foreground">
              <Toggle label={label} on={on} onChange={() => onChange(place, withStep(away, step, !on))} />
              <span>{label}</span>
            </label>
          )
        })}
        {!away.length ? <p className="px-2 text-label text-faint">Otherwise it's skipped while {preferred} is away.</p> : null}
      </div>
    </div>
  )
}

/** Show the local occurrence before its original recurrence. The device opens the full fallback order. */
export function RunsOnLine({ view, now, next }: { view: AutomationView; now: number; next: NextRun | undefined }) {
  const { choices, self, signedIn } = usePlaceChoices()
  // `here` is the device that turned it on: seen from another, it's that device by name.
  const home = view.local.switched?.home
  const { start } = view.definition
  const definition = start.place === "here" && home?.self === false && home.name ? { ...view.definition, start: { ...start, place: `device:${home.name}` as const } } : view.definition
  const away = awayOrderOf(start)
  const place = (picked: string, order: AwayStep[]) =>
    void automations.setPlacement(view.project, definition.id, picked === definition.start.place ? start.place : picked === "here" && definition !== view.definition && self ? `device:${self}` : picked, order)
  const [open, setOpen] = useState(false)
  const triggers = definition.triggers.filter(trigger => trigger.kind !== "manual")
  const schedules = triggers.filter(trigger => trigger.kind === "schedule")
  const source = schedules.find(trigger => trigger.timezone === next?.zone && trigger.cron === next?.cron) ?? schedules[0]
  const cadence = source ? scheduleWords(source.cron, source.timezone, now, source.timezone).text : undefined
  const original = source && cadence
    ? cadence.includes(source.timezone) ? cadence : `${cadence} ${zoneWords(source.timezone)}`
    : triggersLine(definition)
  const placement = runsOnLine(definition, self, now)
  const devices = signedIn ? choices.filter((choice) => choice.kind !== "cloud").map((choice) => ({ name: choice.name, online: choice.online, self: choice.self })) : undefined
  return (
    <div data-runs-on className="flex min-w-0 flex-col items-start gap-1">
      <div className="flex flex-wrap items-center gap-x-2 text-ui">
        {next ? (
          <time data-runs-on-next dateTime={new Date(next.at).toISOString()} className="font-medium text-foreground">Next {runDateTime(next.at)}</time>
        ) : view.standing === "paused" ? <span className="text-caution">Paused</span> : null}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-runs-on-line
              aria-haspopup="dialog"
              title={placement} aria-label={`Change where it runs. ${placement}`}
              className="pressable -mx-1.5 flex min-w-0 items-center gap-1 self-start px-1.5 py-0.5 text-left text-ui text-foreground hover:bg-fill-hover"
            >
              <span className="min-w-0">{next ? nextPlace(definition, devices, self) : placement}</span>
              <ChevronDownIcon aria-hidden className={cn("size-3 shrink-0 text-faint transition-transform duration-150", open && "rotate-180")} />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" side="bottom" className="w-80 p-1.5" data-runs-on-popover>
            <p data-placement-summary className="p-2 text-label text-muted-foreground">{placement}</p>
            <PlacementFields
              place={definition.start.place}
              away={away}
              grace={automationGrace(definition, now)}
              onChange={place}
            />
          </PopoverContent>
        </Popover>
      </div>
      <span className="text-row wrap-anywhere text-muted-foreground">{original}{source?.runWhen ? `, only if ${source.runWhen}` : null}{source && triggers.length > 1 ? " · More triggers in Run settings" : null}</span>
    </div>
  )
}

/** A waiting run's moves: Run here now, and where its definition allows it, Run in the cloud now. */
export function WaitingRunActions({ run, definition }: { run: AutomationRun; definition: Pick<AutomationDefinition, "start"> | undefined }) {
  const [busy, setBusy] = useState(false)
  if (!waitingRun(run)) return null
  const go = (place: "here" | "cloud") => {
    setBusy(true)
    void automations.runWaiting(run.project, run.automation, run.occurrence, place).finally(() => setBusy(false))
  }
  return (
    <>
      <Action tone="tonal" data-run-waiting-here disabled={busy} onClick={() => go("here")}>
        Run here now
      </Action>
      {definition && cloudAllowed(definition) ? (
        <Action tone="ghost" data-run-waiting-cloud disabled={busy} onClick={() => go("cloud")}>
          <CloudIcon />
          Run in the cloud now
        </Action>
      ) : null}
    </>
  )
}
