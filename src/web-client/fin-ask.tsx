import { useState } from "react"
import { CheckIcon, ChevronRightIcon, XIcon } from "lucide-react"
import { approvalWords, askWords, REVIEW_ON_MAC } from "@mako/host/contracts/children"
import { answerFin, type FinAnswer, type PersonAsk } from "@/state/fin-asks"
import { VARIABLES_ON_MAC } from "./variables-words"
import { WebVariablesFields } from "./variables-fields"
import { canProvideHere } from "@/state/project-variables"
import { WebHarnessIcon } from "./harness-icon"
import { LiveMark } from "@/components/ui/live-mark"
import { FinTypedAnswer } from "@/components/composer/fin-typed-answer"
import { ASK_TOUCH } from "@/lib/ask-card"
import { cn } from "@/lib/utils"
import { webHarnessLabel } from "./labels"
import { InboxSource } from "./inbox-source"
import { noteAnswered } from "./install"

/**
 * In an Apex's dock, where its own ask would be: what one of its Fins asks the person, in the desk's Inbox card's
 * anatomy (`inbox-view.tsx`): the Fin's mark, where it is and its harness, the question, and its answers in a row, the
 * one it recommends filled, each a thumb's height. The card owns its answer field so an arriving question
 * cannot turn a draft addressed to a different Fin into an answer.
 */
export function FinAskCard(props: Parameters<typeof AnswerableFinAskCard>[0]) {
  if (props.inbox && props.ask.limit?.waiting) return (
    <div className="px-4 pb-3" data-limit-inbox={props.ask.ask.id}>
      <InboxSource label={`Open ${props.from ?? props.ask.title}`} onOpen={props.onOpen}>
        <span className="wrap-anywhere">{props.from ?? props.ask.title}</span>
      </InboxSource>
      <p className="text-ui wrap-anywhere text-foreground">{props.ask.question}</p>
      <p className="mt-1 text-label text-muted-foreground">Continues automatically. Open the Thread to use another account or harness now.</p>
    </div>
  )
  if (props.ask.limit?.waiting) return props.from ? <div className="web-ask flex flex-col gap-2 px-3.5 py-3" data-limit-inbox={props.ask.ask.id}>
    <p className="text-ui text-foreground">{props.ask.question}</p>
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="text-label text-muted-foreground">Continues automatically. Open the Thread to use another account or harness now.</span>
      <span className="flex-1" />
      {props.onOpen ? <button type="button" data-fin-open className={cn("pressable flex items-center px-1.5 py-1 text-label text-faint", ASK_TOUCH)} onClick={props.onOpen}>Open</button> : null}
    </div>
  </div> : null
  return <AnswerableFinAskCard {...props} />
}

function AnswerableFinAskCard({ apex, ask, more, from, onOpen, inbox }: { inbox?: boolean; apex: string; ask: PersonAsk; more: number; from?: string; onOpen?: () => void }) {
  const [sent, setSent] = useState<FinAnswer | undefined>(undefined)
  const send = (answer: FinAnswer) => {
    if (sent) return
    setSent(answer)
    noteAnswered()
    void answerFin(apex, ask, answer).then((answered) => {
      if (!answered) setSent(undefined)
    })
  }
  const approval = ask.ask.kind === "approval"
  const options = ask.ask.options ?? []
  const busy = Boolean(sent)
  const mark = <LiveMark kind="fin" state="needs" size={18}><WebHarnessIcon harness={ask.harness} /></LiveMark>
  return (
    <div className={inbox ? "min-w-0" : "web-ask"} data-ask="fin" data-fin-ask={ask.ask.kind} data-fin={ask.fin} data-in-inbox={from ? true : undefined}>
      <div className={cn("flex flex-col gap-2", inbox ? "px-4 pb-3" : "px-3.5 py-3")} aria-busy={busy || undefined} data-busy={busy || undefined}>
        {inbox ? (
          <div data-ask-head className="-mb-2">
            <InboxSource label={`Open ${from ?? ask.title} for ${ask.title} · ${webHarnessLabel(ask.harness)}`} onOpen={onOpen}>
              {mark}
              <span className="min-w-0 wrap-anywhere">
                {from && from !== ask.title ? <>{from} <span aria-hidden>·</span> </> : null}
                <span className="font-medium">{ask.title}</span>
              </span>
              <span className="shrink-0 text-faint">{webHarnessLabel(ask.harness)}</span>
            </InboxSource>
          </div>
        ) : (
          <div data-ask-head className="flex h-5 min-w-0 items-center gap-2">
            {mark}
            <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-label text-faint">
              {from ? (
                <>
                  <span className="min-w-0 shrink truncate">{from}</span>
                  <ChevronRightIcon aria-hidden className="size-3 shrink-0 opacity-60" />
                </>
              ) : null}
              <span className="min-w-0 flex-1 truncate font-medium text-foreground/90">{ask.title}</span>
              <span aria-hidden className="shrink-0 opacity-60">·</span>
              <span className="shrink-0">{webHarnessLabel(ask.harness)}</span>
            </span>
            {more ? <span className="shrink-0 text-label text-faint">{more} more</span> : null}
          </div>
        )}
        <p data-ask-question className={cn("text-ui wrap-anywhere text-foreground", inbox ? "font-medium" : "pl-7")}>{askWords(ask)}</p>
        {ask.ask.action ? <p className={cn("-mt-1 text-label wrap-anywhere text-muted-foreground", !inbox && "max-h-40 overflow-y-auto pl-7")}>{ask.ask.action}</p> : null}
        <div data-ask-answers className={cn("flex min-w-0 flex-wrap items-center", inbox ? "gap-2 [&_[data-fin-typed]]:basis-full [&_input]:min-h-11 [&_input]:px-3" : "gap-1.5 pl-7", inbox && approval && "gap-3")} role="group" aria-label="Answers">
          {ask.ask.provide && canProvideHere(ask.ask.provide) ? (
            // The Fin's values are typed here and written to the account, then its allow goes through its Apex.
            <div className="w-full">
              <WebVariablesFields key={JSON.stringify([apex, ask.fin, ask.ask.id])} provide={ask.ask.provide} allow="Provide" keep="Not now" onAnswer={(allow) => { noteAnswered(); return answerFin(apex, ask, { allow }) }} />
            </div>
          ) : ask.ask.review || ask.ask.provide ? (
            // A proposal is approved only where its change is shown, and an MCP server's values are kept on the Mac that runs it.
            <>
              <p data-fin-review className="w-full text-label text-muted-foreground">{ask.ask.provide ? `${VARIABLES_ON_MAC}.` : REVIEW_ON_MAC}</p>
              <button type="button" data-fin-answer="refuse" disabled={busy} data-chosen={sent?.allow === false || undefined} onClick={() => send({ allow: false })} className={inbox ? "web-ask-option min-w-0 flex-1" : cn(ASK_BUTTON, ASK_TOUCH, ASK_QUIET)}>
                <XIcon className="size-3" />
                Decline
              </button>
            </>
          ) : approval ? (
            <>
              <button type="button" data-fin-answer="allow" data-primary disabled={busy} data-chosen={sent?.allow === true || undefined} onClick={() => send({ allow: true })} className={inbox ? "web-ask-option min-w-0 flex-1" : cn(ASK_BUTTON, ASK_TOUCH, ASK_PRIMARY)}>
                <CheckIcon className="size-3" />
                {approvalWords(ask.ask).allow}
              </button>
              <button type="button" data-fin-answer="refuse" disabled={busy} data-chosen={sent?.allow === false || undefined} onClick={() => send({ allow: false })} className={inbox ? "web-ask-option min-w-0 flex-1" : cn(ASK_BUTTON, ASK_TOUCH, ASK_QUIET)}>
                <XIcon className="size-3" />
                {approvalWords(ask.ask).refuse}
              </button>
            </>
          ) : (
            options.map((option, index) => {
              const recommended = index === ask.ask.recommended
              return (
                <button
                  key={`${index}:${option.label}`}
                  type="button"
                  data-fin-answer={index}
                  data-primary={(!inbox && recommended) || undefined}
                  data-recommended={recommended || undefined}
                  data-chosen={sent?.option === index || undefined}
                  disabled={busy}
                  onClick={() => send({ option: index })}
                  className={inbox ? "web-ask-option web-ask-choice flex-wrap justify-start gap-x-2 gap-y-0.5 text-left wrap-anywhere" : cn(ASK_BUTTON, ASK_TOUCH, recommended ? ASK_PRIMARY : ASK_QUIET, option.detail && "h-auto min-h-11 flex-wrap py-2 text-left [@media(pointer:coarse)]:h-auto")}
                >
                  <span className={inbox ? "font-medium" : undefined}>{option.label}</span>
                  {inbox && sent?.option === index ? (
                    <span role="status" className="ml-auto flex items-center gap-1 text-label"><CheckIcon className="size-3.5" />Sending…</span>
                  ) : recommended ? <span className={inbox ? "ml-auto text-label text-attention" : "opacity-60"}>Recommended</span> : null}
                  {/* The desk says an option's detail in its tooltip; a finger has none, so it's under the label. */}
                  {option.detail ? <span className={inbox ? "w-full text-label text-muted-foreground" : "w-full opacity-70"}>{option.detail}</span> : null}
                </button>
              )
            })
          )}
          {!approval && !ask.ask.review && !ask.ask.provide ? <FinTypedAnswer title={ask.title} options={options.length} disabled={busy} onAnswer={(words) => send({ answer: words })} className="min-w-40" /> : null}
          {!inbox && from && onOpen ? (
            <>
              <span className="flex-1" />
              <button type="button" data-fin-open onClick={onOpen} className={cn("pressable flex items-center px-1.5 py-1 text-label text-faint", ASK_TOUCH)}>
                Open
              </button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}

/**
 * The desk's Inbox answers (`inbox-view.tsx`): the one to take filled with the text colour, the rest quiet, Refuse as
 * neutral as any other answer; `ASK_TOUCH` makes each a thumb's 44 px under a finger.
 */
const ASK_BUTTON = "pressable flex h-7 items-center gap-1.5 px-2.5 text-label transition-colors disabled:opacity-50"
const ASK_PRIMARY = "bg-foreground text-background data-[chosen]:opacity-100"
const ASK_QUIET = "bg-fill-hover text-foreground"
