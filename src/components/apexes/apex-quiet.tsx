import { QUIET_APEX_MS, elsewhereWords, workedWords, type ApexElsewhere } from "@mako/host/contracts/apex-belonging"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { fileUnderApex, useApexElsewhere } from "@/state/apex-belonging"

/**
 * Where an Apex's work stands when it isn't in the Apex: once it's been quiet a day, when the person last worked it
 * ("Last worked Nov 17", `workedAt` by `apexWorkedAt`, which a Fin's report waking it never moves; undefined while a
 * Fin of it is at work), and the Thread its host's
 * router places under it that the person worked in since: "Latest work on this is in Mako performance and memory
 * usage · 2h", with Open and File it here. Two quiet lines in the Overview's own type, no border, no colour; nothing
 * at all while the Apex is where its work is.
 */
export function ApexQuiet({ thread, name, workedAt, now, onOpen, className }: { thread: string | undefined; name: string; workedAt: number | undefined; now: number; onOpen: (row: ApexElsewhere) => void; className?: string }) {
  const elsewhere = useApexElsewhere(thread)
  const latest = elsewhere[0]
  const quiet = workedAt !== undefined && now - workedAt > QUIET_APEX_MS
  if (!thread || (!quiet && !latest)) return null
  return (
    <div data-apex-quiet={thread} className={cn("flex flex-col px-2 pb-1 text-label", className)}>
      {quiet ? <p data-apex-worked className="flex h-6 items-center text-faint">{workedWords(workedAt, now)}</p> : null}
      {latest ? (
        <div data-apex-elsewhere={latest.thread} title={`${elsewhereWords(latest.title)}, worked ${formatRelative(latest.workedAt)} ago`} className="flex min-h-6 min-w-0 items-center gap-1.5 text-muted-foreground">
          <span className="min-w-0 truncate">
            Latest work on this is in <span className="text-foreground">{latest.title}</span>
          </span>
          <span className="tabular shrink-0 text-faint">· {formatRelative(latest.workedAt)}</span>
          <span className="ml-auto flex shrink-0 items-center gap-0.5">
            <button type="button" data-apex-elsewhere-open onClick={() => onOpen(latest)} className="pressable px-1.5 py-0.5 text-faint hover:bg-fill-hover hover:text-foreground">
              Open
            </button>
            <button type="button" data-apex-elsewhere-file onClick={() => void fileUnderApex(latest.thread, { thread, name })} className="pressable px-1.5 py-0.5 text-faint hover:bg-fill-hover hover:text-foreground">
              File it here
            </button>
          </span>
        </div>
      ) : null}
    </div>
  )
}
