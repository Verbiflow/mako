import { Keys } from "@/components/ui/kit"
import { cn } from "@/lib/utils"

/**
 * The key beside a suggested next prompt (`usePromptSuggestion`), at the end of the composer's first line: Tab takes
 * it, and so does a click on the key itself. Under a finger, with no Tab to press, it says `words` instead.
 */
export function SuggestionKey({ onTake, words, className }: { onTake(): void; words?: string; className?: string }) {
  return (
    <button
      type="button"
      aria-label="Use the suggested prompt"
      title="Use the suggestion"
      data-suggestion-key
      // Pressed, the textarea keeps focus: the draft takes the words and the caret stays where the person types.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onTake}
      className={cn("absolute top-3 right-3 z-10 inline-flex items-center gap-1 text-label text-faint hover:text-foreground", className)}
    >
      {words ?? <Keys keys={["Tab"]} />}
    </button>
  )
}
