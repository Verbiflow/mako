import { useMemo, useState } from "react"
import { ListCard, ListCardRow, Select } from "@/components/ui/kit"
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
  const [selected, select] = useState("")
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
  const thread = rows.find(([id]) => id === selected)?.[0]
  const mark = thread && marks[thread]
  return (
    <section data-done-scratch>
      <h3 className="pb-2 text-ui font-medium">Benchmark copies in Done Threads</h3>
      <ListCard>
        <ListCardRow>
          <Select className="w-full min-w-0" aria-label="Done Thread on this device" value={thread ?? ""} onChange={event => select(event.target.value)}>
            <option value="">Choose a Done Thread on this device</option>
            {rows.map(([id, name]) => <option key={id} value={id}>{name} · {id.slice(0, 8)}</option>)}
          </Select>
          {thread && mark ? <ScratchChoice key={JSON.stringify([thread, mark.statusAt, mark.by, mark.doneRequest])} thread={thread} /> : null}
        </ListCardRow>
      </ListCard>
    </section>
  )
}
