import { FindingsReview } from "@/components/inbox/automation-review"
import { TidyResults } from "@/components/inbox/tidy-desk"
import { AutomationNotebook } from "./automation-notebook"
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { ArrowLeftIcon, CloudIcon, CopyIcon, PencilLineIcon, PlayIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react"
import { AutomationRuns } from "@/components/automations/automation-runs"
import { WeekLine } from "@/components/automations/automation-week"
import { RunsOnLine } from "@/components/automations/automation-placement"
import { ProposalBlock } from "@/components/automations/automation-proposal"
import { AccessLowered } from "@/components/automations/automation-access"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { everyWhileShown } from "@/lib/window-shown"
import { Action, Keys, Toggle } from "@/components/ui/kit"
import { nextRunOf, nextRuns, projectName, runDateTime, standingNote } from "@/lib/automation-words"
import { useApexNamed } from "@/state/apexes"
import { automationOwner, isUserAutomations } from "@mako/host/contracts/automations"
import { useHarnessIdentity } from "@/lib/harness-label"
import { cn } from "@/lib/utils"
import { approvedNow, automations, automationView, runsKey, definitionJson, useAutomations } from "@/state/automations"
import { AutomationFormView, DefinitionChange } from "@/components/automations/automation-form-view"
import { automationsBack, duplicateAutomation, editAutomation, goAutomations } from "@/state/automations-view"

/** Keep the next run and the latest result together. Changes awaiting approval still show the full review. */
export function AutomationPage({ project, id }: { project: string; id: string }) {
  useHarnessIdentity()
  const view = useAutomations((state) => automationView(state, project, id))
  const projectProposals = useAutomations((state) => state.projects.find((reading) => reading.project === project)?.proposals)
  const proposals = useMemo(() => projectProposals?.filter((proposal) => proposal.automation === id && proposal.change !== "create"), [projectProposals, id])
  const shownDefinition = view?.definition
  const shown = useMemo(() => shownDefinition && definitionJson(shownDefinition), [shownDefinition])
  const [settings, setSettings] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => everyWhileShown(60_000, () => setNow(Date.now())), [])
  useEffect(() => {
    if (!view) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (event.defaultPrevented || target?.closest("[role=dialog]") || event.metaKey || event.ctrlKey || event.altKey || target?.matches("input, textarea, select, [role=menuitem]")) return
      const key = event.key.toLowerCase()
      if (key === "e") editAutomation(project, id)
      else if (key === "r") void automations.runNow(project, id)
      else if (key === "t") void automations.setEnabled(project, id, !view.local.enabled)
      else if (key === "d") duplicateAutomation(project, id)
      else return
      event.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [project, id, view])
  const owner = useApexNamed(view ? automationOwner(view.definition) : undefined)
  const nameOf = useCallback(() => owner, [owner])
  if (!view) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-ui text-faint">
        <p>This automation isn't in {projectName(project)}'s file any more.</p>
        <Action tone="tonal" onClick={() => goAutomations({ kind: "list" })}>
          Back to Automations
        </Action>
      </div>
    )
  }
  const { definition, local } = view
  const tidy = isUserAutomations(project) && id === "tidy-finished-work"
  const latest = view.lastRun
  const next = local.enabled ? nextRunOf(view, now) : undefined
  const note = standingNote(view)
  const pending = (proposals ?? []).filter((proposal) => proposal.status === "pending")
  const decided = (proposals ?? []).filter((proposal) => proposal.status !== "pending").slice(0, 5)
  return (
    <div data-automation-page={definition.id} className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-2 px-(--automation-gutter) pt-2 pb-2">
        <div className="flex min-w-0 items-center gap-2 text-label text-muted-foreground">
          <button type="button" onClick={automationsBack} aria-label="Back to Automations" title="Back (Esc)" className="pressable -ml-2 flex h-7 shrink-0 items-center gap-1.5 px-2 hover:bg-fill-hover hover:text-foreground">
            <ArrowLeftIcon className="size-3.5" /> Automations
          </button>
          <span aria-hidden>/</span>
          <span className="truncate" title={project}>{projectName(project)}</span>
          <Popover open={settings} onOpenChange={setSettings}>
            <PopoverTrigger asChild>
              <button type="button" data-run-settings className="pressable ml-auto h-7 shrink-0 px-2 text-row hover:bg-fill-hover hover:text-foreground">Run settings</button>
            </PopoverTrigger>
            <PopoverContent aria-label="Run settings" align="end" className="max-h-[min(80vh,var(--radix-popover-content-available-height))] w-[min(620px,92vw)] gap-5 overflow-y-auto overscroll-contain p-5">
              <h2 className="text-title font-semibold wrap-anywhere">{definition.name}</h2>
              <AutomationFormView after={shown} nameOf={nameOf} cloudRegistered={local.cloudRegistered} inlineGate className="-mx-2" />
              {settings && next && definition.triggers.map((trigger, index) => trigger.kind === "schedule" ? (
                <Part key={index} title={`Upcoming runs · ${trigger.timezone}`}>
                  <ol data-next-runs className="flex flex-col gap-1 text-row">
                    {nextRuns(trigger.cron, trigger.timezone, 3, now).map(at => {
                      const localTime = runDateTime(at)
                      const scheduledTime = runDateTime(at, trigger.timezone)
                      return (
                        <li key={at} className="flex flex-wrap gap-x-3">
                          <span className="tabular">{localTime}</span>
                          {localTime !== scheduledTime ? <span className="text-muted-foreground">{scheduledTime}</span> : null}
                        </li>
                      )
                    })}
                  </ol>
                </Part>
              ) : null)}
              <Part title="Shared and local">
                {isUserAutomations(project) ? (
                  <p data-automation-page-yours className="text-label leading-relaxed text-muted-foreground">
                    {view.shipped
                      ? "This built-in automation uses your own settings. Turning it off stops automatic runs on all your devices."
                      : "Yours alone: it isn't in any project's files, and its runs work in a Chats folder of their own."}
                  </p>
                ) : (
                  <p className="text-label leading-relaxed text-muted-foreground">
                    Its definition is in <span className="font-mono">{projectName(project)}/.mako/automations.json</span>, committed with the repo. Whether it's on is yours alone and the same on all your devices: a clone never turns it on for anyone else, and a change to the file after you turned it on pauses it until you approve it.
                  </p>
                )}
              </Part>
            </PopoverContent>
          </Popover>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="min-w-0 flex-1 basis-48 wrap-anywhere text-figure font-semibold text-foreground" title={definition.id}>{definition.name}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 pr-1 text-label text-muted-foreground" title="On or off, on all your devices (T)">
              <Toggle label={`${definition.name} ${local.enabled ? "on" : "off"}`} on={local.enabled} onChange={() => void automations.setEnabled(project, id, !local.enabled)} />
              <span data-automation-switch-words>{local.enabled ? "On" : "Off"}</span>
            </label>
            <Action tone="tonal" data-automation-page-run onClick={() => void automations.runNow(project, id)} title="Run now (R)">
              <PlayIcon />
              Run now
            </Action>
            <Action tone="ghost" data-automation-page-edit onClick={() => editAutomation(project, id)} title="Edit (E)">
              <PencilLineIcon />
              Edit
              <Keys keys={["E"]} />
            </Action>
          </div>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="@container/detail flex w-full max-w-[1280px] flex-col gap-4 px-(--automation-gutter) pt-1 pb-10">
          <div className="flex max-w-[80ch] flex-col gap-3">
            <p className="line-clamp-3 text-ui leading-relaxed wrap-anywhere text-foreground">{definition.prompt.objective}</p>
            <RunsOnLine view={view} now={now} next={next} />
          </div>
          {tidy ? (
            <section className="max-w-[800px] bg-raised px-4 py-2" aria-label="Review suggestions">
              <TidyResults run={latest?.endedAt} />
              <p className="pb-1 text-label leading-relaxed text-muted-foreground">
                {next ? "Scheduled checks are on." : "No checks are scheduled to run. Run now checks once."}
                {definition.notificationDelivery === "silent" ? " New suggestions stay here." : " New suggestions appear in Inbox under Proposed."}
                {" Tidy never archives or deletes Threads. Marking one Done can remove its verified worktree and disposable scratch files on the owning device. Undo reopens the Thread but can’t restore deleted files."}
              </p>
            </section>
          ) : latest?.status === "completed" && latest.report?.items ? (
            <section className="max-w-[800px] bg-raised px-4" aria-label="Latest findings">
              <FindingsReview key={latest.occurrence} name={definition.name} report={latest.report} />
            </section>
          ) : null}
          {note ? (
            <p data-automation-page-note={note.tone} className={cn("flex max-w-[800px] items-start gap-2 bg-raised px-3.5 py-2.5 text-ui", note.tone === "caution" ? "text-caution" : note.tone === "negative" ? "text-negative" : "text-muted-foreground")}>
              {note.tone === "faint" ? <CloudIcon aria-hidden className="mt-1 size-3.5 shrink-0" /> : <TriangleAlertIcon aria-hidden className="mt-1 size-3.5 shrink-0" />}
              <span>
                {note.text}
                {view.standing === "paused" && approvedNow(view) ? <span className="text-muted-foreground"> Turning it on again clears this.</span> : null}
              </span>
            </p>
          ) : null}
          {local.enabled && !approvedNow(view) ? (
            <section data-automation-page-changed aria-label="Changed since you approved it" className="-mx-4 flex max-w-[832px] flex-col gap-3 bg-raised px-4 py-3.5">
              <h2 className="text-ui font-medium text-foreground">{local.approvedDefinition === undefined ? "Not yet approved: it runs nothing until you approve what it says" : "Changed since you approved it: it runs nothing until you approve what it says now"}</h2>
              <DefinitionChange change="update" before={local.approvedDefinition} after={shown} className="-mx-2 max-w-[816px]" />
              <div>
                <Action tone="tonal" data-automation-page-approve onClick={() => void automations.setEnabled(project, id, true, true)}>
                  Approve and turn on
                </Action>
              </div>
            </section>
          ) : null}
          {pending.map((proposal) => (
            <section key={proposal.id} aria-label="Proposed change" className="-mx-4 max-w-[832px] bg-raised px-4 py-3.5">
              <ProposalBlock proposal={proposal} onDecide={(approve) => automations.decide(proposal.id, approve).then(Boolean)} />
            </section>
          ))}

          <AccessLowered harness={definition.start.harness} access={definition.start.access} />
          <section aria-label="Runs" className="flex min-w-0 flex-col gap-2">
            <AutomationRuns week={<WeekLine week={view.week} />} key={runsKey(project, id)} project={project} id={id} harness={definition.start.harness} definition={definition} />
          </section>

          {!tidy && (
            <Part title="Notebook">
              <AutomationNotebook project={project} id={id} fingerprint={view.fingerprint} />
            </Part>
          )}

          {decided.length ? (
            <Part title="Earlier proposals" wide>
              <div className="flex flex-col gap-2">
                {decided.map((proposal) => (
                  <div key={proposal.id} className="bg-shell/55 px-3.5 py-3">
                    <ProposalBlock proposal={proposal} onDecide={async () => false} />
                  </div>
                ))}
              </div>
            </Part>
          ) : null}

          <div className="flex items-center gap-1.5">
            <Action tone="ghost" onClick={() => duplicateAutomation(project, id)}>
              <CopyIcon />
              Duplicate
              <Keys keys={["D"]} />
            </Action>
            {view.shipped ? null : <Action
              tone="danger"
              data-automation-page-delete
              onClick={() =>
                void automations.remove(project, id).then((removed) => {
                  if (removed) goAutomations({ kind: "list" })
                })
              }
            >
              <Trash2Icon />
              Delete
            </Action>}
          </div>
        </div>
      </div>
    </div>
  )
}

function Part({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title} className={cn("flex min-w-0 flex-col gap-2", !wide && "max-w-[760px]")}>
      <h2 className="text-ui font-semibold text-foreground">{title}</h2>
      {children}
    </section>
  )
}
