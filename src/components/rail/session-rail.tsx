import { pickedForSettle, settleRows, SETTLE_HINT, SHOW_THREADS_HINT, useRailRest } from "@/state/rail-settle"
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react"
import { ArchiveIcon, CheckIcon, ChevronDownIcon, ListChecksIcon, MailOpenIcon, XIcon } from "lucide-react"
import { mcpServerUnreachable } from "@mako/host/contracts/mcp-sign-ins"
import { AgentThreads } from "@/components/rail/agent-threads"
import { StoreFormatLine } from "@/components/shell/store-format-line"
import { SyncLine, TurnOnLine } from "@/components/rail/rail-cloud-lines"
import { McpSignInRailLine } from "@/components/settings/mcp-sign-ins"
import { UnopenedRailLine } from "@/components/settings/unopened-conversations"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Slot } from "@/extend/slot"
import { cn } from "@/lib/utils"
import { useCloudAccount, watchAccountDetail } from "@/state/cloud-account"
import { useMcpSignIns } from "@/state/mcp-sign-ins"
import { usePrefs } from "@/state/prefs"
import { archivePicked, clearPicked, markPickedDone, markPickedRead, useRailSelection } from "@/state/rail-selection"
import { putSetupChecklistAway, toggleSetupChecklist, useChecklistShown, useSetupSteps } from "@/state/setup-checklist"
import { useStoreFormats } from "@/state/store-formats"
import { threadStoreChanged } from "@/lib/store-formats"
import { railIssueCount } from "@/lib/rail-marks"

/**
 * The session rail is the conversations, then one footer: whose desk this is and, only while something wants a look,
 * a quiet "N to resolve" that opens each problem with the one action that fixes it. Finish setting up sits above the
 * footer until it's done or put away; Threads picked together swap the footer for what a selection can do.
 */
export function SessionRail() {
  const picked = useRailSelection((state) => state.picked.length)
  return (
    <aside className="flex h-full min-h-0 flex-col">
      <AgentThreads />
      <SetupChecklist />
      {picked ? (
        <SelectionBar count={picked} />
      ) : (
        <div data-rail-footer className="flex shrink-0 items-start">
          <div className="min-w-0 flex-1">
            <Slot name="rail.footer" />
          </div>
          <RailIssues />
        </div>
      )}
    </aside>
  )
}

/** While a newer Mako's Thread store is only read here: the rail still lists every Thread. */
function ThreadStoreLine() {
  const row = useStoreFormats((state) => threadStoreChanged(state.stores))
  return row ? <StoreFormatLine row={row} className="border-t border-hairline px-3 py-2" /> : null
}

/** The lines that once stacked over the footer, each with its own fix: the popover's content, and what's counted. */
function IssueLines() {
  return (
    <>
      <McpSignInRailLine />
      <SyncLine />
      <UnopenedRailLine />
      <TurnOnLine />
      <ThreadStoreLine />
    </>
  )
}

/** How many children a box draws: each problem line is one, and draws nothing once it's resolved. */
function useLineCount(): [(node: HTMLDivElement | null) => void, number] {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const [count, setCount] = useState(0)
  useLayoutEffect(() => {
    if (!node) return
    const read = () => setCount(node.childElementCount)
    read()
    const observer = new MutationObserver(read)
    observer.observe(node, { childList: true })
    return () => observer.disconnect()
  }, [node])
  return [setNode, count]
}

/**
 * "N to resolve": the problems once stacked over the footer, counted, each opening with the one action that fixes it.
 * Its dot is the attention violet only when the person must act (a server waits on their sign-in); otherwise grey.
 * Closed, the lines are drawn out of sight so the count is theirs; open, they're the popover's: never both.
 */
function RailIssues() {
  const [open, setOpen] = useState(false)
  const [measureHidden, hiddenLines] = useLineCount()
  const [measureShown, shownLines] = useLineCount()
  const servers = useMcpSignIns((state) => state.servers.filter((server) => server.way !== "settings" || !mcpServerUnreachable(server)).length)
  const signIns = useMcpSignIns((state) => state.servers.filter((server) => server.way !== "settings").length)
  const lines = open ? shownLines : hiddenLines
  // The MCP line names its first server and counts the rest: each is a problem of its own.
  const count = railIssueCount(lines, servers)
  const needsYou = signIns > 0
  return (
    <>
      {/* Closed, the lines are drawn out of sight, so the count is theirs; open, they're the popover's, drawn once. */}
      {open ? null : (
        <div ref={measureHidden} hidden aria-hidden>
          <IssueLines />
        </div>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          {/* The same box as the footer's first row (identity-row.tsx: 4px down, 32px tall), so the two centre together. */}
          <button
            type="button"
            data-rail-issues={count || undefined}
            data-needs-you={needsYou || undefined}
            aria-label={`${count} to resolve`}
            hidden={!count && !open}
            className="pressable mt-1 mr-2 flex h-8 shrink-0 items-center gap-2 px-2 text-label text-faint transition-colors duration-100 hover:bg-fill-hover hover:text-foreground aria-expanded:bg-fill-selected aria-expanded:text-foreground"
          >
            <span aria-hidden className={cn("size-1.5 rounded-full", needsYou ? "bg-attention" : "bg-foreground/35")} />
            <span className="tabular">{count} to resolve</span>
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="end" sideOffset={6} className="w-72 p-0">
          <div ref={measureShown} data-rail-issue-lines className="[&>*:first-child]:border-t-0">
            <IssueLines />
          </div>
        </PopoverContent>
      </Popover>
    </>
  )
}

function SettlePicked() {
  const picked = useRailSelection(state => state.picked)
  const visible = useRailRest(state => state.visible)
  const rows = pickedForSettle(picked, visible)
  const first = rows[0]
  if (!first) return null
  return (
    <button
      type="button"
      data-selection-action={first.settled ? "show-in-threads" : "fold-away"}
      title={first.settled ? SHOW_THREADS_HINT : SETTLE_HINT}
      className="pressable min-h-7 px-1 text-ui leading-4 text-balance text-foreground/80 hover:bg-fill-hover hover:text-foreground"
      onClick={() => {
        settleRows(rows)
        clearPicked()
      }}
    >
      {first.settled ? "Show in Threads" : "Fold away"}{rows.length < picked.length ? ` ${rows.length}` : ""}
    </button>
  )
}

/** While Threads are picked, the footer offers the actions they can take. */
function SelectionBar({ count }: { count: number }) {
  const eligible = useRailSelection(state => state.picked.filter(row => row.doneCandidate).length)
  return (
    <div data-selection-bar={count} role="toolbar" aria-label={`${count} selected`} className="@container/selection flex shrink-0 flex-wrap items-center gap-0.5 px-1 py-2">
      <span className="tabular min-w-0 flex-1 truncate pl-1 text-ui whitespace-nowrap text-foreground">{count} selected</span>
      <button type="button" data-selection-action="read" onClick={() => void markPickedRead()} title="Mark read  U" aria-label="Mark read" className="pressable flex size-7 shrink-0 items-center justify-center text-faint hover:bg-fill-hover hover:text-foreground">
        <MailOpenIcon className="size-3.5" />
      </button>
      <button type="button" data-selection-action="archive" onClick={() => void archivePicked()} title="Archive  E" aria-label="Archive" className="pressable flex h-7 shrink-0 items-center gap-1.5 px-1.5 text-ui text-foreground/80 hover:bg-fill-hover hover:text-foreground">
        <ArchiveIcon className="size-3.5 text-faint" /><span className="hidden @min-[230px]/selection:inline">Archive</span>
      </button>
      <button type="button" data-selection-action="clear" aria-label="Clear selection" title="Clear  Esc" onClick={clearPicked} className="pressable flex size-7 shrink-0 items-center justify-center text-faint hover:bg-fill-hover hover:text-foreground">
        <XIcon className="size-3.5" />
      </button>
      <div className="flex w-full items-center justify-around gap-1 empty:hidden">
        {eligible ? (
          <button type="button" data-selection-action="done" aria-label={`Mark ${eligible} as done`}
            title={`Mark ${eligible} as done across devices. Files stay in place.`}
            className="pressable min-h-7 leading-4 text-balance px-1 text-ui text-foreground hover:bg-fill-hover"
            onClick={() => void markPickedDone()}>
            Mark {eligible} as done
          </button>
        ) : null}
        <SettlePicked />
      </div>
    </div>
  )
}

/**
 * Finish setting up: what's left of a new desk, a step a row, each opening the place that does it. Folded, it's one
 * line with how far along; put away, it's in the palette and the account menu; done, it leaves for good.
 */
function SetupChecklist() {
  return useChecklistShown() ? <Checklist /> : null
}

function Checklist() {
  const steps = useSetupSteps()
  const open = usePrefs((prefs) => prefs.setupChecklist.open)
  const account = useCloudAccount((state) => (state.account?.state.status === "signed-in" ? state.account.state.account.id : undefined))
  // Whether a phone joined is read while the checklist shows.
  useEffect(() => (account ? watchAccountDetail("browsers", account) : undefined), [account])
  const done = steps.filter((step) => step.done).length
  return (
    <section data-setup-checklist={open ? "open" : "folded"} aria-label="Finish setting up" className="mx-2 mb-2 shrink-0 bg-surface">
      <div className="group/check flex h-8 items-center">
        <button type="button" onClick={toggleSetupChecklist} aria-expanded={open} className="pressable flex h-full min-w-0 flex-1 items-center gap-2 pr-1 pl-2 text-left">
          <ListChecksIcon className="size-[15px] shrink-0 stroke-[1.75] text-faint" />
          <span className="min-w-0 flex-1 truncate text-ui text-foreground/85">Finish setting up</span>
          <span data-setup-done={done} className="tabular text-label text-faint">
            {done} of {steps.length}
          </span>
          <ChevronDownIcon className={cn("size-3.5 text-faint transition-transform duration-200", open && "rotate-180")} />
        </button>
        <button
          type="button"
          aria-label="Put the checklist away"
          data-setup-put-away
          title="Put away. It stays in the palette and your account menu."
          onClick={putSetupChecklistAway}
          className="pressable mr-1 flex size-6 items-center justify-center text-faint opacity-0 transition-opacity group-hover/check:opacity-100 hover:bg-fill-hover hover:text-foreground focus-visible:opacity-100"
        >
          <XIcon className="size-3" />
        </button>
      </div>
      {open ? (
        <ol className="pb-1">
          {steps.map((step) => (
            <li key={step.id}>
              <StepRow id={step.id} done={step.done} onRun={step.run}>
                {step.label}
              </StepRow>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  )
}

function StepRow({ id, done, onRun, children }: { id: string; done: boolean; onRun: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      data-setup-step={id}
      data-done={done || undefined}
      disabled={done}
      onClick={onRun}
      className="pressable group/step flex h-7 w-full items-center gap-2 px-2 text-left hover:bg-fill-hover disabled:hover:bg-transparent"
    >
      <span className={cn("flex size-4 shrink-0 items-center justify-center rounded-full", done ? "bg-foreground/70" : "border border-foreground/25")}>
        {done ? <CheckIcon className="size-2.5 text-shell" strokeWidth={3} /> : null}
      </span>
      <span className={cn("min-w-0 flex-1 truncate text-ui", done ? "text-faint line-through decoration-foreground/20" : "text-foreground/80 group-hover/step:text-foreground")}>{children}</span>
    </button>
  )
}
