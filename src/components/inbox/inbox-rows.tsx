import { memo, useEffect, useState, type ReactNode } from "react"
import { ClipboardListIcon, CheckIcon, CornerDownLeftIcon, KeyRoundIcon, RotateCcwIcon, XIcon } from "lucide-react"
import { approvalWords, childStateOf, questionWords } from "@mako/host/contracts/children"
import { planQuestion } from "@mako/host/contracts/apexes"
import { ProposalBlock } from "@/components/automations/automation-proposal"
import { ConfigProposalCard } from "@/components/inbox/config-proposal"
import { reviewProposal } from "@/components/composer/review-proposal"
import type { AskReview, ProposalKind } from "@mako/host/contracts/config-proposals"
import { PlanQuestionAnswers } from "@/components/apexes/plan-question"
import { FinTypedAnswer } from "@/components/composer/fin-typed-answer"
import { AskSend } from "@/components/composer/ask-stepper"
import { QuestionStep, QuestionTabs } from "@/components/composer/question-form"
import { VariablesAsk } from "@/components/composer/variables-ask"
import { useQuestionSteps } from "@/components/composer/use-question-steps"
import { harnessLabel } from "@/components/rail/harness-meta"
import { FinMark } from "@/components/stage/child-tabs"
import { ApexMark } from "@/components/ui/apex-mark"
import { IconAction, Keys } from "@/components/ui/kit"
import { ListRow, ROW_AGE, ROW_META, RowEnd } from "@/components/ui/list"
import { LiveMark } from "@/components/ui/live-mark"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { ASK_TOUCH, runChoice, type AskCard as AskWords } from "@/lib/ask-card"
import { formatRelative, workspaceName } from "@/lib/format"
import { cn } from "@/lib/utils"
import { clusterName, clusterTitle } from "@/lib/routing-lines"
import { agentAskCard, answerAgentAsk } from "@/state/agent-ask-cards"
import { checkPlan, openNewApex, planKey, takeProposedDescription, type PlanAsk } from "@/state/apexes"
import type { ApexEntry } from "@mako/host/contracts/apexes"
import { inboxView } from "@/state/inbox-view"
import { muteCluster } from "@/state/routing"
import { clusterWords, type ClusterProposal } from "@mako/host/contracts/routing"
import { automations, proposalById, useAutomations } from "@/state/automations"
import { answerFin, type FinAnswer } from "@/state/fin-asks"
import { continueNext, limitPlaces } from "@/state/limit-moves"
import { answerApproval, answerQuestions, openInboxItem, type AgentAskInboxItem, type ApprovalInboxItem, type FinInboxItem, type ReadInboxItem } from "@/state/inbox"
import { answerCause, type CauseInboxItem, type InboxRow } from "@/components/inbox/inbox-causes"
import { setupAskCard } from "@/state/setup"
import { deviceAskCard } from "@/state/device-ask-card"

/*
 * The Inbox's rows (`inbox-view.tsx`): an ask in two lines (where it is, then its question), its answers only while
 * it's the selected row, each with the number key that picks it; a line to read; a failed automation run.
 */

const BUTTON = "pressable flex h-7 items-center gap-1.5 px-2 text-label transition-colors disabled:opacity-50"
const PRIMARY = "bg-foreground text-background hover:opacity-90"
const QUIET = "bg-fill-hover text-foreground hover:bg-fill-selected"

/** An answer button with the number key that picks it (`data-inbox-choice`), the one to take first filled. */
export function Choice({ n, primary, answer, disabled, title, onClick, children }: { n: number; primary?: boolean; answer: string | number; disabled: boolean; title?: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" data-inbox-answer={answer} data-inbox-choice={n <= 9 ? n : undefined} title={title} disabled={disabled} onClick={onClick} className={cn(BUTTON, ASK_TOUCH, primary ? PRIMARY : QUIET)}>
      {n <= 9 ? <Keys keys={[String(n)]} inverted={primary} /> : null}
      {children}
    </button>
  )
}

/** The question as the row says it: the Fin's own words, not the state the mark and the section already say. */
function questionOf(item: InboxRow): string {
  return item.kind === "fin" ? questionWords(item.ask) : item.question
}

/** Name the Thread that started this one only when its title adds context. */
function contextOf(item: InboxRow): string {
  if (item.kind === "cause") return `${item.members.length} Threads`
  const apex = item.kind === "fin" || item.kind === "approval" ? item.apex?.title : undefined
  return apex && apex !== item.title ? apex : ""
}

/** What answering takes, for an ask that isn't selected: "3 choices", "approval". */
function hintOf(item: InboxRow): string | undefined {
  if (item.kind === "fin") {
    if (item.ask.ask.kind === "approval") return "approval"
    const options = item.ask.ask.options?.length ?? 0
    return options ? `${options} ${options === 1 ? "choice" : "choices"}` : "your words"
  }
  if (item.kind === "approval") {
    const questions = askedQuestions(item)
    if (questions) return questions.length === 1 ? "a question" : `${questions.length} questions`
    return item.answerable ? "approval" : undefined
  }
  return undefined
}

/** An approval that is a question form, answerable here: its questions, while the agent that asked can still hear. */
function askedQuestions(item: ApprovalInboxItem) {
  return item.permission.questions?.length && !item.permission.gone ? item.permission.questions : undefined
}

function AskMark({ item }: { item: InboxRow }) {
  if (item.kind === "fin") return <FinMark agent={item.agent} state={childStateOf(item.agent)} read />
  if (item.kind === "device") return <LiveMark state="needs" kind="thread" label="Needs you" />
  if (item.kind === "cause")
    return (
      <LiveMark state="needs" label="Needs you">
        <KeyRoundIcon />
      </LiveMark>
    )
  if (item.kind === "setup")
    return (
      <LiveMark state="needs" kind={item.ask.by.fin ? "fin" : "thread"} label="Needs you">
        {item.harness ? <HarnessIcon harness={item.harness} /> : null}
      </LiveMark>
    )
  return (
    <LiveMark state="needs" label={`Needs you in ${harnessLabel(item.harness)}`}>
      <HarnessIcon harness={item.harness} />
    </LiveMark>
  )
}

function OpenHint({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" data-inbox-open onClick={onOpen} className="pressable ml-auto flex h-7 shrink-0 items-center gap-1.5 px-1.5 text-label text-faint hover:bg-fill-hover hover:text-foreground">
      Open
      <CornerDownLeftIcon aria-hidden className="size-3" />
    </button>
  )
}

/**
 * One ask: its mark, its Thread's title, where it stands and its age; then the question. Selected, the
 * question opens in full and its answers come under it; 1–9 pick one (`inbox-view.tsx` presses the button).
 */
export const AskRow = memo(function AskRow({ item, selected, onSelect }: { item: InboxRow; selected: boolean; onSelect: (key: string) => void }) {
  const [sending, setSending] = useState(false)
  const settle = (sent: Promise<boolean>) => {
    setSending(true)
    void sent.then((landed) => {
      if (!landed) setSending(false)
    })
  }
  const hint = selected ? undefined : hintOf(item)
  const context = contextOf(item)
  return (
    <ListRow
      rowKey={item.key}
      selected={selected}
      data-inbox-item={item.key}
      data-inbox-kind={item.kind}
      data-fin={item.kind === "fin" ? item.ask.fin : undefined}
      aria-busy={sending || undefined}
      aria-label={`${item.title}: ${questionOf(item)}`}
      onClick={() => onSelect(item.key)}
      className={cn("h-auto flex-col items-stretch gap-1 py-2.5", sending && "opacity-60")}
    >
      <div data-ask-head className="flex h-5 min-w-0 items-center gap-2">
        <span className="flex size-5 shrink-0 items-center justify-center">
          <AskMark item={item} />
        </span>
        <span className="min-w-0 shrink truncate text-label text-muted-foreground" title={item.title}>{item.title}</span>
        {context ? <span className={cn(ROW_META, "shrink-[4]")} title={context}>· {context}</span> : null}
        {hint ? <span className="ml-auto shrink-0 text-label text-muted-foreground">{hint}</span> : null}
        <span className={cn(ROW_AGE, "w-12", !hint && "ml-auto")}>{formatRelative(item.since)}</span>
      </div>
      <div className="flex min-w-0 items-start gap-2 pl-7">
        <p data-ask-question className={cn("min-w-0 text-ui font-medium wrap-anywhere text-foreground", !selected && "line-clamp-2")}>
          {questionOf(item)}
        </p>
      </div>
      {selected && item.kind === "fin" && item.ask.ask.action ? <p className="pl-7 text-label break-words text-muted-foreground">{item.ask.ask.action}</p> : null}
      {selected ? (
        item.kind === "agent-ask" && item.ask.want.kind === "proposal" ? (
          <ProposalAsk item={item} sending={sending} setSending={setSending} />
        ) : item.kind === "agent-ask" && item.ask.want.kind === "variables" ? (
          <div data-ask-answers className="flex min-w-0 flex-col gap-1.5 pt-1 pl-7">
            <VariablesAsk key={item.key} said={[item.ask.want.why]} provide={item.ask.want} allow="Provide" keep="Not now" onAnswer={(allow) => answerAgentAsk(item.conversation, item.ask, allow)} />
          </div>
        ) : item.kind === "cause" ? (
          <CauseAsk item={item} />
        ) : item.kind === "fin" && item.ask.ask.kind === "approval" && item.ask.ask.review ? (
          <FinProposalAsk item={item} review={item.ask.ask.review} sending={sending} send={(answer) => settle(answerFin(item.apex.conversation, item.ask, answer))} />
        ) : item.kind === "fin" && item.ask.ask.provide ? (
          <div data-ask-answers className="flex min-w-0 flex-col pt-1 pl-7">
            <VariablesAsk key={item.key} provide={item.ask.ask.provide} allow="Provide" keep="Not now" onAnswer={(allow) => answerFin(item.apex.conversation, item.ask, { allow })} />
          </div>
        ) : (
          <div data-ask-answers className="flex min-w-0 flex-wrap items-center gap-1.5 pt-1 pl-7">
            {item.kind === "fin" ? (
              <FinAnswers item={item} sending={sending} send={(answer) => settle(answerFin(item.apex.conversation, item.ask, answer))} />
            ) : item.kind === "approval" && item.answerable ? (
              <ApprovalAnswers item={item} sending={sending} send={(option) => settle(answerApproval(item, option))} />
            ) : item.kind === "approval" && askedQuestions(item) ? (
              <QuestionAnswers key={item.permission.id} questions={askedQuestions(item)!} sending={sending} send={(answers) => settle(answerQuestions(item, answers))} />
            ) : item.kind === "agent-ask" ? (
              <AskChoices card={agentAskCard(item.conversation, item.ask, harnessLabel(item.harness))} sending={sending} setSending={setSending} />
            ) : item.kind === "setup" ? (
              <AskChoices card={setupAskCard(item.folder, item.ask, item.away)} sending={sending} setSending={setSending} />
            ) : item.kind === "device" ? (
              <AskChoices card={deviceAskCard(item.ask)} sending={sending} setSending={setSending} />
            ) : null}
            {item.kind === "device" ? null : <OpenHint onOpen={() => openInboxItem(item)} />}
          </div>
        )
      ) : null}
    </ListRow>
  )
})

/**
 * Several Threads waiting on one thing, answered once: values are typed and written once, then each Thread's ask is
 * allowed in turn; Not now declines each.
 */
function CauseAsk({ item }: { item: CauseInboxItem }) {
  const first = item.members[0]!
  const provide = first.kind === "agent-ask" ? (first.ask.want.kind === "variables" ? first.ask.want : undefined) : first.ask.ask.provide
  return (
    <div data-ask-answers data-inbox-cause={item.cause} className="flex min-w-0 flex-col gap-1.5 pt-1 pl-7">
      {provide ? <VariablesAsk key={JSON.stringify(item.members.map((member) => member.key))} provide={provide} allow={`Provide to ${item.members.length}`} keep="Not now" onAnswer={(allow) => answerCause(item, allow)} /> : null}
    </div>
  )
}

/** An ask's answers as its card gives them: what can't be given here said first, the one to take filled. */
function AskChoices({ card, sending, setSending }: { card: AskWords; sending: boolean; setSending: (held: boolean) => void }) {
  return (
    <>
      {card.note ? <span className="text-label text-muted-foreground">{card.note}</span> : null}
      {card.choices.map((choice, index) => (
        <Choice key={choice.answer} n={index + 1} answer={choice.answer} primary={choice.primary} disabled={sending} onClick={() => void runChoice(choice, setSending)}>
          {choice.label}
        </Choice>
      ))}
    </>
  )
}

/**
 * A limit's notice for a tree: its Fins go on by themselves at the reset, and one click moves every waiting Fin to the
 * place with room now ("Switch all to work"), the same click its Shiver card offers.
 */
function LimitAnswers({ item }: { item: FinInboxItem }) {
  const notice = item.ask.ask.id
  const [places, setPlaces] = useState<Awaited<ReturnType<typeof limitPlaces>>>()
  const [sending, setSending] = useState(false)
  const waiting = item.ask.limit?.waiting
  useEffect(() => {
    let current = true
    void limitPlaces(item.apex.conversation, notice).then((found) => { if (current) setPlaces(found) })
    return () => { current = false }
  }, [item.apex.conversation, notice, waiting?.count, waiting?.at])
  const first = places?.places.find((place) => place.why === "account") ?? places?.places[0]
  const waits = places?.waits ?? []
  return (
    <>
      <span className="text-label text-muted-foreground">{waiting?.resets ? "They go on by themselves at the reset." : "They try again by themselves."}</span>
      {first && waits.length ? (
        <Choice n={1} answer="switch-all" primary disabled={sending} onClick={() => {
          setSending(true)
          void continueNext(item.apex.conversation, { notice, place: first.place, waits: waits.map(({ thread, request }) => ({ thread, request })) }).finally(() => setSending(false))
        }}>
          {waits.length > 1 ? `Switch all to ${first.label}` : `Continue on ${first.label}`}
        </Choice>
      ) : null}
    </>
  )
}

function FinAnswers({ item, sending, send }: { item: FinInboxItem; sending: boolean; send: (answer: FinAnswer) => void }) {
  if (item.ask.limit?.waiting) return <LimitAnswers item={item} />
  if (item.ask.ask.kind === "approval") {
    const words = approvalWords(item.ask.ask)
    // A proposal is never approved from its ask: an automation's leads to its page; any other kind's card is this one.
    const review = item.ask.ask.review
    if (review)
      return (
        <>
          {review.of === "automation" ? (
            <Choice n={1} answer="review" primary disabled={false} onClick={() => reviewProposal(review)}>
              {words.allow}
            </Choice>
          ) : null}
          <Choice n={review.of === "automation" ? 2 : 1} answer="refuse" disabled={sending} onClick={() => send({ allow: false })}>
            <XIcon className="size-3" />
            {words.refuse}
          </Choice>
        </>
      )
    return (
      <>
        <Choice n={1} answer="allow" primary disabled={sending} onClick={() => send({ allow: true })}>
          <CheckIcon className="size-3" />
          {words.allow}
        </Choice>
        <Choice n={2} answer="refuse" disabled={sending} onClick={() => send({ allow: false })}>
          <XIcon className="size-3" />
          {words.refuse}
        </Choice>
      </>
    )
  }
  const options = item.ask.ask.options ?? []
  return (
    <>
      {options.map((option, index) => {
        const recommended = index === item.ask.ask.recommended
        return (
          <Choice key={`${index}:${option.label}`} n={index + 1} answer={index} primary={recommended} title={option.detail} disabled={sending} onClick={() => send({ option: index })}>
            {option.label}
            {recommended ? <span className="opacity-60">Recommended</span> : null}
          </Choice>
        )
      })}
      <FinTypedAnswer title={item.ask.title} options={options.length} disabled={sending} onAnswer={(words) => send({ answer: words })} className="max-w-80 min-w-48" />
    </>
  )
}

function ApprovalAnswers({ item, sending, send }: { item: ApprovalInboxItem; sending: boolean; send: (option: string) => void }) {
  const primary = item.permission.options.find((option) => option.kind === "allow_once") ?? item.permission.options[0]
  return (
    <>
      {item.permission.options.map((option, index) => (
        <Choice key={option.optionId} n={index + 1} answer={option.kind ?? option.optionId} primary={option === primary} disabled={sending} onClick={() => send(option.optionId)}>
          {option.name}
        </Choice>
      ))}
    </>
  )
}

/**
 * An agent's question form, a question at a time as over the composer (`question-form.tsx`): a tab each, 1–9 for the
 * question's answers (the Inbox presses them), ←/→ between questions, and Send answers with ⌘↩.
 */
function QuestionAnswers({ questions, sending, send }: { questions: NonNullable<ApprovalInboxItem["permission"]["questions"]>; sending: boolean; send: (answers: Record<string, string[]>) => void }) {
  const form = useQuestionSteps(questions)
  const ready = form.complete()
  const submit = () => {
    if (ready && !sending) send(form.payload())
  }
  const current = form.current
  return (
    <div data-inbox-questions className="flex w-full min-w-0 flex-col gap-2" onClick={(event) => event.stopPropagation()}>
      <QuestionTabs questions={form.shown} at={form.at} answered={(question) => form.answered(question)} onStep={form.setAt} />
      {current ? (
        <QuestionStep
          key={current.id}
          question={current}
          values={form.answers[current.id] ?? []}
          disabled={sending}
          onPick={(value) => form.pick(current, value)}
          onType={(text) => form.type(current, text)}
          onNext={form.next}
          onSend={submit}
        />
      ) : null}
      <div className="flex min-w-0 items-center justify-end gap-1.5">
        <AskSend label="Send answers" ready={ready} busy={sending} onSend={submit} />
      </div>
    </div>
  )
}

/**
 * An agent's proposal: what it changes, read from the proposal where its kind keeps it (Automations), and decided as there
 * (`decide`, which settles its ask too). Until the proposal is read, the ask's own answers.
 */
function ProposalAsk({ item, sending, setSending }: { item: AgentAskInboxItem; sending: boolean; setSending: (held: boolean) => void }) {
  const want = item.ask.want.kind === "proposal" ? item.ask.want : undefined
  const choices = <AskChoices card={agentAskCard(item.conversation, item.ask, harnessLabel(item.harness))} sending={sending} setSending={setSending} />
  if (!want) return choices
  return <ProposalChange of={want.of} proposal={want.proposal} fallback={choices} open={<OpenHint onOpen={() => openInboxItem(item)} />} />
}

/**
 * A Fin's proposal, which its Apex passed to the person: its change, decided here as on its own Thread's card; its
 * Decline until the change is read.
 */
function FinProposalAsk({ item, review, sending, send }: { item: FinInboxItem; review: AskReview; sending: boolean; send: (answer: FinAnswer) => void }) {
  const fallback = <FinAnswers item={item} sending={sending} send={send} />
  return <ProposalChange of={review.of} proposal={review.proposal} fallback={fallback} open={<OpenHint onOpen={() => openInboxItem(item)} />} />
}

/** A proposal's change where it's decided: another kind's card, or an automation's diff from the proposal Automations holds. */
function ProposalChange({ of, proposal: id, fallback, open }: { of: ProposalKind; proposal: string; fallback: ReactNode; open: ReactNode }) {
  if (of !== "automation")
    return (
      <div data-ask-answers className="flex min-w-0 flex-col pt-1 pl-7" onClick={(event) => event.stopPropagation()}>
        <ConfigProposalCard of={of} proposal={id} fallback={fallback} actions={open} />
      </div>
    )
  return <AutomationProposalChange proposal={id} fallback={fallback} open={open} />
}

/** An automation proposal's card: its diff, read from the proposal Automations holds, decided as there. */
function AutomationProposalChange({ proposal: id, fallback, open }: { proposal: string; fallback: ReactNode; open: ReactNode }) {
  const proposal = useAutomations((state) => proposalById(state, id))
  useEffect(() => {
    if (!proposal) void automations.load(true)
  }, [proposal])
  if (!proposal)
    return (
      <div data-ask-answers className="flex min-w-0 flex-wrap items-center gap-1.5 pt-1 pl-7">
        {fallback}
        {open}
      </div>
    )
  return (
    <div data-ask-answers data-inbox-proposal={proposal.id} className="flex min-w-0 flex-col pt-1 pl-7" onClick={(event) => event.stopPropagation()}>
      <ProposalBlock proposal={proposal} compact inThread actions={open} onDecide={(approve) => automations.decide(proposal.id, approve).then(Boolean)} />
    </div>
  )
}

/** A line of an Apex's plan that waits on the person: a question it asks, or their to-do. Answered as the plan is. */
export function PlanRow({ ask, selected, onSelect, onOpen }: { ask: PlanAsk; selected: boolean; onSelect: (key: string) => void; onOpen: () => void }) {
  const asked = planQuestion(ask.text)
  const key = planKey(ask)
  return (
    <ListRow
      rowKey={key}
      selected={selected}
      data-inbox-plan={ask.apex.name}
      data-inbox-plan-kind={asked ? "question" : "to-do"}
      onClick={() => onSelect(key)}
      className="h-auto flex-col items-stretch gap-1 py-2"
    >
      <div className="flex h-5 min-w-0 items-center gap-2">
        <span className="flex size-5 shrink-0 items-center justify-center text-attention">
          <ApexMark className="size-3.5" />
        </span>
        <span className="min-w-0 shrink truncate text-label text-muted-foreground">{ask.apex.name}</span>
        <span className={cn(ROW_META, "shrink-[4]")}>{asked ? "asks you" : "your to-do"}</span>
      </div>
      <p className={cn("pl-7 text-ui font-medium break-words text-foreground", !selected && "line-clamp-2")}>{asked?.question ?? ask.text}</p>
      {selected ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 pt-1 pl-7">
          {asked ? (
            <PlanQuestionAnswers thread={ask.apex.thread} apexName={ask.apex.name} section={ask.section} index={ask.index} options={asked.options} />
          ) : (
            <Choice n={1} answer="done" primary disabled={false} onClick={() => void checkPlan(ask.apex.thread, ask.section, ask.index, true)}>
              <CheckIcon className="size-3" />
              Mark done
            </Choice>
          )}
          <OpenHint onOpen={onOpen} />
        </div>
      ) : null}
    </ListRow>
  )
}

/** A line to read: its mark, title, where it ran, how it ended, and its age; the age gives way to Mark read and Open. */
export function ReadRow({ item, selected, read, onSelect, onSettle }: { item: ReadInboxItem; selected: boolean; read?: boolean; onSelect: (key: string) => void; onSettle: () => void }) {
  const failed = item.kind === "failed"
  const where = item.open.kind === "ref" ? workspaceName(item.open.ref.cwd) : undefined
  return (
    <ListRow
      rowKey={item.key}
      selected={selected}
      data-inbox-item={item.key}
      data-inbox-kind={item.kind}
      check={!read ? { label: item.title, revision: `${item.kind}:${item.at}` } : undefined}
      data-inbox-read={read || undefined}
      onClick={() => {
        onSelect(item.key)
        openInboxItem(item)
      }}
      className="h-auto min-h-10 py-1.5"
    >
      <span className="flex size-5 shrink-0 items-center justify-center">
        <LiveMark state={read ? "idle" : failed ? "failed" : "unread"} label={read ? "Read" : failed ? "Failed" : "Answer to read"}>
          <HarnessIcon harness={item.harness} />
        </LiveMark>
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className={cn("truncate text-ui", read ? "text-muted-foreground" : "font-medium text-foreground")} title={item.title}>{item.title}</span>
          {where && where !== item.title ? <span className={cn(ROW_META, "hidden max-w-48 @md/list:block")}>{where}</span> : null}
        </div>
        {failed ? <p className={cn("text-label break-words", !selected && "line-clamp-1", read ? "text-faint" : "text-negative")}>{item.detail ?? "Failed"}</p> : null}
      </div>
      <RowEnd
        className="w-14"
        age={<span className={ROW_AGE}>{formatRelative(item.at)}</span>}
        actions={
          read ? (
            <IconAction size="xs" label="Mark unread" keys={["U"]} data-inbox-unread onClick={onSettle}>
              <RotateCcwIcon />
            </IconAction>
          ) : (
            <IconAction size="xs" label="Mark read" keys={["E"]} data-inbox-settle onClick={onSettle}>
              <CheckIcon />
            </IconAction>
          )
        }
      />
    </ListRow>
  )
}

/** An automation with a finding or failure opens its page. */
export function AutomationFailRow({ rowKey, name, kind, at, selected, onSelect, onOpen }: { rowKey: string; name: string; kind: "failed" | "finished"; at: number; selected: boolean; onSelect: (key: string) => void; onOpen: () => void }) {
  return (
    <ListRow
      rowKey={rowKey}
      selected={selected}
      data-inbox-item={rowKey}
      data-inbox-kind="automation"
      onClick={() => {
        onSelect(rowKey)
        onOpen()
      }}
      className="h-9"
    >
      <span className="flex size-5 shrink-0 items-center justify-center">
        {kind === "failed" ? <LiveMark state="failed" label="Failed" /> : <ClipboardListIcon className="size-3.5 text-muted-foreground" />}
      </span>
      <span className="min-w-0 shrink truncate text-ui font-medium text-foreground">{name}</span>
      <span className={cn(ROW_META, "hidden shrink-[4] @md/list:block")}>Automation</span>
      <span className={cn("min-w-0 flex-1 truncate text-label", kind === "failed" ? "text-negative/90" : "text-muted-foreground")}>{kind === "failed" ? "Failed · Review run" : "Review findings"}</span>
      <span className={cn(ROW_AGE, "w-14")}>{formatRelative(at)}</span>
    </ListRow>
  )
}

/**
 * "New Apex: Billing alerts?": tasks no Apex took that share a topic (`ClusterProposal`), as one proposal with its
 * evidence and one action. Make it opens New Apex with the name, the folder and a drafted description; × waves it off
 * for 30 days. Never for one task: that would be a question on every unmatched one.
 */
export function ClusterRow({ proposal, now, selected, onSelect }: { proposal: ClusterProposal; now: number; selected: boolean; onSelect: (key: string) => void }) {
  const key = `cluster:${proposal.key}`
  const name = clusterName(proposal.cluster)
  return (
    <ListRow rowKey={key} selected={selected} data-inbox-cluster={proposal.key} onClick={() => onSelect(key)} className="h-auto flex-col items-stretch gap-1 py-2">
      <div className="flex h-5 min-w-0 items-center gap-2">
        <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
          <ApexMark className="size-3.5" />
        </span>
        <span className="min-w-0 shrink truncate text-ui font-medium text-foreground">{clusterTitle(proposal.cluster)}</span>
        <span className={cn(ROW_META, "min-w-0 shrink-[4] truncate")}>{clusterWords(proposal, now)}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <Choice n={1} answer="make" primary disabled={false} onClick={() => { inboxView.close(); openNewApex(proposal.folder, { key: proposal.key, name }) }}>
            Make it
          </Choice>
          <IconAction label="Not now: quiet for 30 days" onClick={() => muteCluster(proposal.key)} data-inbox-cluster-mute="">
            <XIcon className="size-3.5" />
          </IconAction>
        </span>
      </div>
      <p className={cn("pl-7 text-ui", selected ? "line-clamp-5 text-foreground" : "line-clamp-1 text-muted-foreground")}>{proposal.titles.join(" · ")}</p>
    </ListRow>
  )
}

/**
 * An Apex's proposed description (`ApexProfile.proposed`), in the Inbox's Proposed: who proposes it and why, with Use
 * this; Open shows it in the Apex's Overview, word by word, to edit there.
 */
export function DescriptionProposalRow({ apex, selected, onSelect, onOpen }: { apex: ApexEntry; selected: boolean; onSelect: (key: string) => void; onOpen: () => void }) {
  const key = `described:${apex.thread}`
  const proposed = apex.proposed
  if (!proposed) return null
  return (
    <ListRow rowKey={key} selected={selected} data-inbox-described={apex.name} onClick={() => onSelect(key)} className="h-auto flex-col items-stretch gap-1 py-2">
      <div className="flex h-5 min-w-0 items-center gap-2">
        <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
          <ApexMark className="size-3.5" />
        </span>
        <span className="min-w-0 shrink truncate text-ui font-medium text-foreground">{apex.name} proposes what it handles</span>
        {proposed.why ? <span className={cn(ROW_META, "min-w-0 shrink-[4] truncate")}>{proposed.why}</span> : null}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <Choice n={1} answer="use" primary disabled={false} onClick={() => void takeProposedDescription(apex.thread)}>
            Use this
          </Choice>
          <OpenHint onOpen={onOpen} />
        </span>
      </div>
      <p className={cn("pl-7 text-ui whitespace-pre-wrap", selected ? "line-clamp-6 text-foreground" : "line-clamp-1 text-muted-foreground")}>{proposed.text}</p>
    </ListRow>
  )
}
