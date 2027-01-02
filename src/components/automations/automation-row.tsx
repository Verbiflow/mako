import { personNow } from "@/state/screen-origin"
import { memo } from "react"
import { z } from "zod"
import { CopyIcon, LaptopIcon, MoreHorizontalIcon, PencilLineIcon, PlayIcon, PowerIcon, Trash2Icon } from "lucide-react"
import { automationOwner, isUserAutomations, type AutomationElsewhere, type AutomationProposal, type AutomationView } from "@mako/host/contracts/automations"
import { ProposalBlock } from "@/components/automations/automation-proposal"
import { TRIGGER_ICONS } from "@/components/automations/trigger-icons"
import { placeName } from "@/lib/automation-placement-words"
import { Action, IconAction, Keys, Toggle } from "@/components/ui/kit"
import { ListRow, ROW_META } from "@/components/ui/list"
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu"
import { automationFix, type AutomationFix } from "@/lib/automation-fix"
import { nextRunOf, nextRunTitle, projectName, runAt, runStatus, shortTriggers, standingNote, triggersLine, whenAgo, whenAheadIn, PROPOSAL_CHANGE_WORDS, type RunTone } from "@/lib/automation-words"
import { cn } from "@/lib/utils"
import { ApexMark } from "@/components/ui/apex-mark"
import { useApexNamed } from "@/state/apexes"
import { automations } from "@/state/automations"
import { duplicateAutomation, editAutomation, rowKey, showAutomation } from "@/state/automations-view"

const DOT = {
  working: "bg-foreground/40",
  positive: "bg-positive",
  negative: "bg-negative",
  caution: "bg-caution",
  attention: "bg-attention",
  faint: "bg-foreground/25",
} satisfies Record<RunTone, string>

const FIX_TONE = { negative: "text-negative", attention: "text-attention", caution: "text-caution" } satisfies Record<AutomationFix["tone"], string>

interface NextWords {
  text: string
  /** The time in full, or what it waits on. */
  title?: string
}

/** Its next run in few words, or what it waits on instead. */
function nextWords(view: AutomationView, now: number): NextWords {
  if (view.standing === "paused") return { text: "Paused" }
  if (!view.local.enabled || view.standing === "off") return { text: "Off" }
  const next = nextRunOf(view, now)
  if (next) return { text: `Next ${whenAheadIn(next.at, next.zone, now)}`, title: nextRunTitle(next) }
  if (view.standing === "unsupported") return { text: "Unavailable" }
  return { text: "Enabled" }
}

/** The line under a row that needs the person: why, and the one action that fixes it. */
function FixLine({ fix }: { fix: AutomationFix }) {
  return (
    <span data-automation-fix={fix.tone} className="flex w-full min-w-0 items-center gap-2 pl-13">
      <span className={cn("line-clamp-2 min-w-0 max-w-[96ch] flex-1 wrap-anywhere text-label", FIX_TONE[fix.tone])} title={fix.text}>
        {fix.text}
      </span>
      <Action
        size="xs"
        tone="quiet"
        data-automation-fix-action={fix.action.kind}
        onClick={(event) => {
          event.stopPropagation()
          fix.action.run()
        }}
        className="ml-auto shrink-0 text-label"
      >
        {fix.action.label}
      </Action>
    </span>
  )
}

/** Keep the next trigger and the previous result visible even while the person uses the menu. */
export const AutomationRow = memo(function AutomationRow({ view, proposals, now, selected, reviewing, showProject, onSelect, onReview }: { view: AutomationView; proposals: readonly AutomationProposal[]; now: number; selected: boolean; reviewing: boolean; showProject: boolean; onSelect: (key: string) => void; onReview: (key: string) => void }) {
  const { definition, local, standing, project } = view
  const key = rowKey(project, definition.id)
  const Icon = TRIGGER_ICONS[definition.triggers.find((trigger) => trigger.kind !== "manual")?.kind ?? "manual"]
  const last = view.lastRun
  const lastStatus = last ? runStatus(last) : undefined
  const running = view.activeRun?.status === "fired"
  const off = !local.enabled
  const pending = proposals.filter((proposal) => proposal.status === "pending")
  const fix = automationFix(view, proposals, () => onReview(key))
  const next = nextWords(view, now)
  const note = standingNote(view)
  const home = local.switched?.home
  const device = definition.execution === "per-device" ? "Each device" : placeName(definition.start.place, home?.name)
  const tidy = isUserAutomations(project) && definition.id === "tidy-finished-work"
  const result = running ? "Running" : lastStatus?.label ?? "Never run"
  const owner = useApexNamed(automationOwner(definition))
  return (
    <div data-automation-key={key} data-automation-standing={running ? "running" : standing} className="flex flex-col">
      <ListRow
        rowKey={key}
        selected={selected}
        check={local.enabled ? { label: definition.name, revision: view.fingerprint } : undefined}
        data-automation-row={key}
        aria-label={[definition.name, triggersLine(definition), device, next.text, result].join(", ")}
        onClick={() => {
          onSelect(key)
          showAutomation(personNow(), project, definition.id)
        }}
        className="h-auto min-h-14 flex-wrap gap-x-2.5 gap-y-1 py-2"
      >
        <span className={cn("flex size-4 shrink-0 items-center justify-center", off ? "ml-6.5 text-faint" : "text-muted-foreground")}>
          <Icon aria-hidden className="size-3.5" />
        </span>
        <div className="grid min-w-0 flex-1 items-center gap-x-4 gap-y-0.5 @xl/list:grid-cols-[minmax(0,1fr)_10rem]">
          <div className="min-w-0">
            <div className="flex items-baseline gap-2">
              <span className={cn("truncate text-ui font-medium", off ? "text-muted-foreground" : "text-foreground")} title={definition.name}>{definition.name}</span>
              {showProject && !isUserAutomations(project) ? <span className={cn(ROW_META, "hidden max-w-32 @2xl/list:block")} title={project}>{projectName(project)}</span> : null}
              {owner ? (
                <span data-automation-owner={owner} className={cn(ROW_META, "hidden max-w-32 items-center gap-1 @2xl/list:flex")} title={`Its runs go to ${owner}`}>
                  <ApexMark className="size-3 shrink-0" />
                  <span className="truncate">{owner}</span>
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-1.5 text-label text-muted-foreground">
              <span className="truncate" title={note ? `${triggersLine(definition)}. ${note.text}` : triggersLine(definition)} data-automation-when>{shortTriggers(definition)}</span>
              <span aria-hidden className="text-faint">·</span>
              <span data-automation-device className="max-w-[50%] truncate" title={device}>{device}</span>
            </div>
          </div>
          <div className="tabular flex min-w-0 flex-wrap items-center gap-x-2 text-label @xl/list:flex-col @xl/list:items-end">
            <span className={cn("max-w-full truncate", off ? "text-faint" : standing === "paused" || standing === "unsupported" ? "text-caution" : "text-foreground")} title={next.title} data-automation-next>{next.text}</span>
            <span className="flex max-w-full items-center gap-1.5 text-muted-foreground" data-automation-last={running ? "fired" : last?.status ?? "never"} title={!running && last ? new Date(runAt(last)).toLocaleString() : undefined}>
              {running || lastStatus ? <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", running ? DOT.working : lastStatus && DOT[lastStatus.tone])} /> : null}
              <span className="truncate">{result}</span>
              {!running && last ? <span className="shrink-0 text-faint">{whenAgo(runAt(last), now)}</span> : null}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1 @xl/list:w-24 @xl/list:justify-end" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
          {isUserAutomations(project) ? (
            <span data-automation-row-switch className="flex items-center">
              <Toggle label={definition.name} on={local.enabled} onChange={() => void automations.setEnabled(project, definition.id, !local.enabled)} />
            </span>
          ) : null}
          <IconAction className="hidden opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 group-data-selected/row:opacity-100 pointer-coarse:opacity-100 @xl/list:flex" size="xs" label="Run now" keys={["R"]} data-automation-run-now onClick={() => void automations.runNow(project, definition.id)}>
            <PlayIcon />
          </IconAction>
          <RowMenu view={view} />
        </div>
        {tidy ? <p className="w-full pl-13 text-label text-muted-foreground">Suggests finished Threads. Marking them Done can remove worktrees and scratch files.</p> : null}
        {fix ? <FixLine fix={fix} /> : null}
      </ListRow>
      {reviewing
        ? pending.map((proposal) => (
            <div key={proposal.id} className="pt-1 pr-2 pb-3 pl-15">
              <ProposalBlock proposal={proposal} compact onDecide={(approve) => automations.decide(proposal.id, approve).then(Boolean)} />
            </div>
          ))
        : null}
    </div>
  )
})

function RowMenu({ view }: { view: AutomationView }) {
  const { project } = view
  const { id, name } = view.definition
  const on = view.local.enabled
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <button type="button" aria-label={`Actions for ${name}`} data-automation-menu className="pressable flex size-6 items-center justify-center text-faint hover:bg-fill-selected hover:text-foreground data-[state=open]:bg-fill-selected data-[state=open]:text-foreground">
          <MoreHorizontalIcon className="size-3.5" />
        </button>
      </MenuTrigger>
      <MenuContent align="end" className="min-w-48">
        <MenuItem data-automation-action="edit" onSelect={() => editAutomation(project, id)}>
          <PencilLineIcon className="size-3.5" />
          <span className="flex-1">Edit</span>
          <Keys keys={["E"]} />
        </MenuItem>
        <MenuItem data-automation-action="run" onSelect={() => void automations.runNow(project, id)}>
          <PlayIcon className="size-3.5" />
          <span className="flex-1">Run now</span>
          <Keys keys={["R"]} />
        </MenuItem>
        <MenuItem data-automation-action="toggle" onSelect={() => void automations.setEnabled(project, id, !on)}>
          <PowerIcon className="size-3.5" />
          <span className="flex-1">{on ? "Turn off" : "Turn on"}</span>
          <Keys keys={["T"]} />
        </MenuItem>
        <MenuItem data-automation-action="duplicate" onSelect={() => duplicateAutomation(project, id)}>
          <CopyIcon className="size-3.5" />
          Duplicate
        </MenuItem>
        {view.shipped ? null : (
          <>
            <MenuSeparator />
            <MenuItem data-automation-action="delete" className="text-negative" onSelect={() => void automations.remove(project, id)}>
              <Trash2Icon className="size-3.5" />
              <span className="flex-1">Delete</span>
              <Keys keys={["⌫"]} />
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  )
}

/** One whose definition is only on another device: its name, the device that runs it, and its one switch. */
export function ElsewhereRow({ automation }: { automation: AutomationElsewhere }) {
  const { key, id, name, on, paused, home } = automation
  return (
    <div data-automation-elsewhere={id} className="flex min-h-10 min-w-0 items-center gap-2.5 pr-2 pl-8.5">
      <span className={cn("flex size-4 shrink-0 items-center justify-center", on ? "text-muted-foreground" : "text-faint")}>
        <LaptopIcon aria-hidden className="size-3.5" />
      </span>
      <span className={cn("min-w-0 flex-1 truncate text-ui font-medium", on ? "text-foreground" : "text-foreground/60")}>{name}</span>
      <span className={cn("min-w-0 truncate text-label", on && paused ? "text-caution" : "text-faint")} title={paused}>
        {[home, !on ? "Off" : paused ? "Paused" : "On"].filter(Boolean).join(" · ")}
      </span>
      {on && paused ? (
        <Action size="xs" tone="quiet" className="text-label" onClick={() => void automations.setElsewhereEnabled(key, id, true)}>
          Turn on
        </Action>
      ) : null}
      <Toggle label={`${name} ${on ? "on" : "off"}`} on={on} onChange={() => void automations.setElsewhereEnabled(key, id, !on)} />
    </div>
  )
}

const NAMED = z.object({ name: z.string() })

/** A proposal to create one that doesn't exist yet: a row of its own; selected, the proposal opens under it. */
export function ProposedRow({ proposal, selected, reviewing, onSelect, onReview }: { proposal: AutomationProposal; selected: boolean; reviewing: boolean; onSelect: (key: string) => void; onReview: (key: string) => void }) {
  const named = NAMED.safeParse(proposal.after)
  const name = named.success ? named.data.name : proposal.automation
  const key = `proposed:${proposal.id}`
  return (
    <div data-automation-proposed={proposal.automation} className="flex flex-col">
      <ListRow rowKey={key} selected={selected} onClick={() => onSelect(key)} className="h-auto flex-wrap gap-y-0.5 py-2">
        <span className="ml-6.5 flex size-4 shrink-0 items-center justify-center">
          <span aria-hidden className="size-1.5 rounded-full bg-attention" />
        </span>
        <span className="min-w-0 flex-1 truncate text-ui font-medium text-foreground">{name}</span>
        <span className="shrink-0 text-label text-faint">New</span>
        <FixLine fix={{ text: PROPOSAL_CHANGE_WORDS.create, tone: "attention", action: { kind: "review", label: "Review proposal", run: () => onReview(key) } }} />
      </ListRow>
      {reviewing ? (
        <div className="pt-1 pr-2 pb-3 pl-15">
          <ProposalBlock proposal={proposal} compact onDecide={(approve) => automations.decide(proposal.id, approve).then(Boolean)} />
        </div>
      ) : null}
    </div>
  )
}
