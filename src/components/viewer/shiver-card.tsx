import { discussionBack, useDiscussionReturn } from "./discussion-return"
import { LimitNoticeRow } from "./limit-notice"
import {
  lazy,
  memo,
  Suspense,
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { FinRowActions } from "@/components/viewer/fin-row-actions"
import { LandCancel } from "@/components/viewer/land-cancel"
import { HOVER_ROW } from "@/components/ui/row-actions"
import { FinAnswerButtons } from "@/components/viewer/fin-answer-buttons"
import { AsideAsks } from "@/components/viewer/aside-asks"
import { reviewProposal } from "@/components/composer/review-proposal"
import { useFinAnswer } from "@/components/viewer/use-fin-answer"
import { useRowRef } from "@/lib/virtual-row-ref"
import { useVirtualRows } from "@/lib/virtual-rows"
import { finMoved } from "@/state/fin-moved"
import {
  ArrowRightLeftIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  CornerUpLeftIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  ClockIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  MessageSquareIcon,
  Undo2Icon,
  MessagesSquareIcon,
  SquareIcon,
} from "lucide-react"
import { askWords, childGroup, childStateOf, finLine, landingLine, openAsk, rollupLabel, rollupLine, stoodFor, timeWords, type OpenAsk } from "@mako/host/contracts/children"
import { FIN_WORD, finsWord } from "@mako/host/contracts/agents"
import { isLimitAsk } from "@mako/host/contracts/fin-fallback"
import type { DeliveryPull, FinDelivery } from "@mako/host/contracts/fin-delivery"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { buildRows, openWorkIndex, shiverRowKey, waitsOutside, workJump, type ShiverRow } from "@/lib/shiver-rows"
import { FinMark } from "@/components/stage/child-tabs"
import { NOT_OPENABLE } from "@/components/rail/apex-asks"
import { RoutedOpenContext } from "@/components/transcript/routed-open"
import { LiveMark } from "@/components/ui/live-mark"
import { useTickingText } from "@/components/ui/second-clock"
import { useHarnessIdentity } from "@/lib/harness-label"
import { ASK_TOUCH } from "@/lib/ask-card"
import { cn } from "@/lib/utils"
import { finActionOwner, useAcp, useRailAcp } from "@/state/acp-state"
import { stopFins } from "@/state/live-stop"
import { scopedAcp, TranscriptPaneContext, useConversationScope } from "@/state/conversation-scope"
import { useThreads } from "@/state/threads"
import {
  apexConversation,
  openFinInApex,
  useFinOpenable,
  stopCounts,
  threadRollup,
  useThreadAsks,
  useThreadChildren,
} from "@/state/apex-fins"
import { mountShiverCard, unmountShiverCard } from "@/state/shiver-card-view"

const ShiverConversation = lazy(() => import("./shiver-conversation"))

function ConversationButton({ thread, conversation, title, compact }: { thread: string; conversation: string; title: string; compact: boolean }) {
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button ref={anchor} type="button" aria-label="Shiver conversation and decisions" title="Shiver conversation and decisions"
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
        className={cn("pressable flex h-7 shrink-0 items-center justify-center gap-1 px-2 text-label text-foreground hover:bg-fill-hover", ASK_TOUCH)}>
        <MessagesSquareIcon aria-hidden className="size-3.5" />{compact ? null : "Discuss & review"}
      </button>
      {open ? <Suspense fallback={<span role="status" className="sr-only">Opening conversation</span>}>
        <ShiverConversation scope={{ thread, conversation }} title={title} anchor={anchor} close={() => setOpen(false)} />
      </Suspense> : null}
    </>
  )
}

const HEADINGS = { needs: "Needs you", working: "In progress", idle: "Open work" }

/** An Apex's name as its Thread's title, read the same way the Agents panel does. */
function useApexCardTitle(thread: string | undefined): string {
  const listed = useThreads((state) =>
    thread
      ? state.threads.find((ref) => ref.threadId === thread)?.title
      : undefined
  )
  const live = useAcp((state) =>
    thread ? apexConversation(state, thread)?.title : undefined
  )
  return listed ?? live ?? "This Thread"
}

/** A Fin needing the person: its question or command, its options as buttons, the recommended one first and labelled. */
export const NeedsRow = memo(function NeedsRow({
  agent,
  question,
  continuation,
  apex,
  apexTitle,
  onOpen,
  compact,
}: {
  agent: NativeAgent
  continuation?: boolean
  question?: OpenAsk
  apex?: string
  apexTitle: string
  onOpen: (agent: NativeAgent) => void
  compact?: boolean
}) {
  useHarnessIdentity()
  const state = childStateOf(agent)
  const openable = useFinOpenable(agent)
  const open = question ?? openAsk(state)
  const { sent, send } = useFinAnswer(agent, apex, open)
  if (!open || !agent.child) return null
  const ask = open.ask
  return (
    <div
      data-shiver-row={continuation ? undefined : agent.child.thread}
      data-child-group="needs"
      data-fin-ask={ask?.kind}
      data-fin-decision={open.done || undefined}
      data-fin={agent.child.thread}
      aria-busy={sent ? true : undefined}
      className="bg-[color-mix(in_oklab,var(--attention)_8%,var(--raised))] px-3 py-2.5 shadow-[inset_2px_0_0_var(--attention)]"
    >
      {compact ? <p className="wrap-anywhere text-prose leading-normal font-medium whitespace-pre-wrap text-foreground">{askWords(open)}</p> : null}
      {!continuation && <div className="flex items-center gap-2">
        {compact ? null : <FinMark agent={agent} state={state} cut="var(--raised)" />}
        <button
          type="button"
          onClick={() => onOpen(agent)}
          data-openable={openable}
          aria-disabled={openable ? undefined : true}
          title={openable ? undefined : NOT_OPENABLE}
          className={cn("pressable min-w-0 hover:underline", compact ? "wrap-anywhere text-left text-ui text-muted-foreground" : "truncate text-ui font-medium text-foreground", !openable && "cursor-default opacity-60 hover:no-underline")}
        >
          {agent.title}
        </button>
      </div>}
      {compact ? null : <p className="mt-1.5 pl-7 text-ui break-words text-foreground/90">{askWords(open)}</p>}
      {apex && ask ? <FinAnswerButtons agent={agent} ask={ask} apexTitle={apexTitle} sent={sent} send={send} hint={!compact} onReview={reviewProposal} className={compact ? undefined : "mt-2 pl-7"} /> : null}
    </div>
  )
})

/**
 * The time on a row: how long the Fin has stood as it does (`since`), a working
 * one's current turn and never its age. The shared clock ticks once a second; a
 * minute or an hour is the same string for that whole stretch, so the row's
 * label doesn't repaint on the seconds in between.
 */
export const ShiverElapsed = memo(function ShiverElapsed({
  agent,
  end = false,
  className,
}: {
  agent: NativeAgent
  /** The row's trailing slot, which its actions take under the pointer (`data-row-end`). */
  end?: boolean
  className?: string
}) {
  const since = agent.since
  const stood = useTickingText(since !== undefined, (now) =>
    since === undefined ? "" : stoodFor(now - since)
  )
  const { time, title } = timeWords(childStateOf(agent), stood)
  if (!time) return null
  return <span title={title} data-row-end={end || undefined} className={cn("tabular shrink-0", className)}>{time}</span>
})

const STAGES = {
  draft: "Draft", open: "Open", checks: "Checks running", failed: "Checks failed",
  review: "Needs review", changes: "Changes requested", queued: "Last seen queued",
  requested: "Merge requested", waiting: "Waiting to merge", returned: "Returned for review",
  changed: "Head changed", unknown: "Status unknown", closed: "Closed", merged: "Merged",
} satisfies Record<DeliveryPull["stage"], string>

function StageIcon({ stage }: { stage: DeliveryPull["stage"] }) {
  switch (stage) {
    case "draft": return <CircleDashedIcon aria-hidden className="size-3.5" />
    case "checks": case "waiting": return <ClockIcon aria-hidden className="size-3.5" />
    case "failed": case "changes": case "changed": return <CircleAlertIcon aria-hidden className="size-3.5" />
    case "queued": case "requested": return <GitMergeIcon aria-hidden className="size-3.5" />
    case "returned": return <Undo2Icon aria-hidden className="size-3.5" />
    case "review": return <MessageSquareIcon aria-hidden className="size-3.5" />
    default: return <GitPullRequestIcon aria-hidden className="size-3.5" />
  }
}

const observedTime = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })

function stageLabel(pull: DeliveryPull) {
  if (pull.stage !== "queued" || pull.at === undefined) return STAGES[pull.stage]
  // A time and its day period belong on one line, even beside two phone controls.
  const stamp = observedTime.formatToParts(pull.at).map((part, index, parts) =>
    part.type === "literal" && parts[index + 1]?.type === "dayPeriod" ? part.value.replace(/\s/g, "\u00a0") : part.value
  ).join("")
  return `Queued · ${stamp}`
}

function PullLink({ pull }: { pull: DeliveryPull }) {
  const label = `${pull.repository}#${pull.number} · ${STAGES[pull.stage]}${pull.at === undefined ? "" : ` · ${observedTime.format(pull.at)}`}`
  return (
    <a href={`https://github.com/${pull.repository}/pull/${pull.number}`} target="_blank" rel="noreferrer noopener"
      title={label} aria-label={label} className="flex min-h-8 shrink-0 items-center gap-1 px-1.5 text-label text-muted-foreground hover:text-foreground hover:underline pointer-coarse:min-h-11">
      <StageIcon stage={pull.stage} />#{pull.number}
    </a>
  )
}

const HANDOFF = {
  sending: "Delivery pending",
  uncertain: "Verify delivery",
  blocked: "Delivery blocked",
  unresolved: "Delivery unresolved",
} satisfies Record<NonNullable<FinDelivery["handoff"]>, string>

function deliveryLine(delivery: FinDelivery) {
  if (delivery.discussion) return delivery.discussion.action
  if (delivery.handoff) return HANDOFF[delivery.handoff]
  const first = delivery.pulls[0]
  return [first && stageLabel(first), delivery.actions ? delivery.actions === 1 ? "Open handoff" : `${delivery.actions} open handoffs` : ""].filter(Boolean).join(" · ")
}

function DeliveryLinks({ delivery, detail = false, compact }: { delivery: FinDelivery; detail?: boolean; compact?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const [first, ...rest] = delivery.pulls
  const more = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (expanded) more.current?.scrollIntoView({ block: "nearest" })
  }, [expanded])
  return (
    <div className={compact ? "contents" : "flex shrink-0 flex-col items-end text-label text-muted-foreground"}>
      <div className="flex max-w-full items-center text-label text-muted-foreground">
        {detail && deliveryLine(delivery)}
        {first && <PullLink pull={first} />}
        {rest.length > 0 && <button type="button" aria-expanded={expanded} aria-label="More pull requests" onClick={() => setExpanded(!expanded)}
          className="pressable min-h-8 min-w-8 hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11">+{rest.length}</button>}
      </div>
      {expanded && rest.map((pull, index) => (
        <div ref={index === 0 ? more : undefined} key={`${pull.repository}#${pull.number}`} className="flex w-full items-center justify-end text-label text-muted-foreground">
          {stageLabel(pull)}<PullLink pull={pull} />
        </div>
      ))}
    </div>
  )
}

/** Working, queued, failed or done: one line, its mark, title, current line and time. */
export const ShiverLineRow = memo(function ShiverLineRow({
  agent,
  onOpen,
  conversation,
  lands = conversation,
  compact,
}: {
  agent: NativeAgent
  onOpen: (agent: NativeAgent, source?: HTMLButtonElement, keyboard?: boolean) => void
  /** The Apex's conversation, for the row's actions; none where the window can't act on its Fins (the web's). */
  conversation?: string
  /** The Apex's conversation wherever the row is, for the Cancel of a pull request Mako is landing. */
  lands?: string
  compact?: boolean
}) {
  useHarnessIdentity()
  const state = childStateOf(agent)
  const openable = useFinOpenable(agent)
  const group = childGroup(state)
  const landing = agent.child?.landing
  const waiting = waitsOutside(state) && !landing
  const quiet = state.kind === "working" && state.quiet !== undefined
  // "Waiting on acme/app#371 checks · 12m", "Quiet 18m · …": the same string for a whole minute, so the row repaints once a minute.
  const ticking = waiting || quiet
  const waited = useTickingText(ticking, (now) => (ticking ? finLine(state, now) ?? "" : ""))
  const leadQuestion = openAsk(state)
  const delivery = agent.child?.delivery
  const discussion = !leadQuestion && delivery?.discussion
  const remaining = delivery ? delivery.actions - 1 : 0
  const line = leadQuestion ? finLine(state) : delivery ? deliveryLine(delivery) : landing ? landingLine(landing) : ticking ? waited : finLine(state)
  const evidence = state.kind === "queued" ? state.evidence : undefined
  const lead = leadQuestion?.on === "lead"
  const moved = finMoved(agent)
  const sharing = agent.child?.sharing
  // With actions the fill is the whole row's (`HOVER_ROW`), so it spans them too; alone (the web's, a phone's) the button lights itself.
  const acts = Boolean(conversation && !compact)
  const row = (
    <button
      type="button"
      data-shiver-row={agent.child?.thread}
      data-child-group={group}
      data-discussion={discussion ? true : undefined}
      data-child-state={state.kind}
      data-quiet={quiet || undefined}
      data-openable={openable}
      aria-disabled={openable ? undefined : true}
      title={evidence ?? (openable ? undefined : NOT_OPENABLE)}
      onClick={event => onOpen(agent, discussion && openable ? event.currentTarget : undefined, event.detail === 0)}
      className={cn(
        "pressable group flex w-full gap-2 px-1.5 text-left",
        discussion ? "items-start" : "items-center",
        !acts && "hover:bg-fill-hover",
        compact || discussion ? "min-h-8 py-1.5 pointer-coarse:min-h-11" : "h-8",
        !openable && "cursor-default hover:bg-transparent",
        !openable && !evidence && "opacity-60",
      )}
    >
      <FinMark agent={agent} state={state} cut="var(--surface)" />
      {discussion ? (
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
          <span className="text-ui font-medium text-foreground">{discussion.action}</span>
          <span className="text-label text-muted-foreground">
            {agent.title} · <span className="sr-only">Owner </span>{discussion.owner}{" "}
            {remaining > 0 && <span className="inline-block">· {remaining === 1 ? "1 more action" : `${remaining} more actions`}</span>}
          </span>
        </span>
      ) : (
        <span
          className={cn(
            "flex min-w-0 flex-1",
            compact ? "flex-col" : "items-center gap-2"
          )}
        >
          <span
            className={cn(
              "shrink-0 truncate text-ui",
              group === "done" ? "text-foreground/70" : "text-foreground",
              compact ? "" : "max-w-[42%]"
            )}
          >
            {agent.title}
          </span>
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-label text-faint">
            {lead ? (
              <CornerUpLeftIcon className="size-3 shrink-0" aria-hidden />
            ) : null}
            {moved ? (
              <span data-fin-moved title={moved} className="flex min-w-0 items-center gap-1">
                <ArrowRightLeftIcon className="size-3 shrink-0" aria-hidden />
                <span className="min-w-0 truncate">
                  {moved.split(":")[0]}
                  {line ? " ·" : null}
                </span>
              </span>
            ) : null}
            {landing && !delivery ? (
              <GitPullRequestIcon className="size-3 shrink-0" aria-hidden />
            ) : null}
            {sharing ? (
              <span data-fin-sharing title={sharing} className="max-w-[45%] min-w-0 shrink-0 truncate">
                {sharing}
                {line ? " ·" : null}
              </span>
            ) : null}
            <span className={cn("min-w-0", (evidence || delivery) && compact ? "break-words" : "truncate", evidence && "text-muted-foreground")} title={line}>
              {line}
            </span>
          </span>
        </span>
      )}
      {ticking || landing || delivery ? null : (
        <ShiverElapsed
          agent={agent}
          end={acts && !quiet}
          className="min-w-8 shrink-0 text-right text-label text-faint"
        />
      )}
    </button>
  )
  const cancel = landing ? <LandCancel agent={agent} conversation={lands} touch={compact} /> : null
  const links = delivery?.pulls.length ? <DeliveryLinks delivery={delivery} compact={compact} /> : null
  if (!acts) return cancel || links ? <div className="flex flex-wrap items-center"><div className="min-w-0 flex-1">{row}</div>{links}{cancel}</div> : row
  // Opening it is the row; writing to it or stopping it stands inside the row's fill at its end, over its time, under
  // the pointer or focus, and always, in its line, for a quiet Fin.
  return (
    <div data-quiet-row={quiet || undefined} data-flat={openable ? undefined : true} className={cn(HOVER_ROW, "flex items-center")}>
      <div className="min-w-0 flex-1">{row}</div>
      {links}
      <FinRowActions agent={agent} conversation={conversation} menu={Boolean(links) && !quiet} always={quiet || Boolean(links)} />
      {cancel}
    </div>
  )
})


/** The settled Fins, folded: "24 done · 1 idle", which opens their list and closes it again. */
export function SettledLine({ row, onToggle }: { row: Extract<ShiverRow, { kind: "settled" }>; onToggle: () => void }) {
  const words = `Finished ${row.done + row.idle}`
  return (
    <button
      type="button"
      data-shiver-settled={row.open ? "open" : "folded"}
      aria-expanded={row.open}
      onClick={onToggle}
      className="pressable flex h-7 w-full items-center gap-1.5 px-1.5 text-left text-label text-faint hover:bg-fill-hover hover:text-muted-foreground"
    >
      <ChevronRightIcon aria-hidden className={cn("size-3 shrink-0 transition-transform duration-150 ease-[var(--ease-out)]", row.open && "rotate-90")} />
      <span className="tabular">{words}</span>
    </button>
  )
}

/**
 * An Apex's Shiver, at the end of its transcript: what needs the person and what's live, needs-you first, the settled
 * ones folded into one line, its asks answered in place through the
 * same action the Agents panel and the dock use. Replaces `BackgroundWorkLine` while the Thread has Fins; `fallback`
 * (the background-work line) draws instead for a Thread with none. It stays through whatever its Apex's session does
 * (a turn, starting, waking, reconnecting): the Fins are theirs, not the session's. Past about twenty rows it scrolls inside itself;
 * rows are drawn as they scroll into view, so a Shiver of forty costs what a screenful does. Each row reads its own
 * Fin's entry alone, so a step changing repaints that row, not this card.
 *
 * Memoized by hand, as the build doesn't run the React Compiler: without it the card drew again with every batch its
 * transcript streamed, its virtualizer's options set anew each time, as long a stretch of a phone's frame as the
 * streamed words were.
 */
export const ShiverCard = memo(ShiverCardBody)

function ShiverCardBody({
  compact = false,
  fallback = null,
  thread: shownThread,
}: {
  compact?: boolean
  fallback?: ReactNode
  /** The Thread whose Fins it shows, where that isn't the conversation in scope: a saved transcript's own. */
  thread?: string
}) {
  const scope = useConversationScope()
  const scoped = useAcp((state) => scopedAcp(state, scope)?.threadId)
  const thread = shownThread ?? scoped
  const conversation = useRailAcp(state => finActionOwner(state, thread))
  const apexTitle = useApexCardTitle(thread)
  const children = useThreadChildren(thread)
  const notice = useThreadAsks(thread).find((ask) => isLimitAsk(ask.ask.id))
  const scroller = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLElement>(null)
  // In view until the observer says otherwise, so the dock doesn't also draw the asks for the frame before it reports.
  useLayoutEffect(() => {
    const element = card.current
    if (!thread || !element) return
    mountShiverCard(thread, true)
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (entry) mountShiverCard(thread, entry.isIntersecting)
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      unmountShiverCard(thread)
    }
  }, [thread, children.length])
  const [settledOpen, setSettledOpen] = useState(false)
  const rows = useMemo(() => buildRows(children, settledOpen), [children, settledOpen])
  const counts = useRailAcp(state => threadRollup(state, thread))
  const pane = use(TranscriptPaneContext)
  const session = useAcp(state => scopedAcp(state, scope)?.key)
  const parent = JSON.stringify([pane, thread, session])
  const layout = useDiscussionReturn(parent, rows, scroller)
  const { virtualizer, items, totalSize, visible } = useVirtualRows({
    ...layout,
    count: rows.length,
    // Leave the heading in view as the phone measures the newly mounted rows.
    scrollPaddingStart: compact ? 16 : 0,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => {
      const row = rows[index]
      if (!row || row.kind === "heading" || row.kind === "settled") return 28
      if (row.group === "needs") return compact ? 176 : 128
      return compact ? 52 : 32
    },
    overscan: 6,
    // The card can collapse while Review becomes a sheet. Resizing its rows during
    // observer delivery can change the transcript and popover sizes in that same pass.
    useAnimationFrameWithResizeObserver: true,
    getItemKey: (index) => {
      const row = rows[index]
      return row ? shiverRowKey(row) : index
    },
  })
  const measureRow = useRowRef(virtualizer)
  const openWork = useMemo(() => openWorkIndex(rows), [rows])
  const jump = workJump(openWork, visible)
  // A Fin opens in place on the desk; the web's Thread screen opens it by its own address.
  const routed = use(RoutedOpenContext)
  const onOpen = useCallback(
    (agent: NativeAgent, source?: HTMLButtonElement, keyboard = false) => {
      const box = scroller.current
      const back = source && box && agent.child
        ? discussionBack(parent, agent.child.thread, source.getBoundingClientRect().top - box.getBoundingClientRect().top, keyboard, {
            initialOffset: box.scrollTop,
            initialRect: { width: box.clientWidth, height: box.clientHeight },
            initialMeasurementsCache: virtualizer.takeSnapshot(),
          })
        : undefined
      if (routed) {
        if (pane) back?.()
        routed(agent)
      } else if (thread) openFinInApex(thread, apexTitle, agent, back)
    },
    [routed, thread, apexTitle, parent, pane, virtualizer]
  )
  const stoppable = conversation ? stopCounts(children).reached : 0
  // On the phone one tap stops every Fin; it asks first there, where a thumb brushes it easily.
  const [confirming, setConfirming] = useState<string>()
  const confirmingStop = Boolean(conversation && confirming === conversation)
  const stopAll = useCallback(() => {
    setConfirming(undefined)
    if (conversation) stopFins(conversation)
  }, [conversation])
  if (!children.length) return <>{fallback}</>
  const controls = (
    <>
      <header className={cn("flex items-center gap-2.5 px-1.5 py-2", compact && "justify-between")}>
        {compact ? <span className="sr-only" data-fin-counts={rollupLabel(counts)}>{rollupLabel(counts)}</span> : (
          <>
            <LiveMark state="idle" className="live-mark-still" cut="var(--surface)" />
            <span data-fin-counts={rollupLabel(counts)} className="shrink-0 text-ui font-medium whitespace-nowrap text-foreground">
              {finsWord(counts.total)}
            </span>
            <span className="sr-only">{rollupLine(counts)}</span>
          </>
        )}
        {jump && (
          <button type="button" data-shiver-jump={jump.index} onClick={() => virtualizer.scrollToIndex(jump.index, { align: "start" })}
            className={cn("pressable flex items-center gap-1 px-1 text-label text-muted-foreground hover:text-foreground", ASK_TOUCH)}>
            {jump.index ? <ArrowDownIcon aria-hidden className="size-3" /> : <ArrowUpIcon aria-hidden className="size-3" />}
            {jump.label}
          </button>
        )}
        <span className="flex-1" />
        {thread && conversation ? <ConversationButton key={conversation} thread={thread} conversation={conversation} title={apexTitle} compact={compact} /> : null}
        {stoppable ? (
          <button
            type="button"
            onClick={compact ? () => setConfirming(confirmingStop ? undefined : conversation) : stopAll}
            title={`Stop ${finsWord(stoppable)} under ${apexTitle}; ${apexTitle} keeps running`}
            aria-expanded={compact ? confirmingStop : undefined}
            data-stop-all
            className={cn("pressable flex shrink-0 items-center gap-1.5 px-2 text-label text-faint hover:bg-fill-hover hover:text-foreground", "h-7", ASK_TOUCH)}
          >
            <SquareIcon className="size-2.5 fill-current" aria-hidden />
            <span className={compact && jump ? "sr-only" : undefined}>Stop all</span>
          </button>
        ) : null}
      </header>
      {compact && confirmingStop && stoppable ? (
        <div role="group" aria-label="Stop all" data-stop-all-confirm className="flex items-center gap-2 bg-raised/60 px-3 py-1.5">
          <span className="min-w-0 flex-1 text-ui text-foreground">
            Stop {finsWord(stoppable)}? <span className="text-muted-foreground">This Thread keeps running.</span>
          </span>
          <button type="button" onClick={() => setConfirming(undefined)} className="pressable h-9 shrink-0 px-3 text-ui text-muted-foreground hover:bg-fill-hover">
            Cancel
          </button>
          <button type="button" data-stop-all-yes onClick={stopAll} className="pressable h-9 shrink-0 bg-negative/15 px-3 text-ui font-medium text-negative hover:bg-negative/25">
            Stop
          </button>
        </div>
      ) : null}
    </>
  )
  return (
    <section
      ref={card}
      data-shiver={counts.total}
      data-compact={compact || undefined}
      aria-label={`${apexTitle}'s ${FIN_WORD}s`}
      className="mt-2 flex animate-in flex-col duration-200 ease-[var(--ease-out)] fade-in-0"
    >
      {compact ? null : controls}
      {notice && conversation ? <LimitNoticeRow key={notice.ask.id} apex={conversation} ask={notice} compact={compact} /> : null}
      <div
        ref={scroller}
        data-shiver-scroller
        // On a phone the card stands below the Apex's newest turn at the transcript's end: a quarter of the screen at most,
        // so the turn's last words show above it when the Thread opens, and the rest of the Fins scroll inside the card.
        className={cn("overflow-y-auto py-1", compact ? "max-h-[min(420px,25dvh)]" : "max-h-[420px]")}
      >
        <div
          className="relative"
          style={{ height: totalSize }}
        >
          {items.map((item) => {
            const row = rows[item.index]!
            return (
              <div
                key={item.key}
                data-index={item.index}
                ref={measureRow}
                className="absolute inset-x-0 top-0 pb-1.5"
                style={{ transform: `translateY(${item.start}px)` }}
              >
                {row.kind === "settled" ? (
                  <SettledLine row={row} onToggle={() => setSettledOpen((open) => !open)} />
                ) : row.kind === "heading" ? (
                  <h4
                    data-shiver-needs={row.group === "needs" || undefined}
                    className={cn("flex items-center gap-1.5 px-1.5 pb-1 text-label text-faint", compact && (row.group === "needs" || row.count === counts.total) && "sr-only")}
                  >
                    <span
                      className={
                        row.group === "needs"
                          ? "font-medium text-attention"
                          : "font-medium text-muted-foreground"
                      }
                    >
                      {HEADINGS[row.group]}
                    </span>
                  </h4>
                ) : row.group === "needs" ? (
                  <>
                    {row.questions?.map((question, index) => <NeedsRow
                      continuation={index > 0}
                      key={question.ask?.id}
                      question={question}
                      agent={row.agent}
                      apex={conversation}
                      apexTitle={apexTitle}
                      onOpen={onOpen}
                      compact={compact}
                    />)}
                    {row.agent.child?.delivery && <DeliveryLinks delivery={row.agent.child.delivery} detail />}
                    {row.agent.child?.landing && <LandCancel agent={row.agent} conversation={conversation} touch={compact} />}
                  </>
                ) : (
                  <>
                    <ShiverLineRow
                      agent={row.agent}
                      onOpen={onOpen}
                      conversation={routed ? undefined : conversation}
                      lands={conversation}
                      compact={compact}
                    />
                    <AsideAsks agent={row.agent} apex={conversation} apexTitle={apexTitle} />
                  </>
                )}
              </div>
            )
          })}
        </div>
      </div>
      {compact ? controls : null}
    </section>
  )
}
