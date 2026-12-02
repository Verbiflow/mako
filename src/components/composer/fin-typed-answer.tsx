import { useState } from "react"
import { AskSend } from "@/components/composer/ask-stepper"
import { cn } from "@/lib/utils"

/**
 * A Fin's question answered in the person's own words, wherever its options are drawn: the composer, the Shiver card
 * and the Inbox. Always there for a question, beside its options or as the one way to answer when it has none, so an
 * ask never leaves the person with nothing to answer with. Enter or ⌘↩ sends it; Send says so once there are words.
 */
export function FinTypedAnswer({ title, options, disabled, onAnswer, className }: {
  /** The Fin's title, for the field's label. */
  title: string
  /** How many options the question offers beside the field. */
  options: number
  disabled: boolean
  onAnswer: (words: string) => void
  className?: string
}) {
  const [words, setWords] = useState("")
  const send = () => {
    if (words.trim()) onAnswer(words.trim())
  }
  return (
    <form
      data-fin-typed
      className={cn("flex min-w-48 flex-1 items-center gap-1.5", className)}
      onSubmit={(event) => {
        event.preventDefault()
        send()
      }}
    >
      <input
        value={words}
        onChange={(event) => setWords(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing || event.defaultPrevented) return
          // ⌘↩ is this answer's, not the composer's send under it.
          event.preventDefault()
          event.stopPropagation()
          send()
        }}
        disabled={disabled}
        aria-label={`Answer ${title} in your own words`}
        placeholder={options ? "Or your own words" : "Your answer"}
        // Under a finger a thumb's height, and the 16 px under which iOS zooms into a field it focuses.
        className="h-7 min-w-0 flex-1 bg-fill-hover px-2 text-label text-foreground placeholder:text-faint focus:bg-fill-selected focus:outline-none pointer-coarse:h-11 pointer-coarse:text-prose"
      />
      {words.trim() ? <AskSend ready={!disabled} onSend={send} /> : null}
    </form>
  )
}
