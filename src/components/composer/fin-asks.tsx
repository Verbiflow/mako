import { useMemo, useState } from "react"
import { CheckIcon, XIcon } from "lucide-react"
import { FIN_WORD } from "@mako/host/contracts/agents"
import { approvalWords, childGroup, childLine, childStateOf, childWord, DONE_NEEDS_YOU } from "@mako/host/contracts/children"
import { isLimitAsk } from "@mako/host/contracts/fin-fallback"
import type { AskReview } from "@mako/host/contracts/config-proposals"
import { FinMark } from "@/components/stage/child-tabs"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { LiveMark } from "@/components/ui/live-mark"
import { cn } from "@/lib/utils"
import { activeAcp, useAcp } from "@/state/acp"
import { apexConversation, useApexView, useThreadAsks, useThreadChildren } from "@/state/apex-fins"
import { useOnScreen } from "@/state/thread-sessions"
import {
  scrollShiverNeedsIntoView,
  useShiverCardVisible,
} from "@/state/shiver-card-view"
import { answerFin, type FinAnswer, type PersonAsk } from "@/state/fin-asks"
import { FinTypedAnswer } from "@/components/composer/fin-typed-answer"
import { AskCard, AskChoice } from "@/components/composer/ask-stepper"
import { VariablesAskSlot } from "@/components/composer/variables-ask-slot"
import { automationView, automationsStore } from "@/state/automations"
import { openAutomations, showAutomation } from "@/state/automations-view"

/** A proposal is reviewed where its change is shown: an automation's page, or the list for one not yet in the file (a create). */
function reviewProposal({ project, target }: AskReview): void {
  if (project && automationView(automationsStore.get(), project, target)) showAutomation(project, target)
  else openAutomations({ kind: "list" })
}

/**
 * One line while the Shiver card is scrolled away and Fins need the person:
 * their marks and the count. It brings the card's Needs you group back.
 * Nothing while the card is in view, since the asks live there. A Thread
 * with no card doesn't render this; its dock keeps the asks themselves.
 */
export function FinsNeedYou({
  thread,
  compact = false,
}: {
  thread: string | undefined
  compact?: boolean
}) {
  const visible = useShiverCardVisible(thread)
  const children = useThreadChildren(thread)
  const needs = useMemo(
    () =>
      children.filter((agent) => childGroup(childStateOf(agent)) === "needs"),
    [children]
  )
  const notice = useThreadAsks(thread).some((ask) => isLimitAsk(ask.ask.id))
  if (visible !== false || (!needs.length && !notice)) return null
  // A limit's notice alone needs nothing of the person: its Fins go on at the reset by themselves.
  const word = !needs.length
    ? "Fins wait for the reset"
    : needs.length === 1
      ? "1 Fin needs you"
      : `${needs.length} Fins need you`
  return (
    <div className={cn(!compact && "bg-surface/60")}>
      <button
        type="button"
        data-shiver-away
        data-compact={compact || undefined}
        onClick={scrollShiverNeedsIntoView}
        className={cn(
          "pressable flex w-full items-center gap-2 text-left text-ui text-foreground",
          compact ? "min-h-11 px-3" : "px-4 py-2"
        )}
      >
        <span aria-hidden className="flex shrink-0 items-center gap-1">
          {needs.slice(0, 5).map((agent) => (
            <FinMark
              key={agent.nativeId}
              agent={agent}
              state={childStateOf(agent)}
              cut="var(--surface)"
            />
          ))}
        </span>
        <span className="min-w-0 truncate">{word}</span>
      </button>
    </div>
  )
}

/**
 * Over an Apex's composer: what its Fins ask the person, each answered here
 * in a click or a few words, as the person's own answer. The Fin goes on as
 * its next step, and the card leaves every device once the Apex's host
 * hears the answer.
 */
export function FinAsks() {
  const key = useAcp((state) => activeAcp(state)?.key)
  const thread = useAcp((state) => activeAcp(state)?.threadId)
  const card = useShiverCardVisible(thread)
  // A limit's notice asks nothing: its card says the reset and offers the next place (`LimitNoticeRow`).
  const asks = useThreadAsks(thread).filter((ask) => !ask.limit)
  const shown = useShownFinAsks()
  // A Fin opened in its Apex says what it waits on above its own composer: the "Needs you" that opened it answers here.
  if (shown.apex && shown.asks.length) return <FinAskSteps apex={shown.apex} asks={shown.asks} own />
  // One that needs the person with nothing to answer here (it waits in its own terminal, say) still says on what.
  if (shown.waits)
    return (
      <p data-own-waits className="mx-3 flex shrink-0 items-center gap-1.5 bg-surface/60 py-2.5 text-label">
        <span className="shrink-0 font-medium text-attention">Needs you</span>
        <span className="min-w-0 text-foreground">{shown.waits}</span>
      </p>
    )
  if (card !== null) return <FinsNeedYou thread={thread} />
  if (!key || !asks.length) return null
  return <FinAskSteps apex={key} asks={asks} />
}

/**
 * The Fins' asks over the composer, one at a time (`AskCard`): "2 of 3" steps through them, 1–9 answer the one on
 * screen, and an answered ask leaves for the next in its place. Later folds them to a line; they still wait in the
 * Shiver card and the Inbox.
 */
function FinAskSteps({ apex, asks, own = false }: { apex: string; asks: readonly PersonAsk[]; own?: boolean }) {
  const [at, setAt] = useState(0)
  const index = Math.min(at, asks.length - 1)
  const ask = asks[index]!
  const approval = ask.ask.kind === "approval"
  const summary = asks.length === 1 ? `${ask.title} needs you` : `${asks.length} ${FIN_WORD}s need you`
  return (
    <AskCard
      askKey={`fin-asks:${apex}:${asks.map((each) => `${each.fin}:${each.ask.id}`).join(",")}`}
      at={index}
      steps={asks.length}
      onStep={setAt}
      summary={summary}
      data-fin-asks={asks.length}
      data-own-asks={own || undefined}
      className="mx-3"
      head={
        <>
          <LiveMark kind="fin" state="needs" size={18} cut="var(--surface)">
            <HarnessIcon harness={ask.harness} />
          </LiveMark>
          <span className="min-w-0 truncate text-label font-medium text-foreground">{ask.title}</span>
          <span className="shrink-0 text-label text-attention">
            {ask.done ? DONE_NEEDS_YOU : childWord({ kind: "blocked", question: ask.question, on: approval ? "approval" : "person" })}
          </span>
        </>
      }
    >
      <FinAskRow key={`${ask.fin}:${ask.ask.id}`} apex={apex} ask={ask} />
    </AskCard>
  )
}

/**
 * The Fin on screen, when it's opened in its Apex's Thread: what it asks of the person, read from its Apex's roster as
 * the Shiver card reads it, and the Apex's conversation that answers it.
 */
function useShownFinAsks(): { apex: string | undefined; asks: readonly PersonAsk[]; waits?: string } {
  const here = useOnScreen().thread
  const open = useApexView((state) => (state.open && state.open.child === here ? state.open : null))
  const apex = useAcp((state) => (open ? apexConversation(state, open.apex)?.key : undefined))
  const asks = useThreadAsks(open?.apex)
  const children = useThreadChildren(open?.apex)
  // An approval its own conversation holds is drawn there already, by its own card above this composer.
  const approving = useAcp((state) => { const active = activeAcp(state); return Boolean(active && "permission" in active && active.permission) })
  const child = open?.child
  return useMemo(() => {
    const own = child ? asks.filter((ask) => ask.fin === child && !(approving && ask.ask.kind === "approval")) : NO_ASKS
    const agent = child ? children.find((entry) => entry.child?.thread === child) : undefined
    const state = agent ? childStateOf(agent) : undefined
    const waits = !own.length && !approving && state && childGroup(state) === "needs" ? childLine(state) : undefined
    return { apex, asks: own, ...(waits && { waits }) }
  }, [apex, asks, children, child, approving])
}

const NO_ASKS: readonly PersonAsk[] = []

function FinAskRow({ apex, ask }: { apex: string; ask: PersonAsk }) {
  const [sending, setSending] = useState(false)
  const send = (answer: FinAnswer) => {
    if (sending) return
    setSending(true)
    void answerFin(apex, ask, answer).then((answered) => {
      if (!answered) setSending(false)
    })
  }
  const approval = ask.ask.kind === "approval"
  const options = ask.ask.options ?? []
  return (
    <div
      data-fin-ask={ask.ask.kind}
      data-fin={ask.fin}
      aria-busy={sending || undefined}
      className="flex flex-col gap-1.5"
    >
      <p className="max-w-prose text-ui text-foreground/90">{ask.question}</p>
      {ask.ask.action ? (
        <p className="max-w-prose text-label text-muted-foreground">
          {ask.ask.action}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {ask.ask.provide ? (
          // Values for its variables: a secure field each, written as Settings writes them, then its allow.
          <VariablesAskSlot provide={ask.ask.provide} allow="Provide" keep="Not now" onAnswer={(allow) => answerFin(apex, ask, { allow })} />
        ) : ask.ask.review ? (
          // A proposal: approved where its change is shown, never from here. Its way there, or Decline.
          <>
            <AskChoice
              n={1}
              tone="primary"
              data-fin-answer="review"
              onClick={() => reviewProposal(ask.ask.review!)}
            >
              Review the change
            </AskChoice>
            <AskChoice n={2} data-fin-answer="refuse" disabled={sending} onClick={() => send({ allow: false })}>
              <XIcon className="size-3" />
              Decline
            </AskChoice>
          </>
        ) : approval ? (
          <>
            <AskChoice n={1} tone="primary" data-fin-answer="allow" disabled={sending} onClick={() => send({ allow: true })}>
              <CheckIcon className="size-3" />
              {approvalWords(ask.ask).allow}
            </AskChoice>
            <AskChoice n={2} tone={ask.ask.named ? "quiet" : "refuse"} data-fin-answer="refuse" disabled={sending} onClick={() => send({ allow: false })}>
              <XIcon className="size-3" />
              {approvalWords(ask.ask).refuse}
            </AskChoice>
          </>
        ) : (
          options.map((option, index) => {
            const recommended = index === ask.ask.recommended
            return (
              <AskChoice
                key={`${index}:${option.label}`}
                n={index + 1}
                tone={recommended ? "primary" : "quiet"}
                data-fin-answer={index}
                data-recommended={recommended || undefined}
                title={option.detail}
                disabled={sending}
                onClick={() => send({ option: index })}
              >
                {option.label}
                {recommended ? <span className="opacity-70">Recommended</span> : null}
              </AskChoice>
            )
          })
        )}
        {approval || ask.ask.provide ? null : (
          <FinTypedAnswer title={ask.title} options={options.length} disabled={sending} onAnswer={(words) => send({ answer: words })} />
        )}
      </div>
    </div>
  )
}
