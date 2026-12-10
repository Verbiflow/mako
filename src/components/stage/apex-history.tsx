import { Composer } from "@/components/composer/composer"
import { Action } from "@/components/ui/kit"
import { openThreadById, useApexHistory } from "@/state/thread-sessions"

/**
 * The composer, or over an Apex's earlier conversation, one line saying it's history and the way to the one that
 * leads its Fins now. Only an Apex's newest conversation is written to: a message to an earlier one would wake a
 * conversation that no longer speaks for it.
 */
export function ComposerOrHistory() {
  const apex = useApexHistory()
  if (!apex) return <Composer />
  return (
    <div data-apex-history className="flex min-h-(--composer-rest) shrink-0 items-center justify-center gap-3 px-6 pb-3 text-ui text-muted-foreground">
      <span className="min-w-0">An earlier conversation of this Apex. Its Fins went on with the newest.</span>
      <Action tone="tonal" size="sm" className="shrink-0" onClick={() => openThreadById(apex)}>
        Open the newest
      </Action>
    </div>
  )
}
