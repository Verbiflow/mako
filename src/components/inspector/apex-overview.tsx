import { ExitScene } from "@/components/ui/exit"
import { useExit } from "@/components/ui/exit-motion"
import { Fragment, memo, useCallback, useMemo, useState, type ReactNode } from "react"
import { DIGEST_HEADINGS, PLAN_NEEDS_HEADING, withoutNew } from "@mako/host/contracts/apexes"
import { ApexDetails, NewSection, PlanNeeds, OverviewNotes } from "@/components/apexes/apex-overview-parts"
import { openPromoteApex, useApex, useApexElsewhere, useApexNews, usePlanNeedsCount, usePromoteOffered } from "@/state/apexes"
import { ChevronRightIcon, GitPullRequestDraftIcon, GitPullRequestIcon, ListTreeIcon } from "lucide-react"
import { LEAD_ROLE, APEX_WORD, FIN_WORD, finsWord, placeDevice } from "@mako/host/contracts/agents"
import { askWords, childStateOf, childWord, finGroup, finLine, landingLine, personQuestions, rollup, rollupLabel, sameRollup, type OpenAsk } from "@mako/host/contracts/children"
import { finTuningLine } from "@mako/host/contracts/fin-tuning"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { WindowedFins } from "@/components/inspector/overview-window"
import { harnessLabel } from "@/components/rail/harness-meta"
import { FinMark } from "@/components/stage/child-tabs"
import { SearchSelect } from "@/components/ui/search-select"
import { ApexMark } from "@/components/ui/apex-mark"
import { useTickingText } from "@/components/ui/second-clock"
import { FinAnswerButtons } from "@/components/viewer/fin-answer-buttons"
import { reviewProposal } from "@/components/composer/review-proposal"
import { useFinAnswer } from "@/components/viewer/use-fin-answer"
import { FinRowActions } from "@/components/viewer/fin-row-actions"
import { LandCancel } from "@/components/viewer/land-cancel"
import { HOVER_ROW, ROW_ON_SHELL } from "@/components/ui/row-actions"
import { FinContextMenu } from "@/components/apexes/fin-menu"
import { waitsOutside } from "@/lib/shiver-rows"
import { useHarnessIdentity } from "@/lib/harness-label"
import { cn } from "@/lib/utils"
import { stopFins } from "@/state/live-stop"
import { overviewSource } from "@/state/agents-offered"
import { stopCounts, threadRollup } from "@/state/apex-fins"
import { finActionOwner, useRailAcp } from "@/state/acp-state"
import {
  checksWords,
  foldKey,
  OVERVIEW_HEADINGS,
  OVERVIEW_SECTIONS,
  OVERVIEW_SHOWN,
  OVERVIEW_WINDOWED,
  overviewChildren,
  overviewPulls,
  sameFins,
  toggleOverviewFold,
  toggleOverviewOpened,
  notesKeeper,
  treeFins,
  useOverviewChildren,
  useOverviewFolds,
  useOverviewSection,
  type OverviewPull,
  type OverviewSection,
  type PullOwner,
} from "@/state/apex-overview"
import { desktop } from "@/state/desktop"
import { shallowEqual } from "@/state/store"
import { useWorktreeSummaries, useWorktrees } from "@/state/worktrees"
import { FinMovedLine } from "./fin-moved-line"
import { ApexQuiet } from "@/components/apexes/apex-quiet"
import { openElsewhere, useApexWorkedAt } from "@/state/apex-belonging"
import { useMinute } from "@/state/thread-sessions"
import { useAcp } from "@/state/acp-state"
import { FinSharingLine } from "./fin-sharing-line"

/**
 * The Overview of an Apex or of a Thread with Fins, what its right rail opens on: who needs the person, who failed, who
 * works, who waits, the tree's open pull requests and who's done. A section draws only while it holds something,
 * its first rows until it's opened further, and each reads its own Fins from the roster the window holds
 * (`useOverviewSection`): a Fin's step draws that Fin's row, and a token streaming anywhere draws nothing here. Only an
 * Apex the person made has its header, New, Between and the digest's words; a Thread with Fins is offered Make this an
 * Apex instead.
 */
export function ApexOverview({
  thread,
  conversation,
  apexTitle,
  open,
  onOpen,
}: {
  thread: string | undefined
  /** The Thread's conversation: its host answers the asks and stops the Fins, and its composer is the one addressed. */
  conversation: string | undefined
  apexTitle: string
  /** The Fin shown now, whose row is lit. */
  open?: string
  onOpen?: (agent: NativeAgent) => void
}) {
  const source = useRailAcp((state) => overviewSource(state, thread, conversation), shallowEqual)
  // Only a locally held Apex or one explicitly listed with its account plan has notes here.
  const listed = useApexElsewhere(thread)
  const notes = !source.remote || listed
  const deliberate = useApex(notes ? thread : undefined)
  const promotable = usePromoteOffered()
  const counts = useRailAcp((state) => thread ? threadRollup(state, thread) : rollup(overviewChildren(state, thread, conversation)), sameRollup)
  const stoppable = useRailAcp((state) => stopCounts(overviewChildren(state, thread, conversation)).reached)
  // Whoever keeps a plan: an Apex, or this Thread once it leads Fins.
  const keeper = notes ? notesKeeper(deliberate, thread, counts.total, apexTitle) : undefined
  const planNeedsCount = usePlanNeedsCount(keeper)
  const news = useApexNews(deliberate)
  const searchable = onOpen && source.rows > OVERVIEW_SHOWN
  return (
    <section data-apex-fins={counts.total} data-fin-counts={rollupLabel(counts)} data-deliberate-apex={deliberate ? "" : undefined} aria-label={`${apexTitle}'s ${FIN_WORD}s, ${rollupLabel(counts)}`} className="mb-1">
      {deliberate || searchable || counts.needs ? (
        <div className="flex flex-wrap items-center gap-x-1 px-2 py-1">
          <span data-child-group={counts.needs ? "needs" : undefined} className="mr-auto min-w-0 flex-1 truncate text-ui font-semibold text-foreground">
            {counts.needs ? "Needs you" : deliberate?.name}
          </span>
          {searchable ? <FindFin thread={thread} conversation={conversation} onOpen={onOpen} /> : null}
          {deliberate ? <ApexDetails key={deliberate.thread} apex={deliberate} /> : null}
        </div>
      ) : null}
      {!counts.total && !planNeedsCount && deliberate ? <p className="px-2 py-4 text-ui text-muted-foreground">No Fins yet.</p> : null}
      {source.rows < counts.total || source.capped ? (
        <p className="px-2 pb-1 text-label text-faint">
          {!source.rows ? "Only Fin counts are available." : source.rows < counts.total ? `Details available for ${source.rows} of ${counts.total} Fins.` : `The device lists up to ${source.rows} Fins.`}
          {source.remote && " Open this Thread on its device to see the full roster."}
        </p>
      ) : null}
      {OVERVIEW_SECTIONS.map((section) => (
        <Fragment key={section}>
          {section === "done" ? <PullsSection thread={thread} conversation={conversation} apexTitle={apexTitle} /> : null}
          <FinSection
            section={section}
            thread={thread}
            conversation={conversation}
            action={source.action}
            apexTitle={apexTitle}
            open={open}
            onOpen={onOpen}
            {...(deliberate && section === "working" && { label: DIGEST_HEADINGS.progress })}
            {...((section === "done" || section === "failed") && news.fresh.size > 0 && { omit: news.fresh })}
          />
          {keeper && section === "needs" ? <ListSection apex={keeper} count={planNeedsCount} /> : null}
          {deliberate && section === "working" ? <NewSection apex={deliberate} digest={news.digest} onOpen={onOpen} /> : null}
        </Fragment>
      ))}
      <OverviewQuiet thread={thread} conversation={conversation} name={deliberate?.name ?? apexTitle} />
      {!source.remote && !deliberate && conversation && counts.total > 0 && promotable ? <PromoteLine conversation={conversation} title={apexTitle} /> : null}
      {keeper ? <OverviewNotes key={keeper.thread} apex={keeper} deliberate={deliberate} /> : null}
      {stoppable && source.action ? <StopGroup key={`${source.action}:${stoppable}`} count={stoppable} conversation={source.action} title={apexTitle} /> : null}
    </section>
  )
}

/** Keep bulk stop away from answers, search and navigation. */
function StopGroup({ count, conversation, title }: { count: number; conversation: string; title: string }) {
  const [confirming, setConfirming] = useState(false)
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 px-2 text-label">
      {confirming ? (
        <>
          <p className="basis-full wrap-anywhere text-ui">Stop {finsWord(count)}? {title} keeps running.</p>
          <button type="button" onClick={() => setConfirming(false)} className="pressable h-8 px-2 hover:bg-fill-hover pointer-coarse:h-11">Cancel</button>
          <button type="button" onClick={() => { setConfirming(false); stopFins(conversation) }} className="pressable h-8 bg-negative/15 px-2 text-negative pointer-coarse:h-11">Stop all</button>
        </>
      ) : (
        <button type="button" onClick={() => setConfirming(true)} className="pressable h-8 text-muted-foreground hover:text-negative pointer-coarse:h-11">Stop all Fins…</button>
      )}
    </div>
  )
}

/** Only follow individual steps while searching. Folded and windowed rows stay where the person left them. */
function FindFin({ thread, conversation, onOpen }: {
  thread: string | undefined
  conversation: string | undefined
  onOpen: (agent: NativeAgent) => void
}) {
  const [searching, setSearching] = useState(false)
  const fins = useOverviewChildren(searching ? thread : undefined, searching ? conversation : undefined)
  const options = useMemo(() => fins.map((agent) => {
    const state = childStateOf(agent)
    const step = agent.child?.landing ? landingLine(agent.child.landing) : finLine(state)
    return { value: agent.nativeId, label: agent.title, detail: [childWord(state), step].filter(Boolean).join(" · ") }
  }), [fins])
  return (
    <SearchSelect
      label="Find a Fin"
      placeholder="Find Fin"
      searchPlaceholder="Search by name or status"
      emptyMessage="No matching Fins."
      className="h-6 pointer-coarse:h-11 shrink-0 bg-transparent px-1.5 text-label text-muted-foreground"
      value=""
      options={options}
      onOpenChange={setSearching}
      onChange={(id) => {
        const fin = fins.find((agent) => agent.nativeId === id)
        if (fin) onOpen(fin)
      }}
    />
  )
}

/** A Thread with Fins, not an Apex: the one way to make it one, in the Overview's own row language. */
function PromoteLine({ conversation, title }: { conversation: string; title: string }) {
  return (
    <button
      type="button"
      data-overview-promote
      title={`Give it a name, a description and a place in your ${APEX_WORD}es`}
      onClick={() => openPromoteApex(conversation, title)}
      className="pressable mt-1 flex h-7 w-full items-center gap-1.5 px-2 text-left text-label text-faint hover:bg-fill-hover hover:text-foreground"
    >
      <ApexMark className="size-3 shrink-0" />
      Make this an {APEX_WORD}…
    </button>
  )
}

/**
 * The plan's open Waiting on you lines, its to-dos and questions for the person, under their own heading and count
 * after Needs you, which counts Fins as every other surface does.
 */
function ListSection({ apex, count }: { apex: { thread: string; name: string }; count: number }) {
  if (!count) return null
  return (
    <div data-overview-section="list">
      <h3 data-child-group="list" className="mt-5 mb-1 px-2 text-ui font-semibold">{PLAN_NEEDS_HEADING}</h3>
      <PlanNeeds apex={apex} />
    </div>
  )
}

/** When the Apex was last worked and where its latest work is, read from what this window holds of it. */
function OverviewQuiet({ thread, conversation, name }: { thread: string | undefined; conversation: string | undefined; name: string }) {
  const promptedAt = useAcp((state) => (conversation ? state.conversations[conversation]?.promptedAt : undefined))
  const now = useMinute()
  const workedAt = useApexWorkedAt(thread, promptedAt)
  return <ApexQuiet thread={thread} name={name} workedAt={workedAt} now={now} onOpen={openElsewhere} />
}

/**
 * A section's heading: its name and a quiet count, the rail's own row height. Pressing it folds the section, kept for
 * the Thread while the window is.
 */
export function OverviewHeading({ id, label, count, folded, onToggle }: { id: string; label: string; count: number; folded: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      data-child-group={id}
      aria-expanded={!folded}
      onClick={onToggle}
      className="pressable mt-2 flex h-8 pointer-coarse:h-11 w-full items-center gap-1.5 px-2 text-left text-label text-muted-foreground hover:bg-fill-hover"
    >
      <span className={cn("font-semibold", id === "failed" ? "text-negative" : "text-foreground")}>{label}</span>
      {count ? <span className="tabular">{count}</span> : null}
      <ChevronRightIcon
        aria-hidden
        className={cn("ml-auto size-3 shrink-0 transition-transform duration-150 ease-[var(--ease-out)]", !folded && "rotate-90")}
      />
    </button>
  )
}

/** The line under a section's first rows that opens the rest, and puts them away again. */
export function OverviewMore({ rest, opened, onToggle }: { rest: number; opened: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      data-overview-more={opened ? "opened" : rest}
      aria-expanded={opened}
      onClick={onToggle}
      className="pressable flex h-7 pointer-coarse:h-11 w-full items-center px-2 pl-[2.125rem] text-left text-label text-faint hover:bg-fill-hover hover:text-muted-foreground"
    >
      <span className="tabular">{opened ? "Show fewer" : `Show ${rest} more`}</span>
    </button>
  )
}

const FinSection = memo(function FinSection({
  section,
  action,
  thread,
  conversation,
  apexTitle,
  open,
  onOpen,
  label,
  omit,
}: {
  section: OverviewSection
  action: string | undefined
  thread: string | undefined
  conversation: string | undefined
  apexTitle: string
  open?: string
  onOpen?: (agent: NativeAgent) => void
  /** A deliberate Apex's own word for the section ("In progress"). */
  label?: string
  /** Fins New draws for now (`useApexNews`): left out here until they've been read. */
  omit?: ReadonlySet<string>
}) {
  const all = useOverviewSection(thread, section, conversation)
  const fins = useMemo(() => (omit ? withoutNew(all, omit) : all), [all, omit])
  const key = foldKey(thread ?? conversation, section)
  const limit = section === "needs" ? 3 : OVERVIEW_SHOWN
  const collapsible = section !== "needs" && (section === "done" || fins.length > limit)
  const folded = useOverviewFolds((state) => collapsible && Boolean(state.folded[key]))
  const opened = useOverviewFolds((state) => Boolean(state.opened[key]))
  const shown = useMemo(() => (opened || fins.length <= limit ? fins : fins.slice(0, limit)), [fins, opened, limit])
  const row = useCallback(
    (agent: NativeAgent) => <FinRow key={agent.nativeId} agent={agent} conversation={action} apexTitle={apexTitle} onOpen={onOpen} lit={agent.child?.thread === open} />,
    [action, apexTitle, onOpen, open]
  )
  if (!fins.length) return null
  return (
    <div data-overview-section={section}>
      {collapsible ? (
        <OverviewHeading id={section} label={label ?? OVERVIEW_HEADINGS[section]} count={fins.length} folded={folded} onToggle={() => toggleOverviewFold(key)} />
      ) : section !== "needs" ? (
        <h3 data-child-group={section} className={cn("mt-4 mb-1 px-2 text-ui font-semibold", section === "failed" && "text-negative")}>{label ?? OVERVIEW_HEADINGS[section]}</h3>
      ) : null}
      {folded ? null : (
        // A Fin that leaves the section (answered, finished, stopped) goes and those under it come up (`exit.tsx`);
        // showing more or fewer is another view of it, and a window of many draws its rows as it scrolls.
        <ExitScene scene={opened ? "opened" : "first"} quiet={shown.length > OVERVIEW_WINDOWED}>
          {shown.length > OVERVIEW_WINDOWED ? <WindowedFins fins={shown} row={row} /> : shown.map(row)}
          {fins.length > limit ? <OverviewMore rest={fins.length - limit} opened={opened} onToggle={() => toggleOverviewOpened(key)} /> : null}
        </ExitScene>
      )}
    </div>
  )
})

/**
 * A decision comes before the Fin that asked it. Each answer stays keyed to its own question. Other rows
 * name the Fin and show its latest step, with elapsed time only where a wait or a quiet turn needs it.
 * Memoized on its entry, which the roster keeps while it's unchanged.
 */
const FinRow = memo(function FinRow({
  agent,
  conversation,
  apexTitle,
  onOpen,
  lit = false,
  nested = false,
}: {
  agent: NativeAgent
  conversation: string | undefined
  apexTitle: string
  onOpen?: (agent: NativeAgent) => void
  lit?: boolean
  nested?: boolean
}) {
  useHarnessIdentity()
  const state = childStateOf(agent)
  const group = finGroup(agent)
  const needs = group === "needs"
  const questions = needs ? personQuestions(agent) : []
  const quiet = state.kind === "working" && state.quiet !== undefined
  // "Waiting on acme/app#371 checks · 12m", "Quiet 18m · …": the same words for a whole minute, so the row draws once a minute.
  const landing = agent.child?.landing
  const ticking = (waitsOutside(state) && !landing) || quiet
  const ticked = useTickingText(ticking, (now) => (ticking ? (finLine(state, now) ?? "") : ""))
  const line = landing ? landingLine(landing) : (ticking ? ticked : finLine(state)) || childWord(state)
  const where = agent.child?.place === "cloud" ? "cloud" : placeDevice(agent.child?.place)
  const tip = [
    childWord(state),
    harnessLabel(agent.provider),
    agent.runsOn ? finTuningLine(agent.runsOn) : agent.model,
    agent.usage?.toolUses !== undefined ? `${agent.usage.toolUses} ${agent.usage.toolUses === 1 ? "tool use" : "tool uses"}` : undefined,
    agent.runsOn?.rule ? `started by your rule: ${agent.runsOn.rule}` : undefined,
    agent.child?.proceed ? `started on files another ${FIN_WORD} edits: ${agent.child.proceed}` : undefined,
    // Where it runs when that isn't here, and why Mako put it there when the Thread that started it named no place.
    where ? (agent.child?.placedBecause ? `ran ${agent.child.placedBecause}` : `on ${where}`) : undefined,
  ].filter(Boolean).join(" · ")
  const exit = useExit<HTMLDivElement>(`overview-fin:${group}:${agent.nativeId}`)
  return (
    <div ref={exit} className={cn("contain-turn relative", needs && "pb-4", nested && "ml-5")}>
      <div data-selected={lit || undefined} className={cn(HOVER_ROW, ROW_ON_SHELL, "flex")}>
      <FinContextMenu agent={agent} apex={{ conversation }} apexTitle={apexTitle} nested={nested}>
        <button
          type="button"
          data-child-row={agent.child?.thread}
          data-child-state={state.kind}
          data-overview-ask={needs ? (questions[0]?.ask?.kind ?? "question") : undefined}
          aria-current={lit || undefined}
          title={tip}
          onClick={() => onOpen?.(agent)}
          className="pressable flex min-w-0 flex-1 items-start gap-2 py-1.5 pr-10 pl-2 text-left"
        >
          {needs ? null : (
            <span className="flex h-5 w-[1.125rem] shrink-0 items-center justify-center">
              <FinMark agent={agent} state={state} read cut={lit ? "var(--raised)" : "var(--shell)"} />
            </span>
          )}
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            {questions[0] ? <span className="wrap-anywhere text-ui leading-normal font-medium whitespace-pre-wrap text-foreground pointer-coarse:text-prose">{askWords(questions[0])}</span> : null}
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <span className={cn("min-w-0 flex-1", needs ? "wrap-anywhere text-label text-muted-foreground" : "truncate text-ui text-foreground")}>{agent.title}</span>
              {where ? <span data-fin-place={where} className="wrap-anywhere text-label text-muted-foreground">{where}</span> : null}
            </span>
            {needs ? null : <span className={cn("text-label text-muted-foreground", state.kind === "queued" && state.evidence ? "wrap-anywhere" : group === "failed" || group === "queued" || group === "idle" || waitsOutside(state) ? "line-clamp-2 wrap-anywhere" : "truncate")}>{line}</span>}
            <FinMovedLine agent={agent} />
            <FinSharingLine agent={agent} />
            {agent.runsOn?.note ? (
              <span data-fin-fell-back className="truncate text-label text-caution" title={agent.runsOn.note}>
                {agent.runsOn.note}
              </span>
            ) : null}
          </span>
        </button>
      </FinContextMenu>
      <FinRowActions agent={agent} conversation={conversation} menu always={quiet || Boolean(landing)} />
      {landing ? <LandCancel agent={agent} conversation={conversation} className="mt-0.5 self-start" /> : null}
      </div>
      {questions.map((question, index) => (
        <FinQuestion first={index === 0} key={question.ask?.id ?? question.question} agent={agent} question={question} conversation={conversation} apexTitle={apexTitle} />
      ))}
      {agent.role === LEAD_ROLE && agent.child ? <FinsOfFin thread={agent.child.thread} apexTitle={apexTitle} onOpen={onOpen} /> : null}
    </div>
  )
})

/** Key the field and the pending answer together so neither follows another question when the roster changes. */
function FinQuestion({ first, agent, question, conversation, apexTitle }: { first: boolean; agent: NativeAgent; question: OpenAsk; conversation?: string; apexTitle: string }) {
  const { sent, send } = useFinAnswer(agent, conversation, question)
  const label = askWords(question)
  return (
    <div role="group" aria-label={label} data-overview-question={question.ask?.id} className="space-y-2 px-2 pt-1">
      {first ? null : <p className="wrap-anywhere text-ui leading-normal font-medium whitespace-pre-wrap text-foreground pointer-coarse:text-prose">{label}</p>}
      {conversation && question.ask ? <FinAnswerButtons agent={agent} ask={question.ask} apexTitle={apexTitle} sent={sent} send={send} onReview={reviewProposal} /> : null}
    </div>
  )
}

/** A Fin that leads Fins of its own: they fold under it, closed until asked, counted as its badge counts them. */
function FinsOfFin({ thread, apexTitle, onOpen }: { thread: string; apexTitle: string; onOpen?: (agent: NativeAgent) => void }) {
  const children = useOverviewChildren(thread)
  const conversation = useRailAcp(state => finActionOwner(state, thread))
  const [open, setOpen] = useState(false)
  if (!children.length) return null
  return (
    <div className="mb-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="pressable ml-[1.75rem] flex items-center gap-1 px-1.5 py-0.5 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground"
      >
        <ChevronRightIcon className={cn("size-3 transition-transform duration-150", open && "rotate-90")} />
        <ListTreeIcon aria-hidden className="size-3" />
        {finsWord(children.length)}
      </button>
      <ExitScene scene={open ? "open" : "folded"}>
        {open ? children.slice(0, OVERVIEW_WINDOWED).map((agent) => <FinRow key={agent.nativeId} agent={agent} conversation={conversation} apexTitle={apexTitle} onOpen={onOpen} nested />) : null}
      </ExitScene>
    </div>
  )
}

/** The tree's open pull requests, from the worktree summaries the rail already keeps and what the Fins say they wait on. */
function PullsSection({ thread, conversation, apexTitle }: { thread: string | undefined; conversation: string | undefined; apexTitle: string }) {
  const fins = useRailAcp((state) => (thread ? treeFins(state, thread) : overviewChildren(state, thread, conversation)), sameFins)
  const worktrees = useWorktrees((state) => state.worktrees)
  const summaries = useWorktreeSummaries((state) => state.byPath)
  const pulls = useMemo(() => {
    const owners: PullOwner[] = [...(thread ? [{ thread, title: apexTitle }] : []), ...fins.flatMap((agent) => (agent.child ? [{ thread: agent.child.thread, title: agent.title, agent }] : []))]
    return overviewPulls(owners, worktrees, summaries)
  }, [thread, apexTitle, fins, worktrees, summaries])
  const key = foldKey(thread ?? conversation, "pulls")
  const folded = useOverviewFolds((state) => Boolean(state.folded[key]))
  const opened = useOverviewFolds((state) => Boolean(state.opened[key]))
  if (!pulls.length) return null
  const shown = opened ? pulls : pulls.slice(0, OVERVIEW_SHOWN)
  return (
    <div data-overview-section="pulls">
      <OverviewHeading id="pulls" label="Pull requests" count={pulls.length} folded={folded} onToggle={() => toggleOverviewFold(key)} />
      {folded ? null : (
        <>
          {shown.map((pull) => <PullRow key={pull.key} pull={pull} />)}
          {pulls.length > OVERVIEW_SHOWN ? <OverviewMore rest={pulls.length - OVERVIEW_SHOWN} opened={opened} onToggle={() => toggleOverviewOpened(key)} /> : null}
        </>
      )}
    </div>
  )
}

/** One pull request: its number, its title (or who waits on it), and how its checks stand. It opens on GitHub. */
const PullRow = memo(function PullRow({ pull }: { pull: OverviewPull }) {
  const Icon = pull.draft ? GitPullRequestDraftIcon : GitPullRequestIcon
  const checks = checksWords(pull.checks)
  const waits = pull.until ? `${pull.owner} waits on its ${pull.until}` : undefined
  const words = pull.title ?? pull.owner
  const tip = [`${pull.repository ?? ""}#${pull.number}${pull.title ? ` ${pull.title}` : ""}`, pull.title ? pull.owner : undefined, pull.title ? waits : undefined, checks || undefined].filter(Boolean).join("\n")
  const body: ReactNode = (
    <>
      <span className="flex h-5 w-[1.125rem] shrink-0 items-center justify-center text-muted-foreground">
        <Icon aria-hidden className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-ui font-medium text-foreground">{words}</span>
        <span className="flex flex-wrap items-baseline gap-x-2 text-label text-muted-foreground">
          <span className="tabular max-w-full truncate">{pull.repository?.split("/").at(-1)}#{pull.number}</span>
          {pull.draft ? <span>Draft</span> : null}
          {checks ? <span className={cn(pull.checks === "failed" && "text-negative")}>{checks}</span> : null}
          {waits ? <span className="wrap-anywhere">{waits}</span> : null}
        </span>
      </span>
    </>
  )
  const url = pull.url
  if (!url) return <div data-overview-pull={pull.key} title={tip} className="contain-turn flex items-start gap-2 px-2 py-1.5">{body}</div>
  return (
    <button type="button" data-overview-pull={pull.key} title={tip} onClick={() => void desktop.openUrl(url)} className="pressable contain-turn flex w-full items-start gap-2 px-2 py-1.5 text-left hover:bg-fill-hover">
      {body}
    </button>
  )
}, (before, after) => shallowEqual(before.pull, after.pull))
