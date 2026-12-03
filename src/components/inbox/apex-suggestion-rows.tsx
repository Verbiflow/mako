import { useEffect, useState } from "react"
import { XIcon } from "lucide-react"
import { leadWords, splitWords, type LeadSuggestion, type SplitSuggestion } from "@mako/host/contracts/apexes"
import { Choice } from "@/components/inbox/inbox-rows"
import { ApexMark } from "@/components/ui/apex-mark"
import { IconAction } from "@/components/ui/kit"
import { ListRow, ROW_META } from "@/components/ui/list"
import { cn } from "@/lib/utils"
import { draftApexDescription, openNewApex, openPromoteApex } from "@/state/apexes"
import { inboxView } from "@/state/inbox-view"
import { quietApexSuggestion } from "@/state/routing"

/** Each suggested Thread's drafted description, asked once a window: the card and the form show the same words. */
const drafted = new Map<string, Promise<string | undefined>>()

function useDraftedLine(conversation: string): string | undefined {
  const [line, setLine] = useState<string>()
  useEffect(() => {
    let current = true
    let asked = drafted.get(conversation)
    if (!asked) {
      asked = draftApexDescription(conversation)
      drafted.set(conversation, asked)
    }
    void asked.then((text) => {
      if (current) setLine(text?.split("\n", 1)[0]?.trim() || undefined)
    })
    return () => {
      current = false
    }
  }, [conversation])
  return line
}

/**
 * "Make Release prep an Apex?": a Thread that keeps starting Fins (`LeadSuggestion`), with what it would own in one
 * drafted line, else its newest Fins. Make it an Apex opens the form with that description; × quiets it for good.
 */
export function LeadSuggestionRow({ suggestion, selected, onSelect }: { suggestion: LeadSuggestion; selected: boolean; onSelect: (key: string) => void }) {
  const line = useDraftedLine(suggestion.conversation)
  return (
    <ListRow rowKey={suggestion.key} selected={selected} data-inbox-suggestion="lead" onClick={() => onSelect(suggestion.key)} className="h-auto flex-col items-stretch gap-1 py-2">
      <div className="flex h-5 min-w-0 items-center gap-2">
        <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
          <ApexMark className="size-3.5" />
        </span>
        <span className="min-w-0 max-w-[65%] shrink-0 truncate text-ui font-medium text-foreground">Make {suggestion.title} an Apex?</span>
        <span className={cn(ROW_META, "min-w-0 shrink-[4] truncate")}>{leadWords(suggestion)}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <Choice n={1} answer="make" primary disabled={false} onClick={() => { inboxView.close(); openPromoteApex(suggestion.conversation, suggestion.title, suggestion.key) }}>
            Make it an Apex
          </Choice>
          <IconAction label="Not for this Thread" onClick={() => quietApexSuggestion(suggestion.key)} data-inbox-suggestion-quiet="">
            <XIcon className="size-3.5" />
          </IconAction>
        </span>
      </div>
      <p className={cn("pl-7 text-ui", selected ? "line-clamp-4 text-foreground" : "line-clamp-1 text-muted-foreground")}>{line ?? suggestion.fins.join(" · ")}</p>
    </ListRow>
  )
}

/**
 * "Billing's Fins work in two projects": an Apex whose recent Fins cluster in more than one project
 * (`SplitSuggestion`). New Apex opens the form for the second project, named for it; × quiets it for good.
 */
export function SplitSuggestionRow({ suggestion, selected, onSelect }: { suggestion: SplitSuggestion; selected: boolean; onSelect: (key: string) => void }) {
  const other = suggestion.areas[1]!
  return (
    <ListRow rowKey={suggestion.key} selected={selected} data-inbox-suggestion="split" onClick={() => onSelect(suggestion.key)} className="h-auto flex-col items-stretch gap-1 py-2">
      <div className="flex h-5 min-w-0 items-center gap-2">
        <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
          <ApexMark className="size-3.5" />
        </span>
        <span className="min-w-0 shrink truncate text-ui font-medium text-foreground">An Apex for {other.name}?</span>
        <span className={cn(ROW_META, "min-w-0 shrink-[4] truncate")}>{suggestion.name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <Choice n={1} answer="split" primary disabled={false} onClick={() => { inboxView.close(); openNewApex(other.folder, undefined, { suggestion: suggestion.key, name: other.name }) }}>
            New Apex
          </Choice>
          <IconAction label="Keep it as it is" onClick={() => quietApexSuggestion(suggestion.key)} data-inbox-suggestion-quiet="">
            <XIcon className="size-3.5" />
          </IconAction>
        </span>
      </div>
      <p className={cn("pl-7 text-ui", selected ? "text-foreground" : "line-clamp-1 text-muted-foreground")}>{splitWords(suggestion)}. Each could be its own Apex.</p>
    </ListRow>
  )
}
