import { useEffect, useMemo, useState, type ReactNode } from "react"
import { ChevronRightIcon, CheckIcon, XIcon } from "lucide-react"
import { bareCommand } from "@mako/sessions/tool-identity"
import { useExit } from "@/components/ui/exit-motion"
import { useAcp } from "@/state/acp-state"
import { formatRelative } from "@/lib/format"
import { ProjectAvatar } from "@/components/rail/rail-avatars"
import { StatusDot } from "@/components/rail/status-dot"
import { cn } from "@/lib/utils"
import { useWebClient } from "./client"
import { cloudUpdate } from "./rows"
import { FinAskCard } from "./fin-ask"
import { noteAnswered } from "./install"
import { webHarnessLabel } from "./labels"
import { NEEDS_SHOWN, PEEKED, needAnswers, needsYouOrder, type NeedChoice } from "./needs-you"
import { ClearSheet, DismissSwipe, type ClearChoice } from "./dismiss-swipe"
import { finAskKey, putAside, threadAskKey } from "./dismissed-asks"
import { openingSession, projectOf, type WebSession, type WebThread } from "./threads"
import type { WebFinAsk } from "./inbox"

/**
 * The head of the phone's list, in the order a thirty-second visit needs it: what each Thread asks in its own words,
 * whole, and the answer a thumb gives it in place, so an approval is answered without opening anything; then the
 * finished and failed turns not yet read, newest first, each a row opened to read; then what's running, folded into
 * one "Working · 3" line that unfolds to its rows (`row`, the list's own). A card's head opens its Thread, where the
 * dock asks it whole. The projects follow below. With none of these, it isn't drawn: the list starts with the Threads.
 *
 * An ask isn't only answered: a card swiped left is dismissed (`DismissSwipe`), and Clear dismisses those waiting over
 * a day, or all of them, each with Undo. Asks waiting over a day already sit apart, folded into one "Older · n" line
 * (`sortAsks`). Dismissed, an ask still waits in its Thread.
 */
export function NeedsYou({ threads, fins, waiting, older, toRead, working, row, onOpen, onInbox }: { threads: readonly WebThread[]; fins: readonly WebFinAsk[]; waiting: readonly WebThread[]; older: { fins: readonly WebFinAsk[]; waiting: readonly WebThread[] }; toRead: readonly WebThread[]; working: readonly WebThread[]; row: (thread: WebThread) => ReactNode; onOpen: (thread: WebThread) => void; onInbox: (() => void) | undefined }) {
  const [workingOpen, setWorkingOpen] = useState(false)
  const [olderOpen, setOlderOpen] = useState(false)
  const [clearing, setClearing] = useState(false)
  const ordered = useMemo(() => needsYouOrder(waiting), [waiting])
  const olderOrdered = useMemo(() => needsYouOrder(older.waiting), [older.waiting])
  const olderCount = older.fins.length + older.waiting.length
  const freshKeys = [...fins.map(finAskKey), ...waiting.map(threadAskKey)]
  const olderKeys = [...older.fins.map(finAskKey), ...older.waiting.map(threadAskKey)]
  const clearChoices: ClearChoice[] = [
    ...(olderKeys.length ? [{ label: "Dismiss those waiting over a day", keys: olderKeys }] : []),
    ...(freshKeys.length ? [{ label: "Dismiss all", keys: [...freshKeys, ...olderKeys] }] : []),
  ]
  const finsShown = fins.slice(0, NEEDS_SHOWN)
  const shown = ordered.slice(0, Math.max(0, NEEDS_SHOWN - finsShown.length))
  const more = fins.length + ordered.length - finsShown.length - shown.length
  const reading = newestFirst(toRead).slice(0, 3)
  const running = newestFirst(working)
  const unread = toRead.length - reading.length
  const readingTitle = toRead.some(cloudUpdate) ? "Updated" : "Finished"
  // A Fin's ask opens its Apex's Thread, where its Shiver card holds it, as the Inbox's does.
  const openApex = (id: string) => {
    const thread = threads.find((each) => each.id === id)
    return thread ? () => onOpen(thread) : undefined
  }
  if (!fins.length && !waiting.length && !olderCount && !toRead.length && !working.length) return null
  const finCard = (fin: WebFinAsk) => (
    <DismissSwipe key={fin.key} onDismiss={() => putAside([finAskKey(fin)], "Ask dismissed")}>
      <div data-need={fin.key}>
        <FinAskCard apex={fin.apex.conversation} ask={fin.ask} more={0} from={fin.apex.title} onOpen={openApex(fin.apex.thread)} />
      </div>
    </DismissSwipe>
  )
  const threadCard = (thread: WebThread, peek: boolean) => (
    <DismissSwipe key={thread.id} onDismiss={() => putAside([threadAskKey(thread)], "Ask dismissed")}>
      <NeedCard thread={thread} peek={peek} onOpen={() => onOpen(thread)} />
    </DismissSwipe>
  )
  const clear = clearChoices.length ? (
    <button type="button" data-needs-clear onClick={() => setClearing(true)} className="web-needs-clear">
      Clear
    </button>
  ) : null
  return (
    <div data-needs-you className="web-needs">
      <ClearSheet open={clearing} onDismiss={() => setClearing(false)} choices={clearChoices} />
      {fins.length || waiting.length ? (
        <section aria-label="Needs you" data-needs-section="asks" className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h2 className="web-section-label px-0 text-attention">
              Needs you<span className="tabular"> · {fins.length + waiting.length}</span>
            </h2>
            {clear}
          </div>
          {finsShown.map(finCard)}
          {shown.map((thread, index) => threadCard(thread, index < PEEKED))}
          {more > 0 && onInbox ? (
            <button type="button" data-needs-more={more} onClick={onInbox} className="web-needs-more">
              {more} more in the Inbox
              <ChevronRightIcon aria-hidden className="size-4" />
            </button>
          ) : null}
        </section>
      ) : null}
      {olderCount ? (
        <section aria-label="Older asks" data-needs-section="older" className="flex flex-col gap-2">
          <div className="flex items-center">
            <button type="button" data-older-fold={olderCount} aria-expanded={olderOpen} onClick={() => setOlderOpen((open) => !open)} className="web-working-line flex-1">
              <span className="shrink-0 font-medium text-foreground">
                Older<span className="tabular"> · {olderCount}</span>
              </span>
              <span className="min-w-0 flex-1 truncate text-faint">Waiting over a day</span>
              <ChevronRightIcon aria-hidden className={cn("size-4 shrink-0 text-faint transition-transform duration-200 ease-[var(--ease-out)]", olderOpen && "rotate-90")} />
            </button>
            {fins.length || waiting.length ? null : clear}
          </div>
          {olderOpen ? (
            <>
              {older.fins.map(finCard)}
              {olderOrdered.map((thread) => threadCard(thread, false))}
            </>
          ) : null}
        </section>
      ) : null}
      {reading.length ? (
        <section aria-label={readingTitle} data-needs-section="finished" className="flex flex-col">
          <h2 className="web-section-label px-0 pt-3">{readingTitle}</h2>
          {reading.map((thread) => (
            <button key={thread.id} type="button" data-finished={thread.id} onClick={() => onOpen(thread)} className="web-finished-row">
              <span aria-hidden data-failed={thread.standing === "failed" || undefined} className="web-finished-dot" />
              <span className="min-w-0 flex-1 truncate">{thread.title}</span>
              <span className="shrink-0 text-label text-faint">{thread.standing === "failed" ? "Failed" : formatRelative(thread.activityAt)}</span>
            </button>
          ))}
          {unread > 0 && onInbox ? (
            <button type="button" data-finished-more={unread} onClick={onInbox} className="web-needs-more">
              {unread} more to read
              <ChevronRightIcon aria-hidden className="size-4" />
            </button>
          ) : null}
        </section>
      ) : null}
      {running.length ? (
        <section aria-label="Working" data-needs-section="working" className="flex flex-col">
          <button type="button" data-working-fold={running.length} aria-expanded={workingOpen} onClick={() => setWorkingOpen((open) => !open)} className="web-working-line">
            <StatusDot state="working" label="Working" />
            <span className="shrink-0 font-medium text-foreground">
              Working<span className="tabular"> · {running.length}</span>
            </span>
            {workingOpen ? <span className="flex-1" /> : <span className="min-w-0 flex-1 truncate text-faint">{running.map((thread) => thread.title).join(", ")}</span>}
            <ChevronRightIcon aria-hidden className={cn("size-4 shrink-0 text-faint transition-transform duration-200 ease-[var(--ease-out)]", workingOpen && "rotate-90")} />
          </button>
          {workingOpen ? (
            <ul role="list" className="web-rows -mx-4">
              {running.map((thread) => (
                <li key={thread.id} data-working={thread.id}>
                  {row(thread)}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}

/** The newest first: the turn that finished last, or the run that moved last, is the one the person came back to. */
function newestFirst(threads: readonly WebThread[]): readonly WebThread[] {
  return [...threads].sort((left, right) => right.activityAt - left.activityAt)
}

/** The waiting Session a card speaks for: the one its row says is waiting, else the one the Thread opens on. */
function waitingSession(thread: WebThread): WebSession {
  return thread.sessions.find((session) => session.row.state === "waiting") ?? openingSession(thread)
}

/** Reads a waiting Session in place while its card shows (`WebConversations.peek`), never opening it. */
function usePeek(session: WebSession, on: boolean): void {
  const client = useWebClient()
  const conversation = session.row.conversation
  // Read once per conversation: the row changes as the list does, its stream says the rest.
  const [peeking, setPeeking] = useState(session)
  if (peeking.row.conversation !== conversation) setPeeking(session)
  useEffect(() => {
    if (!on) return
    let stop: (() => void) | undefined
    let left = false
    void client.conversations().then((conversations) => {
      if (!left) stop = conversations.peek(peeking)
    })
    return () => {
      left = true
      stop?.()
    }
  }, [client, peeking, on])
}

/**
 * One Thread waiting on the person: its project's tile, title and how long it has waited, then what it asks, whole;
 * then the answer in reach of a thumb (`needAnswers`). Tapped, an answer dims the card until the Session's owner takes
 * it, and the card leaves once the Thread stops waiting; refused, it's there to answer again.
 */
export function NeedCard({ thread, peek, onOpen }: { thread: WebThread; peek: boolean; onOpen: () => void }) {
  const client = useWebClient()
  const session = waitingSession(thread)
  const conversation = session.row.conversation
  usePeek(session, peek)
  // Answered, it sinks away and the cards under it glide up into its room, as a Fin's row leaves the list.
  const exit = useExit<HTMLElement>(`need:${thread.id}`, { motion: "sink" })
  const live = useAcp((state) => state.conversations[conversation])
  const harness = webHarnessLabel(live?.kind === "live" ? live.harness : session.row.harness)
  const answers = useMemo(() => needAnswers(live, harness), [live, harness])
  const [sent, setSent] = useState<string | undefined>(undefined)
  // A new ask on the same Thread is answered afresh.
  const askId = answers.kind === "open" ? undefined : answers.id
  const [answering, setAnswering] = useState(askId)
  if (answering !== askId) {
    setAnswering(askId)
    setSent(undefined)
  }
  const answer = (choice: NeedChoice) => {
    if (answers.kind === "open" || sent) return
    setSent(choice.label)
    noteAnswered()
    void client.conversations().then((conversations) => conversations.answerLiveApproval(conversation, answers.id, choice.response)).then((taken) => {
      if (!taken) setSent(undefined)
    })
  }
  const project = thread.projectFolder ? projectOf(thread.projectFolder) : undefined
  const words = answers.kind === "approval" ? bareCommand(answers.title) : answers.kind === "choice" ? answers.question : (thread.waitingOn ?? "Waiting for you")
  const asker = answers.kind === "approval" ? `${answers.harness} asks to run` : answers.kind === "choice" ? `${answers.harness} asks` : undefined
  return (
    <article ref={exit} data-need={thread.id} data-need-kind={answers.kind} aria-busy={sent ? true : undefined} className="web-need">
      <button type="button" data-need-open onClick={onOpen} className="web-need-head">
        <span className="flex min-w-0 items-center gap-2">
          {project ? <ProjectAvatar name={project} folder={undefined} className="web-tile size-5" /> : null}
          <span className="min-w-0 flex-1 truncate text-ui font-medium text-foreground">{thread.title}</span>
          <span className="shrink-0 text-label text-faint">{formatRelative(thread.activityAt)}</span>
          <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-faint" />
        </span>
        {asker ? <span className="text-label text-muted-foreground">{asker}</span> : null}
        <span data-need-words className={cn("web-need-words", answers.kind === "approval" && "font-mono")}>
          {words}
        </span>
      </button>
      {answers.kind === "approval" ? (
        <div role="group" aria-label="Answers" className="web-need-answers">
          <button type="button" data-need-answer="allow" data-primary disabled={Boolean(sent)} data-chosen={sent === answers.allow.label || undefined} onClick={() => answer(answers.allow)} className="web-need-answer">
            <CheckIcon aria-hidden className="size-4 shrink-0" />
            {answers.allow.label}
          </button>
          {answers.deny ? (
            <button type="button" data-need-answer="deny" data-refuse disabled={Boolean(sent)} data-chosen={sent === answers.deny.label || undefined} onClick={() => answer(answers.deny!)} className="web-need-answer">
              <XIcon aria-hidden className="size-4 shrink-0" />
              {answers.deny.label}
            </button>
          ) : null}
        </div>
      ) : answers.kind === "choice" ? (
        <div role="group" aria-label="Answers" className="web-need-answers" data-wrap={answers.choices.length > 2 || undefined}>
          {answers.choices.map((choice) => (
            <button key={choice.label} type="button" data-need-answer="choice" disabled={Boolean(sent)} data-chosen={sent === choice.label || undefined} onClick={() => answer(choice)} className="web-need-answer">
              {choice.label}
            </button>
          ))}
        </div>
      ) : (
        <div className="web-need-answers">
          <button type="button" data-need-answer="open" onClick={onOpen} className="web-need-answer">
            {thread.waitingFor === "question" ? "Answer" : "Open"}
          </button>
        </div>
      )}
    </article>
  )
}
