import { useEffect, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { formatChord } from "@/extend/commands"
import { ASK_TOUCH } from "@/lib/ask-card"
import { cn } from "@/lib/utils"
import { askLater, askNow, isLater, useAskLater } from "@/state/ask-later"

/*
 * What an agent asks the person, over the composer, one question at a time: a permission, a question form, an ask
 * through Mako's tools and a Fin's ask all wear this one card (`AskCard`). "2 of 4" steps through them (a question
 * form's tabs, `question-form.tsx`), 1–9 pick the answers, and Later folds the card to a line without answering, the
 * agent still waiting. The card is a raised panel (`.raised-panel`) a gap above the composer, so it parts from the
 * transcript and from the composer under it. Answers are tone fills, never outlines, and their keys quiet caps with no
 * edge.
 */

const CHOICE = "pressable flex h-7 min-w-0 items-center gap-1.5 px-2 text-label transition-colors duration-100 disabled:opacity-50"

/** How a choice reads: the one to take first, a choice among equals, the one picked in a form, or a refusal. */
export type ChoiceTone = "primary" | "quiet" | "selected" | "refuse"

const TONES = {
  primary: "bg-foreground text-background hover:opacity-90",
  quiet: "bg-fill-hover text-foreground hover:bg-fill-selected",
  selected: "bg-fill-selected font-medium text-foreground",
  refuse: "bg-fill-hover text-negative/90 hover:bg-negative/10 hover:text-negative",
} satisfies Record<ChoiceTone, string>

/** The send chord, as the card's Send says it. */
const SEND_KEYS = formatChord("mod+enter")

/**
 * An answer with the number key that picks it (`data-ask-choice`, which the card and the Inbox press), tone-filled.
 * Past 9 it has no key, and is still a button.
 */
export function AskChoice({ n, tone = "quiet", className, children, ...button }: ComponentProps<"button"> & { n: number; tone?: ChoiceTone }) {
  return (
    <button
      type="button"
      data-ask-choice={n <= 9 ? n : undefined}
      data-key-hint={n <= 9 ? n : undefined}
      data-key-inverted={tone === "primary" || undefined}
      aria-keyshortcuts={n <= 9 ? String(n) : undefined}
      {...button}
      className={cn(CHOICE, ASK_TOUCH, TONES[tone], className)}
    >
      {children}
    </button>
  )
}

/** A text button in the card's footer: Later, Cancel, Dismiss. */
export function AskQuiet({ className, keys, children, ...button }: ComponentProps<"button"> & { keys?: string }) {
  return (
    <button
      type="button"
      data-keys-after={keys}
      {...button}
      className={cn("pressable flex h-7 shrink-0 items-center gap-1.5 px-2 text-label text-muted-foreground transition-colors duration-100 hover:bg-fill-hover hover:text-foreground disabled:opacity-50", ASK_TOUCH, className)}
    >
      {children}
    </button>
  )
}

/** Send, labelled with its chord: filled once there is something to send. */
export function AskSend({ ready, busy, label = "Send", onSend, className }: { ready: boolean; busy?: boolean; label?: string; onSend: () => void; className?: string }) {
  return (
    <button
      type="button"
      data-ask-send
      data-keys-after={SEND_KEYS.join("")}
      data-key-inverted={ready || undefined}
      disabled={!ready || busy}
      aria-keyshortcuts="Meta+Enter"
      onClick={onSend}
      className={cn(CHOICE, ASK_TOUCH, "shrink-0", ready ? TONES.primary : "bg-fill-hover text-muted-foreground", className)}
    >
      {label}
    </button>
  )
}

/** "2 of 4" with the steps either side; nothing for a single ask. */
export function AskSteps({ at, count, onStep }: { at: number; count: number; onStep: (index: number) => void }) {
  if (count <= 1) return null
  const step = "pressable grid size-6 place-items-center text-faint transition-colors duration-100 hover:bg-fill-hover hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent"
  return (
    <span data-ask-steps={`${at + 1}/${count}`} className="flex shrink-0 items-center gap-0.5 text-label text-faint">
      <button type="button" data-ask-step="prev" aria-label="Previous question" aria-keyshortcuts="ArrowLeft" disabled={at <= 0} onClick={() => onStep(at - 1)} className={step}>
        <ChevronLeftIcon className="size-3.5" />
      </button>
      <span className="tabular min-w-12 text-center" aria-live="polite">
        {at + 1} of {count}
      </span>
      <button type="button" data-ask-step="next" aria-label="Next question" aria-keyshortcuts="ArrowRight" disabled={at >= count - 1} onClick={() => onStep(at + 1)} className={step}>
        <ChevronRightIcon className="size-3.5" />
      </button>
    </span>
  )
}

const TYPING = "input, textarea, select, [contenteditable=''], [contenteditable='true']"

/** Focus nobody is using: on nothing, or in the composer with nothing written in it. */
function idleFocus(): boolean {
  const active = document.activeElement
  if (!active || active === document.body) return true
  if (!active.closest("[data-composer]") || !active.matches(TYPING)) return false
  const value = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.value : active.textContent
  return !value?.trim()
}

/**
 * The card over the composer. `askKey` names the ask for Later; `steps` and `at` say where in a run of questions or asks
 * the card stands. The card takes focus as it arrives unless the person is writing, so 1–9 answer straight away; keys
 * are the card's only while focus is in it.
 *
 * `onSend`: what ⌘↩ sends from anywhere in the card (a form's answers). `summary`: the folded line Later leaves.
 */
export function AskCard({
  askKey,
  at = 0,
  steps = 1,
  onStep,
  head,
  nav,
  summary,
  onSend,
  footer,
  later = true,
  busy,
  children,
  className,
  ...rest
}: Omit<ComponentProps<"div">, "children"> & {
  askKey: string
  at?: number
  steps?: number
  onStep?: (index: number) => void
  head: ReactNode
  /** What steps through the card in its head, in place of "2 of 4" (a question form's tabs). */
  nav?: ReactNode
  summary: string
  onSend?: () => void
  /** Footer controls before Send: Cancel, Dismiss, Send itself. */
  footer?: ReactNode
  later?: boolean
  busy?: boolean
  children: ReactNode
}) {
  const folded = useAskLater((state) => later && isLater(state, askKey))
  const root = useRef<HTMLDivElement>(null)
  /** Brought back with Answer: the card takes the keys whatever has them. */
  const reopened = useRef(false)
  /** The card had the keys, and nothing outside it took them since. */
  const held = useRef(false)

  // Arriving, or brought back from Later, the card takes focus from nobody, so its keys work at once.
  useEffect(() => {
    if (folded) return
    if (reopened.current || idleFocus()) root.current?.focus({ preventScroll: true })
    reopened.current = false
  }, [askKey, folded])

  // A step that moved on took the focused answer with it: focus stays in the card, never on the page.
  useLayoutEffect(() => {
    const active = document.activeElement
    if (held.current && (!active || active === document.body)) root.current?.focus({ preventScroll: true })
  }, [at, steps])

  if (folded)
    return (
      <div data-ask-later={askKey} className={cn("raised-panel mb-2 flex min-h-9 shrink-0 items-center gap-2 px-4 py-1 text-label", className)}>
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-attention" />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{summary}</span>
        <AskQuiet
          data-ask-now
          onClick={() => {
            reopened.current = true
            askNow(askKey)
          }}
          className="text-foreground"
        >
          Answer
        </AskQuiet>
      </div>
    )

  const step = (index: number) => {
    if (!onStep || index < 0 || index >= steps) return
    onStep(index)
  }
  // Put off from the keyboard, the composer has the keys again.
  const putOff = () => {
    held.current = false
    askLater(askKey)
    document.querySelector<HTMLElement>("[data-composer] [contenteditable='true'], [data-composer] textarea")?.focus({ preventScroll: true })
  }
  return (
    <div
      ref={root}
      tabIndex={-1}
      role="group"
      aria-label={summary}
      aria-busy={busy || undefined}
      data-ask-card={askKey}
      {...rest}
      onFocus={() => {
        held.current = true
      }}
      onBlur={(event) => {
        // An answer leaving with its step blurs to nothing; only focus taken elsewhere lets go of the keys.
        if (event.relatedTarget && !root.current?.contains(event.relatedTarget)) held.current = false
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return
        const target = event.target instanceof HTMLElement ? event.target : null
        const typing = Boolean(target?.matches(TYPING))
        const plain = !event.metaKey && !event.ctrlKey && !event.altKey
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && onSend) {
          event.preventDefault()
          event.stopPropagation()
          onSend()
          return
        }
        if (event.key === "Escape" && later) {
          event.preventDefault()
          event.stopPropagation()
          putOff()
          return
        }
        if (typing || !plain) return
        if (/^[1-9]$/.test(event.key)) {
          const choice = [...(root.current?.querySelectorAll<HTMLButtonElement>(`[data-ask-choice="${event.key}"]`) ?? [])].find((each) => each.getClientRects().length)
          if (!choice) return
          event.preventDefault()
          if (!choice.disabled) choice.click()
          return
        }
        if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && steps > 1) {
          event.preventDefault()
          step(at + (event.key === "ArrowRight" ? 1 : -1))
        }
      }}
      className={cn("raised-panel animate-enter mb-2 flex shrink-0 flex-col gap-2 px-4 py-3 outline-none", className)}
    >
      <div className="flex min-h-6 min-w-0 items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-ui text-foreground/90">{head}</div>
        {nav ?? <AskSteps at={at} count={steps} onStep={step} />}
      </div>
      {children}
      {later || footer ? (
        <div className="flex min-w-0 items-center gap-1.5">
          {later ? (
            <AskQuiet data-ask-later-button keys="Esc" onClick={putOff}>
              Later
            </AskQuiet>
          ) : null}
          <span className="flex-1" />
          {footer}
        </div>
      ) : null}
    </div>
  )
}
