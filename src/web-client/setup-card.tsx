import { useEffect, useMemo, useState } from "react"
import { ChevronRightIcon, CircleIcon, ListChecksIcon, XIcon } from "lucide-react"
import { WorkGlyph } from "@/components/rail/work-status"
import { cn } from "@/lib/utils"
import { useAccountList } from "./account-list"
import { useWebClient } from "./client"
import { install, installed, useInstallWay } from "./install"
import { IosInstallSheet } from "./install-card"
import { macConnection } from "./mac-connection"
import { macPlace, useReach } from "./reach"
import type { PushStanding } from "./push"
import { dismissSetupCard, setupCardDismissed, setupSteps, type SetupStep } from "./setup-steps"

/** This browser's notifications, as Settings reads them: unknown until read, or when the client can't say. */
function usePushStanding(): [PushStanding | undefined, (standing: PushStanding) => void] {
  const client = useWebClient()
  const [standing, setStanding] = useState<PushStanding | undefined>(undefined)
  useEffect(() => {
    let current = true
    // A stand-in client (a fixture's) may hold no push at all: its standing stays unknown, and the step isn't offered.
    Promise.resolve()
      .then(() => client.push.standing())
      .then((read) => current && setStanding(read.standing))
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [client])
  return [standing, setStanding]
}

/** The steps that are real from a phone (`setupSteps`), read from what this browser knows. */
function useSetupSteps(onNew: () => void, onSettings: () => void, offerInstall: () => void): SetupStep[] {
  const client = useWebClient()
  const list = useAccountList((state) => state)
  const places = useReach((state) => state.places)
  const way = useInstallWay()
  const [push, setPush] = usePushStanding()
  return useMemo(() => {
    const answered = new Set([...list.devices.keys()].filter((id) => places.get(macPlace(id))?.ok))
    const mac = macConnection(list, answered).heard || list.rows.some((row) => row.runsOn.kind === "device")
    return setupSteps(
      { mac, threads: list.rows.length, home: installed(), way, push },
      {
        onNew,
        onSettings,
        install: () => void install(),
        offerInstall,
        enablePush: () =>
          void client.push
            .enable(null)
            .then(setPush)
            .catch(() => onSettings()),
      }
    )
  }, [list, places, way, push, client, onNew, onSettings, offerInstall, setPush])
}

/**
 * Finish setting up, at the top of the phone's list, as the desk's rail has it at its foot: the steps a phone can know,
 * ticked as each is done, gone once all are or once put away (kept on this device). On a phone it's one row under
 * Needs you (`folded`), its next step named beside how far along it is, and a tap unfolds the steps: a visit to answer
 * something finds the Threads, not the setup, in reach.
 */
export function SetupCard({ onNew, onSettings, folded = false }: { onNew: () => void; onSettings: () => void; folded?: boolean }) {
  const client = useWebClient()
  const [dismissed, setDismissed] = useState(() => setupCardDismissed(client.account.id))
  const [iosSteps, setIosSteps] = useState(false)
  const [unfolded, setUnfolded] = useState(false)
  const steps = useSetupSteps(onNew, onSettings, () => setIosSteps(true))
  const done = steps.filter((step) => step.done).length
  const sheet = <IosInstallSheet open={iosSteps} onDismiss={() => setIosSteps(false)} />
  if (dismissed || done === steps.length) return sheet
  const putAway = () => {
    setDismissed(true)
    dismissSetupCard(client.account.id)
  }
  const closed = folded && !unfolded
  const next = steps.find((step) => !step.done)
  return (
    <>
      <section aria-label="Finish setting up" data-setup-card={`${done}/${steps.length}`} data-setup-folded={closed || undefined} className="web-setup-card">
        <header className="flex min-h-11 items-center gap-2.5 pl-3">
          {folded ? (
            <button type="button" data-setup-unfold aria-expanded={!closed} onClick={() => setUnfolded((open) => !open)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 text-left">
              <ListChecksIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-ui text-foreground">
                <span className="font-medium">Finish setting up</span>
                {closed && next ? <span className="text-muted-foreground"> · {next.title}</span> : null}
              </span>
              <span className="tabular shrink-0 text-label text-faint">
                {done} of {steps.length}
              </span>
              <ChevronRightIcon aria-hidden className={cn("size-4 shrink-0 text-faint transition-transform duration-200 ease-[var(--ease-out)]", !closed && "rotate-90")} />
            </button>
          ) : (
            <>
              <ListChecksIcon aria-hidden className="size-4 text-muted-foreground" />
              <h2 className="min-w-0 flex-1 truncate text-ui font-medium text-foreground">Finish setting up</h2>
              <span className="tabular text-label text-faint">
                {done} of {steps.length}
              </span>
            </>
          )}
          <button type="button" aria-label="Put away" data-setup-dismiss onClick={putAway} className="web-icon-button">
            <XIcon className="size-4" />
          </button>
        </header>
        {closed ? null : (
          <ul role="list" className="pb-1.5">
            {steps.map((step) => (
              <li key={step.id}>
                <button type="button" data-setup-step={step.id} data-done={step.done || undefined} disabled={step.done || !step.act} onClick={step.act} className="web-setup-step">
                  {step.done ? <WorkGlyph status="done" className="size-[18px]" /> : <CircleIcon aria-hidden className="size-[18px] text-faint" strokeWidth={1.5} />}
                  <span className={cn("min-w-0 flex-1 truncate", step.done ? "text-faint line-through" : "text-foreground")}>{step.title}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {sheet}
    </>
  )
}
