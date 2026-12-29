import { useState } from "react"
import type { TidyStorage } from "@mako/host/contracts/storage"
import { IfCanReveal } from "@/components/ui/machine-gate"
import { desktop } from "@/state/desktop"
import { useThreadTitleLookup } from "@/state/thread-titles"
import { Action, Select } from "@/components/ui/kit"
import { formatAgo, formatBytes, plural } from "@/lib/format"
import { localScratchAvailable, previewCheckout, previewScratch, type StorageChoice } from "@/state/done-scratch"

export function ScratchChoice({ thread }: { thread: string }) {
  return <Choice thread={thread} checkout={false} />
}

function Choice({ thread, checkout }: { thread: string; checkout: boolean }) {
  const [review, setReview] = useState<StorageChoice>()
  const [busy, setBusy] = useState(false)
  async function read() {
    setBusy(true)
    setReview({ line: checkout ? "Checking the checkout…" : "Checking scratch…" })
    setReview(await (checkout ? previewCheckout : previewScratch)(thread))
    setBusy(false)
  }
  async function remove() {
    if (!review?.approve) return
    setBusy(true)
    setReview({ line: checkout ? "Retiring the checkout…" : "Removing verified copies…" })
    const result = await review.approve()
    setReview(typeof result === "string" ? { line: result } : result)
    setBusy(false)
  }
  return (
    <div className="flex flex-wrap items-center gap-2 pt-2">
      <div role="status" className="min-w-0 basis-full text-label text-muted-foreground">
        {checkout && review?.approve ? (
          <p className="text-foreground">
            Retire this Fin’s checkout on this device? {review.allocatedBytes != null ? `It occupies ${formatBytes(review.allocatedBytes)} allocated. ` : "Allocation unknown. "}
            Commits, scratch, history and other checkouts stay. The Fin’s status won’t change.
          </p>
        ) : !checkout && review?.allocatedBytes ? (
          <p className="text-foreground">
            Remove only verified index benchmark copies ({formatBytes(review.allocatedBytes)} allocated)
            from this Thread and its closed Fins on this device? Other files stay. This can’t be undone.
          </p>
        ) : null}
        {review?.line}
        {review?.recovery ? <p className="mt-1 select-text wrap-anywhere text-foreground">{review.recovery}</p> : null}
      </div>
      {review?.recovery ? (
        <IfCanReveal>
          <Action tone="tonal" size="xs" onClick={() => { if (review.recovery) void desktop.showInFolder(review.recovery) }}>Show recovery folder</Action>
        </IfCanReveal>
      ) : null}
      <Action tone="tonal" size="xs" disabled={busy} onClick={read}>{review ? "Refresh" : checkout ? "Preview checkout" : "Preview copies"}</Action>
      {review?.approve ? <Action tone="danger" size="xs" onClick={remove}>{checkout ? "Retire checkout" : "Remove copies"}</Action> : null}
    </div>
  )
}

type Row = TidyStorage["threads"][number]

function basis(row: Pick<Row, "lengths" | "measuredAt" | "partial">) {
  return [row.lengths ? "Logical" : "Allocated", row.partial && "partial", formatAgo(row.measuredAt)].filter(Boolean).join(" · ")
}

function FinCheckouts({ report }: { report: TidyStorage }) {
  const [selected, select] = useState("")
  const title = useThreadTitleLookup()
  const ids = report.checkouts ?? []
  const rows = new Map(report.threads.map(row => [row.thread, row]))
  const thread = ids.includes(selected) ? selected : ""
  if (!ids.length) return null
  return (
    <div className="border-t border-border py-2">
      <p className="text-ui font-medium text-foreground">Review one checkout · {plural(ids.length, "closed Fin")}</p>
      <p className="mb-2">Choose a Fin to check its files, activity and owner. Open ancestors and pending follow-ups can keep a checkout here.</p>
      <Select aria-label="Closed Fin on this device" className="w-full min-w-0" value={thread} onChange={event => select(event.target.value)}>
        <option value="">Choose a closed Fin</option>
        {ids.map(id => <option key={id} value={id}>{title(id) || rows.get(id)?.title || "Fin"} · {id.slice(0, 8)}</option>)}
      </Select>
      {thread ? <Choice key={thread} thread={thread} checkout /> : null}
    </div>
  )
}

function Family({ rows, offered }: { rows: Row[]; offered?: string }) {
  const first = rows[0]!
  const count = first.familyMembers ?? rows.length
  const bytes = first.familyBytes ?? rows.reduce((sum, row) => sum + row.bytes, 0)
  return (
    <details className="border-t border-border py-2">
      <summary className="cursor-pointer text-ui font-medium wrap-anywhere">
        <span className="float-right ml-2 tabular-nums">{formatBytes(bytes)} cached</span>
        {first.familyTitle || (first.family === first.thread && first.title) || `Thread ${first.family.slice(0, 8)}`}
        <span className="ml-1 text-label font-normal text-muted-foreground">· {plural(count, "Thread")}{first.familyDone ? " · Done" : ""}</span>
      </summary>
      {first.closedFins ? <p className="pt-1 text-label text-muted-foreground">{plural(first.closedFins, "closed Fin")}. Closing a Fin doesn’t release its files.</p> : null}
      {count > 32 ? <p className="pt-1 text-label text-muted-foreground">Scratch stays together above the 32-Thread limit. Review closed Fins’ checkouts individually.</p> : null}
      {rows.length < count ? <p className="pt-1 text-label text-muted-foreground">Showing {rows.length} of {count} measured members.</p> : null}
      {count <= 32 && first.family !== offered && first.familyDone && !rows.some(row => row.thread === first.family) && localScratchAvailable()
        ? <ScratchChoice thread={first.family} /> : null}
      {rows.map(row => (
        <div key={row.thread} className="mt-2 border-l border-border pl-3 text-label wrap-anywhere text-muted-foreground">
          <p className="text-foreground">{row.title || "Untitled Thread"} · {row.thread.slice(0, 8)}{row.closed ? " · Closed Fin" : row.family !== row.thread ? " · Fin" : ""}{row.done ? " · Done" : ""}</p>
          <p>{[
            row.parts.scratch > 0 && `Scratch ${formatBytes(row.parts.scratch)}`,
            row.parts.data > 0 && `Retained data ${formatBytes(row.parts.data)}`,
            row.parts.worktree > 0 && `Worktree ${formatBytes(row.parts.worktree)}`,
          ].filter(Boolean).join(" · ")}</p>
          <p>{basis(row)}</p>
          <p>Keep · {row.hold ?? "Outputs, history and unverified files stay."}</p>
          {count <= 32 && row.thread !== offered && row.done && !row.hold && row.parts.scratch > 0 && localScratchAvailable() ? <ScratchChoice thread={row.thread} /> : null}
        </div>
      ))}
    </details>
  )
}

export function TidyStorageList({ report }: { report: TidyStorage }) {
  const [limit, setLimit] = useState(4)
  const families = new Map<string, Row[]>()
  for (const row of report.threads) {
    const members = families.get(row.family) ?? []
    members.push(row)
    families.set(row.family, members)
  }
  if (!families.size && !report.caches.length && !report.checkouts?.length) return null
  return (
    <section data-tidy-storage className="mb-4 min-w-0 text-label text-muted-foreground">
      <h4 className="text-ui font-medium text-foreground">Local storage by Thread</h4>
      <p className="mb-2 mt-1">Cached estimates can include shared blocks. Review checkouts and benchmark copies separately. For work that needs Done, review suggestions in Tidy finished work. Review Rewind separately in Maintenance.</p>
      {report.total ? <p className="mb-2">Review position {report.checked} of {report.total}. Each pass checks up to 12 members. Cached sizes may be stale and don’t predict savings.</p> : null}
      {localScratchAvailable() ? <FinCheckouts key={report.at} report={report} /> : null}
      {report.choice ? (
        <div className="border-t border-border py-2">
          <p className="text-ui font-medium text-foreground">Benchmark copies · {formatBytes(report.choice.allocatedBytes)} allocated</p>
          <p>{report.threads.find(row => row.thread === report.choice?.thread)?.title ?? report.threads.find(row => row.family === report.choice?.thread)?.familyTitle} · {report.choice.thread.slice(0, 8)} · Done</p>
          <ScratchChoice key={report.choice.thread} thread={report.choice.thread} />
        </div>
      ) : null}
      {report.caches.map(cache => (
        <div key={cache.name} className="border-t border-border py-2 wrap-anywhere">
          <p className="text-ui font-medium text-foreground"><span className="float-right ml-2 tabular-nums">{formatBytes(cache.bytes)}</span>{cache.name} · Build cache</p>
          <p>{basis(cache)}{cache.incremental ? ` · Includes ${formatBytes(cache.incremental)} Rust incremental` : ""}</p>
          <p>Keep · {cache.consumers ? `Used by at least ${plural(cache.consumers, "Thread")}.` : "No confirmed owner."} Other builds may depend on it.</p>
        </div>
      ))}
      {report.pending ? <p>{plural(report.pending, "cache")} awaiting measurement.</p> : null}
      <div className="text-foreground">
        {[...families].slice(0, limit).map(([id, rows]) => <Family key={id} rows={rows} offered={report.choice?.thread} />)}
      </div>
      {limit < families.size ? <Action size="xs" onClick={() => setLimit(limit + 8)}>Show more families</Action> : null}
      {report.remaining ? <p>{plural(report.remaining, "Thread")} outside this detail view. Family estimates include all measured members.</p> : null}
    </section>
  )
}
