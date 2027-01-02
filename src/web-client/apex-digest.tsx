import { useCallback, useState } from "react"
import { CheckIcon, ChevronRightIcon } from "lucide-react"
import { DIGEST_HEADINGS, digestAskKey, needsSplit, parsePlan, PLAN_NEEDS_HEADING, type DigestItem } from "@mako/host/contracts/apexes"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { ApexMark } from "@/components/ui/apex-mark"
import { finsWord } from "@mako/host/contracts/agents"
import { cn } from "@/lib/utils"
import { Collapse } from "@/components/ui/collapse"
import { ExitScene } from "@/components/ui/exit"
import { useExit } from "@/components/ui/exit-motion"
import { useThreadChildren } from "@/state/apex-fins"
import { useSeenSince } from "@/state/apexes"
import { useWebClient } from "./client"
import { FinTypedAnswer } from "@/components/composer/fin-typed-answer"
import { FinAnswerButtons } from "@/components/viewer/fin-answer-buttons"
import { useFinAnswer } from "@/components/viewer/use-fin-answer"
import { personQuestions } from "@mako/host/contracts/children"
import { checkWebAnswer, checkWebPlan, markWebSeen, useWebApex, useWebDigest, useWebLastKnown, useWebPlan } from "./apexes"
import type { WebSession, WebThread } from "./threads"
import { ownerOf } from "./threads"

const SHOWN = 3

/**
 * A deliberate Apex's digest under its bar on the phone and the iPad, and on a laptop's while its Mac is off: what needs the person, what's new since they last
 * read it, what's in progress, built from the same roster and plan its Mac's note reads, so it can't say otherwise.
 * Folded to one line when nothing needs them; a Fin's row opens it, a plan line checks off where it stands. Read from
 * the account's list, so it stands while its Mac is off as the Mac last said it, nothing in it to act on until it's
 * back: the bar's moon already says the Mac is off.
 */
export function PhoneApexDigest({ thread, session, onOpenFin, compact = false }: { compact?: boolean; thread: WebThread; session: WebSession; onOpenFin: (agent: NativeAgent) => void }) {
  const client = useWebClient()
  const owner = ownerOf(session)
  const deviceId = owner.kind === "mac" ? owner.deviceId : undefined
  const apex = useWebApex(client, deviceId, thread.id)
  const fins = useThreadChildren(apex ? thread.id : undefined)
  const lastKnown = useWebLastKnown(apex?.thread)
  const seen = useCallback((thread: string) => {
    if (deviceId) markWebSeen(client, deviceId, thread)
  }, [client, deviceId])
  // Its Mac off, reading it here tells it nothing: what's new stays new for when it's back.
  const since = useSeenSince(lastKnown ? undefined : apex?.thread, apex?.seenAt, seen)
  const digest = useWebDigest(client, deviceId, apex, fins, lastKnown ? apex?.seenAt : since)
  const plan = useWebPlan(apex?.thread)
  // Folded to its line ("4 need you · 2 new · 7 in progress") until tapped: open, it took two thirds of a phone's
  // screen above the conversation. What needs the person is also in the Inbox.
  const [shown, setOpen] = useState(false)
  if (!apex) return null
  // Its Mac off, the line also counts its Fins as last listed: a laptop's pane has no Fin count in its bar to say it.
  // Needs you counts Fins, as the Shiver card under it does; the plan's lines for the person are counted apart.
  const { fins: finNeeds, list } = needsSplit(digest.needs)
  const finCount = new Set(finNeeds.map((item) => item.fin?.thread)).size
  // The phone has room for the decisions. The expanded sections already count work in progress.
  const planCount = list.length ? `${list.length} ${PLAN_NEEDS_HEADING.toLowerCase()}` : undefined
  const news = digest.new.length ? `${digest.new.length} new` : undefined
  const progress = digest.progress.length ? `${digest.progress.length} in progress` : undefined
  const rest = compact
    ? planCount ?? (finCount ? undefined : news ?? progress)
    : [planCount, news, progress, lastKnown && fins.length ? finsWord(fins.length) : undefined].filter(Boolean).join(" · ")
  const check = (item: DigestItem) => {
    if (!deviceId || !plan) return
    const found = locate(plan, item.line)
    if (found) void checkWebPlan(client, deviceId, apex.thread, found.section, found.index)
  }
  const fin = (item: DigestItem) => fins.find((agent) => agent.child?.thread === item.fin?.thread)
  return (
    <section data-phone-digest={apex.name} data-last-known={lastKnown} aria-label={`${apex.name}'s digest`} className="shrink-0 bg-raised/60">
      <button type="button" aria-expanded={shown} onClick={() => setOpen(!shown)} className="pressable flex min-h-11 w-full items-center gap-2 px-4 text-left">
        {compact ? null : <ApexMark className="size-3.5 shrink-0 text-muted-foreground" />}
        <span className="min-w-0 flex-1 truncate text-label">
          <span className="text-muted-foreground">{compact ? "Digest" : apex.purpose || apex.name}</span>
        </span>
        <span className="shrink-0 text-label tabular">
          {finCount ? <span className="font-medium text-attention">{finCount} need{finCount === 1 ? "s" : ""} you</span> : null}
          {finCount && rest ? <span className="text-faint"> · </span> : null}
          {rest ? <span className="text-faint">{rest}</span> : digest.needs.length ? null : <span className="text-faint">Nothing needs you</span>}
        </span>
        <ChevronRightIcon className={cn("size-3.5 shrink-0 text-faint transition-transform duration-150", shown && "rotate-90")} />
      </button>
      <Collapse open={shown}>
        <div className="flex max-h-[45dvh] flex-col overflow-y-auto overscroll-contain pb-2">
          {compact && apex.purpose ? <p className="px-4 py-2 text-label text-muted-foreground">{apex.purpose}</p> : null}
          <Part heading={DIGEST_HEADINGS.needs} items={finNeeds} count={finCount} shown={5} attention render={(item) => {
            const agent = fin(item)
            if (agent && lastKnown) return <FinLine key={item.key} item={item} onOpen={() => onOpenFin(agent)} needs />
            return agent ? <FinAskLine key={item.key} item={item} agent={agent} apex={session.row.conversation} apexTitle={apex.name} onOpen={() => onOpenFin(agent)} /> : null
          }} />
          <Part heading={PLAN_NEEDS_HEADING} items={list} shown={5} attention render={(item) => {
            if (item.kind === "plan") return <PlanLine key={item.key} item={item} {...(!lastKnown && { onDone: () => check(item) })} />
            if (item.kind === "question" && item.planAt && deviceId)
              return <QuestionLine key={item.key} item={item} {...(!lastKnown && { onAnswer: (answer: string) => checkWebAnswer(client, deviceId, apex.thread, item.planAt!.section, item.planAt!.index, answer) })} />
            return null
          }} />
          <Part heading={DIGEST_HEADINGS.new} items={digest.new} folds render={(item) => <FinLine key={item.key} item={item} onOpen={() => { const agent = fin(item); if (agent) onOpenFin(agent) }} />} />
          <Part heading={DIGEST_HEADINGS.progress} items={digest.progress} folds render={(item) => <FinLine key={item.key} item={item} onOpen={() => { const agent = fin(item); if (agent) onOpenFin(agent) }} />} />
        </div>
      </Collapse>
    </section>
  )
}

/** A plan line's section and place, by its words: the digest names it by them. */
function locate(plan: string, text: string): { section: string; index: number } | undefined {
  for (const section of parsePlan(plan).sections) {
    const index = section.items.findIndex((item) => !item.done && item.text === text)
    if (index >= 0 && /^waiting on\b/i.test(section.name)) return { section: section.name, index }
  }
  return undefined
}

/** One part of the digest: Needs you open, New and In progress a heading to open, each its first rows then the rest. */
function Part({ heading, items, count = items.length, render, attention = false, folds = false, shown: first = SHOWN }: { heading: string; items: DigestItem[]; count?: number; render: (item: DigestItem) => React.ReactNode; attention?: boolean; folds?: boolean; shown?: number }) {
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState(!folds)
  // Its last item resolved, the part leaves with it; one resolved among others leaves, and the rest come up (`exit.tsx`).
  const exit = useExit<HTMLDivElement>(`digest-part:${heading}`)
  if (!items.length) return null
  const shown = all ? items : items.slice(0, first)
  return (
    <div ref={exit} data-phone-digest-part={heading}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn("pressable flex h-11 w-full items-center px-4 text-left text-label font-medium", attention ? "text-attention" : "text-muted-foreground")}>
        {heading} <span className="ml-1.5 font-normal tabular text-faint">{count}</span>
        <ChevronRightIcon className={cn("ml-auto size-3.5 text-faint transition-transform duration-150", open && "rotate-90")} />
      </button>
      <Collapse open={open}>
        {/* Showing the rest is another view of the part: what it hides again doesn't leave. */}
        <ExitScene scene={all ? "all" : "first"}>{shown.map(render)}</ExitScene>
        {items.length > first && !all ? (
          <button type="button" onClick={() => setAll(true)} className="pressable flex h-11 w-full items-center px-4 text-label text-faint">
            Show {items.length - first} more
          </button>
        ) : null}
      </Collapse>
    </div>
  )
}

/** An item of the digest, leaving once it resolves (`exit.tsx`). */
function useItemExit<T extends HTMLElement>(item: DigestItem) {
  return useExit<T>(`digest:${item.key}`)
}

function FinLine({ item, onOpen, needs = false }: { item: DigestItem; onOpen: () => void; needs?: boolean }) {
  const exit = useItemExit<HTMLButtonElement>(item)
  return (
    <button ref={exit} type="button" data-phone-digest-item={item.kind} onClick={onOpen} className="pressable flex min-h-11 w-full flex-col justify-center px-4 py-1.5 text-left">
      <span className={cn("truncate text-ui", needs ? "font-medium text-foreground" : "text-foreground/90")}>{item.fin?.title}</span>
      <span className="line-clamp-2 text-label text-muted-foreground">{item.kind === "failed" ? `Failed: ${item.line}` : item.line}</span>
    </button>
  )
}

/** A to-do of the person's the plan lists: ticked once done. */
function PlanLine({ item, onDone }: { item: DigestItem; onDone?: () => void }) {
  const exit = useItemExit<HTMLDivElement>(item)
  return (
    <div ref={exit} data-phone-digest-item="plan" className="flex min-h-11 items-center gap-3 px-4 py-1.5">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-label text-attention">Your to-do</span>
        <span className="text-ui font-medium text-foreground">{item.line}</span>
      </span>
      {onDone ? (
        <button type="button" data-phone-plan-done onClick={onDone} className="pressable flex h-9 shrink-0 items-center gap-1.5 bg-raised px-3 text-label text-foreground">
          <CheckIcon className="size-3.5" />Mark done
        </button>
      ) : null}
    </div>
  )
}

/** A question the plan asks the person, answered where it stands: its answers a tap each, their own words beside. */
export function QuestionLine({ item, onAnswer, inbox }: { inbox?: boolean; item: DigestItem; onAnswer?: (answer: string) => Promise<boolean> }) {
  const [sent, setSent] = useState<string | null>(null)
  const exit = useItemExit<HTMLDivElement>(item)
  const send = async (answer: string) => {
    if (!onAnswer) return
    setSent(answer)
    if (!(await onAnswer(answer))) setSent(null)
  }
  if (!onAnswer)
    return (
      <div ref={exit} data-phone-digest-item="question" className="flex flex-col gap-1 px-4 py-2">
        <span className="text-ui font-medium text-foreground">{item.line}</span>
        {item.options?.length ? <span className="text-label text-muted-foreground">{item.options.join(" · ")}</span> : null}
      </div>
    )
  return (
    <div ref={exit} data-phone-digest-item="question" className={cn("flex flex-col gap-2", !inbox && "px-4 py-2")}>
      <span className="text-ui font-medium text-foreground">{item.line}</span>
      <div className={cn("flex flex-wrap items-center gap-1.5", inbox && "gap-2 [&_[data-fin-typed]]:basis-full [&_input]:min-h-11 [&_input]:px-3")}>
        {(item.options ?? []).map((option, at) => (
          <button key={option} type="button" data-phone-answer={option} data-chosen={sent === option || undefined} disabled={sent !== null} onClick={() => void send(option)} className={inbox ? "web-ask-option min-w-0 flex-1 wrap-anywhere" : cn("pressable flex h-9 items-center px-3 text-label font-medium disabled:opacity-50", at === 0 ? "bg-foreground text-background" : "bg-raised text-foreground/85")}>
            {inbox && sent === option ? <CheckIcon aria-label="Sending" className="size-4" /> : null}
            {option}
          </button>
        ))}
        <FinTypedAnswer title={item.line} options={item.options?.length ?? 0} disabled={sent !== null} onAnswer={(words) => void send(words)} />
      </div>
    </div>
  )
}

/** A Fin's ask of the person, answered in the row as its card answers it: its options, or the person's own words. */
function FinAskLine({ item, agent, apex, apexTitle, onOpen }: { item: DigestItem; agent: NativeAgent; apex: string; apexTitle: string; onOpen: () => void }) {
  const thread = agent.child?.thread
  const open = thread ? personQuestions(agent).find((question) => digestAskKey(thread, question) === item.key) : undefined
  const { sent, send } = useFinAnswer(agent, apex, open)
  const ask = open?.ask
  const exit = useItemExit<HTMLDivElement>(item)
  return (
    <div ref={exit} data-phone-digest-item={item.kind} className="flex flex-col gap-2 px-4 py-2">
      <button type="button" onClick={onOpen} className="pressable flex flex-col text-left">
        <span className="truncate text-ui font-medium text-foreground">{item.fin?.title}</span>
        <span className="line-clamp-2 text-label text-muted-foreground">{item.line}</span>
      </button>
      {ask ? <FinAnswerButtons agent={agent} ask={ask} apexTitle={apexTitle} sent={sent} send={send} typed /> : null}
    </div>
  )
}
