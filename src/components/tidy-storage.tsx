import { useId, useState } from "react"
import type { TidyStorage } from "@mako/host/contracts/storage"
import { IfCanReveal } from "@/components/ui/machine-gate"
import { desktop } from "@/state/desktop"
import { useThreadTitleLookup } from "@/state/thread-titles"
import { Action, Field, ListCard, ListCardRow } from "@/components/ui/kit"
import { formatAgo, formatBytes, plural } from "@/lib/format"
import { localScratchAvailable, previewCheckout, previewScratch, type StorageChoice } from "@/state/done-scratch"

export function ScratchChoice({ thread }: { thread: string }) {
  const [review, setReview] = useState<StorageChoice>()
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
    setReview(await review.approve())
    setBusy(false)
  }
  return (
    <div className="flex flex-wrap items-center gap-2 pt-2">
      <div role="status" className="min-w-0 basis-full text-label text-muted-foreground">
        {review?.allocatedBytes ? (
          <p className="text-foreground">
            Remove the verified search test files ({formatBytes(review.allocatedBytes)} allocated)
            from this Thread and its closed Fins on this device? Other files stay. This can’t be undone.
          </p>
        ) : null}
        {review?.line}
      </div>
      <Action tone="tonal" size="xs" disabled={busy} onClick={read}>{review ? "Refresh" : "Preview copies"}</Action>
      {review?.approve ? <Action tone="danger" size="xs" onClick={remove}>Remove copies</Action> : null}
    </div>
  )
}

type Row = TidyStorage["threads"][number]

function basis(row: Pick<Row, "lengths" | "measuredAt" | "partial">) {
  return [row.lengths ? "Logical" : "Allocated", row.partial && "partial", formatAgo(row.measuredAt)].filter(Boolean).join(" · ")
}

type Copy = NonNullable<TidyStorage["checkouts"]>[number]

function CopyRow({ copy, title, context }: { copy: Copy; title: string; context: string }) {
  const [review, setReview] = useState<StorageChoice>()
  const [busy, setBusy] = useState(false)
  async function check() {
    setBusy(true)
    setReview({ line: "Checking files and activity…" })
    setReview(await previewCheckout(copy.thread))
    setBusy(false)
  }
  async function remove() {
    if (!review?.approve) return
    setBusy(true)
    setReview({ line: "Removing this copy…" })
    setReview(await review.approve())
    setBusy(false)
  }
  const label = useId()
  const folder = review?.recovery
  const size = review?.allocatedBytes ?? copy.bytes
  return (
    <ListCardRow className="min-w-0 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <p id={label} className="text-ui font-medium text-foreground">{title}</p>
          <p className="mt-0.5">{context}</p>
          {!review?.removed && <p className="mt-1 tabular-nums">
            {size ? `${formatBytes(size)} ${review?.allocatedBytes ? "allocated" : "estimated"}${copy.partial && !review?.allocatedBytes ? " (partial)" : ""}` : "Size unknown"}
            {!review && (copy.reserved ? " · Check for interrupted cleanup" : " · Not checked")}
          </p>}
        </div>
        {!review?.removed && !folder && (
          <Action tone="tonal" size="xs" aria-describedby={label} aria-disabled={busy} onClick={() => {
            if (busy) return
            if (review?.approve) setReview(undefined)
            else void check()
          }}>{review?.approve ? "Cancel" : review ? "Check again" : "Check files"}</Action>
        )}
      </div>
      <div role="status" className="select-text text-ui text-foreground">
        {folder ? (
          <div className="mt-3">
            <p className="font-medium">Cleanup may be incomplete</p>
            <p className="mt-1">Check the recovery folder for files you need. Copy them somewhere safe before making changes.</p>
            <IfCanReveal>
              <Action className="mt-2" tone="tonal" size="xs" onClick={() => void desktop.showInFolder(folder)}>Show recovery folder</Action>
            </IfCanReveal>
            <details className="mt-2 text-label text-muted-foreground">
              <summary className="cursor-pointer">Folder location</summary>
              <p className="mt-1">{folder}</p>
            </details>
          </div>
        ) : review?.approve ? (
          <div className="mt-3">
            <p className="font-medium">Remove this local copy?</p>
            <p className="mt-1">The files match the saved commits. Your commits, conversation, separate scratch folder and other project copies stay. Send this Fin a message to restore the project files.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Action size="xs" tone="danger" aria-describedby={label} onClick={remove}>Remove local copy</Action>
            </div>
          </div>
        ) : review && <p className="mt-2">{review.line}</p>}
      </div>
    </ListCardRow>
  )
}

function FinCheckouts({ report }: { report: TidyStorage }) {
  const [query, setQuery] = useState("")
  const [limit, setLimit] = useState(6)
  const lookup = useThreadTitleLookup()
  const copies = report.checkouts ?? []
  if (!copies.length) return null
  const term = query.trim().toLowerCase()
  const matches = copies.map(copy => {
    const title = lookup(copy.thread) || copy.title || "Untitled Fin"
    const parent = lookup(copy.parent) || copy.parentTitle
    const context = [copy.project, parent].filter(Boolean).join(" · ") || "Parent Thread unavailable"
    return { copy, title, context }
  }).filter(row => !term || `${row.title} ${row.context}`.toLowerCase().includes(term))
  return (
    <div className="mb-4">
      <h4 className="text-ui font-medium text-foreground">Project copies on this device</h4>
      <p className="mb-3 mt-1">Each closed Fin below used its own copy of the project. Check its files before deciding what to remove. Sizes are estimates.</p>
      <Field type="search" aria-label="Search project copies" placeholder="Search by Fin, Thread or project" className="w-full" value={query}
        onChange={event => { setQuery(event.target.value); setLimit(6) }} />
      <p className="my-2" role="status">{term ? `${matches.length} of ${copies.length} copies` : plural(copies.length, "local copy", "local copies")}</p>
      <ListCard className="divide-y divide-border">
        {matches.slice(0, limit).map(row => <CopyRow key={row.copy.thread} {...row} />)}
      </ListCard>
      {!matches.length && <Action size="xs" onClick={() => setQuery("")}>Clear search</Action>}
      {limit < matches.length && <Action className="mt-2" size="xs" onClick={() => setLimit(limit + 12)}>Show more copies</Action>}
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
        <span className="float-right ml-2 tabular-nums">{formatBytes(bytes)} estimated</span>
        {first.familyTitle || (first.family === first.thread && first.title) || "Untitled Thread"}
        <span className="ml-1 text-label font-normal text-muted-foreground">· {plural(count, "Thread")}{first.familyDone ? " · Done" : ""}</span>
      </summary>
      {first.closedFins ? <p className="pt-1 text-label text-muted-foreground">{plural(first.closedFins, "closed Fin")}. Closing a Fin doesn’t release its files.</p> : null}
      {count > 32 ? <p className="pt-1 text-label text-muted-foreground">This group is too large to check temporary files together. You can still check individual project copies above.</p> : null}
      {rows.length < count ? <p className="pt-1 text-label text-muted-foreground">Showing {rows.length} of {count} measured members.</p> : null}
      {count <= 32 && first.family !== offered && first.familyDone && !rows.some(row => row.thread === first.family) && localScratchAvailable()
        ? <ScratchChoice thread={first.family} /> : null}
      {rows.map(row => (
        <div key={row.thread} className="mt-2 border-l border-border pl-3 text-label wrap-anywhere text-muted-foreground">
          <p className="text-foreground">{row.title || "Untitled Thread"}{row.closed ? " · Closed Fin" : row.family !== row.thread ? " · Fin" : ""}{row.done ? " · Done" : ""}</p>
          <p>{[
            row.parts.scratch > 0 && `Temporary files ${formatBytes(row.parts.scratch)}`,
            row.parts.data > 0 && `Retained data ${formatBytes(row.parts.data)}`,
            row.parts.worktree > 0 && `Project copy ${formatBytes(row.parts.worktree)}`,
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
  const check = report.worktreeCheck
  if (!check && !families.size && !report.caches.length && !report.checkouts?.length) return null
  return (
    <section data-tidy-storage className="mb-4 min-w-0 text-label text-muted-foreground">
      {check ? (
        <div className="mb-3">
          <p className="text-ui font-medium text-foreground">Worktrees on this device · {formatAgo(report.at)}</p>
          <p>Sampled {plural(check.sampled, "Thread")} · {check.quiet} quiet for at least 7 days · {check.recent} more recent · {check.unknown} unknown</p>
          <p>{check.held} with known holds · {check.requested} with a Done request · {check.statusOnly} marked Done without a request</p>
          <p>This review checks local activity only. It doesn’t remove files or verify cloud recovery.</p>
        </div>
      ) : null}
      {localScratchAvailable() ? <FinCheckouts key={report.at} report={report} /> : null}
      {report.choice ? (
        <div className="border-t border-border py-2">
          <p className="text-ui font-medium text-foreground">Search test files · {formatBytes(report.choice.allocatedBytes)} allocated</p>
          <p>{report.threads.find(row => row.thread === report.choice?.thread)?.title ?? report.threads.find(row => row.family === report.choice?.thread)?.familyTitle} · Done</p>
          <ScratchChoice key={report.choice.thread} thread={report.choice.thread} />
        </div>
      ) : null}
      {families.size || report.caches.length ? <details className="border-t border-border pt-2">
        <summary className="cursor-pointer text-ui font-medium text-foreground">Storage by Thread and shared build files</summary>
        <p className="my-2">These estimates can include shared files. Removing a copy may free less space.</p>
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
        {limit < families.size ? <Action size="xs" onClick={() => setLimit(limit + 8)}>Show more Threads</Action> : null}
        {report.remaining ? <p>{plural(report.remaining, "Thread")} outside this detail view. Family estimates include all measured members.</p> : null}
      </details> : null}
    </section>
  )
}
