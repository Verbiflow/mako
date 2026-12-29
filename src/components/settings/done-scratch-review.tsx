import { useMemo, useState } from "react"
import { Action, Field, ListCard, ListCardRow } from "@/components/ui/kit"
import { ScratchChoice } from "@/components/tidy-storage"
import { localScratchAvailable } from "@/state/done-scratch"
import { usePreferenceScope } from "@/state/preference"
import { useThreadMarks } from "@/state/thread-marks"
import { useThreads } from "@/state/thread-store"
import { useThreadTitleLookup } from "@/state/thread-titles"

export function DoneScratchReview() {
  const scope = usePreferenceScope()
  return localScratchAvailable() ? <LocalDoneThreads key={scope.generation} /> : null
}

function LocalDoneThreads() {
  const [query, search] = useState("")
  const [limit, setLimit] = useState(6)
  const marks = useThreadMarks(state => state.byThread)
  const refs = useThreads(state => state.threads)
  const title = useThreadTitleLookup()
  // Only the local catalog can supply a choice. Marks also include Threads listed from other devices.
  const rows = useMemo(() => {
    const names = new Map<string, string>()
    for (const ref of refs) {
      const id = ref.threadId
      if (!id || names.has(id) || marks[id]?.status !== "done") continue
      names.set(id, title(id, ref.path) || ref.title || "Untitled Thread")
    }
    return Array.from(names)
  }, [marks, refs, title])
  if (!rows.length) return null
  const matches = rows.filter(([, name]) => name.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <details data-done-scratch>
      <summary className="cursor-pointer pb-2 text-ui font-medium">Test files in Done Threads</summary>
      <p className="mb-2 text-label text-muted-foreground">Check for temporary copies Mako created to measure search speed. Other files stay.</p>
      <Field className="mb-2 w-full" type="search" aria-label="Search Done Threads" placeholder="Search Done Threads" value={query}
        onChange={event => { search(event.target.value); setLimit(6) }} />
      <ListCard className="divide-y divide-border">
        {matches.slice(0, limit).map(([thread, name]) => (
          <ListCardRow key={thread} className="wrap-anywhere text-ui">
            {name}
            <ScratchChoice key={JSON.stringify(marks[thread])} thread={thread} />
          </ListCardRow>
        ))}
      </ListCard>
      {!matches.length && <p className="text-label text-muted-foreground">No matching Threads</p>}
      {matches.length > limit && <Action size="xs" onClick={() => setLimit(limit + 12)}>Show more Threads</Action>}
    </details>
  )
}
