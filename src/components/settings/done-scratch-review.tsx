import { useMemo, useState } from "react"
import { Action, ListCard, ListCardRow, Select } from "@/components/ui/kit"
import { formatBytes } from "@/lib/format"
import { localScratchAvailable, previewScratch, type ScratchReview } from "@/state/done-scratch"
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

function ScratchChoice({ thread }: { thread: string }) {
  const [review, setReview] = useState<ScratchReview>()
  const [busy, setBusy] = useState(false)
  async function read() {
    setBusy(true)
    setReview({ line: "Checking scratch…" })
    setReview(await previewScratch(thread))
    setBusy(false)
  }
  async function remove() {
    if (!review?.approve) return
    setBusy(true)
    setReview({ line: "Removing verified copies…" })
    setReview({ line: await review.approve() })
    setBusy(false)
  }
  return (
    <div className="flex flex-wrap items-center gap-2 pt-2">
      <div role="status" className="min-w-0 basis-full text-label text-muted-foreground">
        {review?.allocatedBytes ? (
          <p className="text-foreground">
            Remove only verified index benchmark copies ({formatBytes(review.allocatedBytes)} allocated)
            from this Thread and its closed Fins on this device? Other files and cleanup settings stay as they are.
          </p>
        ) : null}
        {review?.line}
      </div>
      <Action tone="tonal" size="xs" disabled={busy} onClick={read}>{review ? "Refresh" : "Preview copies"}</Action>
      {review?.approve ? <Action tone="danger" size="xs" onClick={remove}>Remove copies</Action> : null}
    </div>
  )
}
