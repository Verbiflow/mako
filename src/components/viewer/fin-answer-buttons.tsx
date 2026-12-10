import { CheckIcon, XIcon } from "lucide-react"
import { approvalWords, REVIEW_ON_MAC } from "@mako/host/contracts/children"
import type { AskReview } from "@mako/host/contracts/config-proposals"
import type { FinAsk, NativeAgent } from "@mako/host/contracts/native-agents"
import { FinTypedAnswer } from "@/components/composer/fin-typed-answer"
import { ASK_TOUCH } from "@/lib/ask-card"
import { cn } from "@/lib/utils"
import type { FinAnswer } from "@/state/fin-asks"

/**
 * An ask's answers as buttons, wherever a Fin's ask is drawn (the Shiver card, the Overview): an approval's two, or its
 * options with the recommended one first, and the person's own words (`typed`). `hint` adds who else could answer.
 * A proposal (`review`) is never approved here: its first answer leads to where its change is shown (`onReview`), or,
 * where there's no way there, says where that is; its second declines.
 */
export function FinAnswerButtons({
  agent,
  ask,
  apexTitle,
  sent,
  send,
  hint,
  typed = true,
  onReview,
  className,
}: {
  agent: NativeAgent
  ask: FinAsk
  apexTitle: string
  sent: FinAnswer | undefined
  send: (answer: FinAnswer) => void
  hint?: boolean
  /** Whether the person's own words are offered beside the options; a narrow list leaves them to the Fin's own page. */
  typed?: boolean
  /** Opens where a proposal's change is shown; without it, the buttons say where that is. */
  onReview?: (review: AskReview) => void
  className?: string
}) {
  const approval = ask.kind === "approval"
  const review = approval ? ask.review : undefined
  const words = approvalWords(ask)
  const options = ask.options ?? []
  const order = options
    .map((_, index) => index)
    .sort((left, right) =>
      left === ask.recommended ? -1 : right === ask.recommended ? 1 : 0
    )
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {approval ? (
        <>
          {review && !onReview ? (
            <p data-fin-review className="w-full text-label text-muted-foreground">{REVIEW_ON_MAC}</p>
          ) : (
            <button
              type="button"
              data-fin-answer={review ? "review" : "allow"}
              disabled={!review && Boolean(sent)}
              data-chosen={(!review && sent?.allow === true) || undefined}
              onClick={() => (review ? onReview?.(review) : send({ allow: true }))}
              className={cn(
                "pressable flex items-center gap-1.5 bg-foreground px-2.5 text-label font-medium text-background hover:bg-foreground/90 disabled:opacity-50",
                "h-7", ASK_TOUCH
              )}
            >
              {review ? null : <CheckIcon className="size-3.5" />}
              {words.allow}
            </button>
          )}
          <button
            type="button"
            data-fin-answer="refuse"
            disabled={Boolean(sent)}
            data-chosen={sent?.allow === false || undefined}
            onClick={() => send({ allow: false })}
            className={cn(
              "pressable flex items-center gap-1.5 bg-raised px-2.5 text-label font-medium text-foreground/85 hover:bg-fill-selected disabled:opacity-50",
              "h-7", ASK_TOUCH
            )}
          >
            <XIcon className="size-3.5" />
            {words.refuse}
          </button>
        </>
      ) : (
        order.map((index) => {
          const option = options[index]!
          const primary = index === order[0]
          return (
            <button
              key={`${index}:${option.label}`}
              type="button"
              data-fin-answer={index}
              data-recommended={index === ask.recommended || undefined}
              title={option.detail}
              disabled={Boolean(sent)}
              data-chosen={sent?.option === index || undefined}
              onClick={() => send({ option: index })}
              className={cn(
                "pressable flex items-center gap-1.5 px-2.5 text-label font-medium disabled:opacity-50",
                "h-7", ASK_TOUCH,
                primary
                  ? "bg-foreground text-background hover:bg-foreground/90"
                  : "bg-raised text-foreground/85 hover:bg-fill-selected"
              )}
            >
              {option.label}
              {index === ask.recommended ? (
                <span
                  className={cn(
                    "font-normal",
                    primary ? "text-background/70" : "text-faint"
                  )}
                >
                  Recommended
                </span>
              ) : null}
            </button>
          )
        })
      )}
      {approval || !typed ? null : (
        <FinTypedAnswer title={agent.title} options={options.length} disabled={Boolean(sent)} onAnswer={(words) => send({ answer: words })} />
      )}
      {hint ? (
        <span className="ml-auto text-label text-faint">
          {approval
            ? ask.named ? `${agent.title} waits on your answer` : `${agent.title} waits on this command`
            : `Or tell ${apexTitle}`}
        </span>
      ) : null}
    </div>
  )
}
