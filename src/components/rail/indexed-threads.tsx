import { useState, type ReactNode } from "react"
import { ChevronRightIcon } from "lucide-react"
import type { ThreadIndexHit } from "@mako/host/contracts/thread-index"
import { DoneRows } from "@/components/rail/done-rows"
import { splitDone, useThreadMarks } from "@/state/thread-marks"
import { DoneButton } from "@/components/rail/thread-actions"
import { ROW_ACTIONS, ROW_SURFACE } from "@/components/rail/thread-row"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { formatRelative, workspaceName } from "@/lib/format"
import { cn } from "@/lib/utils"
import { restoreIndexedSession, indexPage, openIndexedThread, useOlderThreads, useThreadIndexSearch } from "@/state/thread-index"

/** Rows the rail adds at a time from the index: a page, as its own lists add. */
const PAGE = 50

/** Where a hit's Thread is, said in a few words: its project, or the device it's on. */
function place(hit: ThreadIndexHit): string | undefined {
  if (hit.state === "remote") return hit.project ? `${workspaceName(hit.project)} · another device` : "another device"
  return hit.folder ? workspaceName(hit.folder) : undefined
}

/** One Thread from the index: its name and when it was last worked in; under it the words that matched, or where it is. */
function IndexedRow({ hit, archived }: { hit: ThreadIndexHit; archived?: boolean }) {
  const where = place(hit)
  const done = useThreadMarks(state => state.byThread[hit.thread]?.status === "done")
  return (
    <div
      title={[hit.title, where, hit.state === "cold" ? "Its records come back as it opens" : undefined].filter(Boolean).join(" · ")}
      className={cn(ROW_SURFACE, "hover:bg-fill-hover", (hit.snippet || where) && "h-11 items-start py-1.5")}
    >
      <button type="button" data-thread-row data-indexed-row data-thread-id={hit.thread} onClick={() => void openIndexedThread(hit)} className="flex min-w-0 flex-1 items-center gap-2 text-left hover:bg-fill-hover">
        {hit.harness ? <HarnessIcon harness={hit.harness} className="mt-px size-3.5 shrink-0 opacity-70" /> : <span className="size-3.5 shrink-0" />}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-ui text-foreground/90">{hit.title ?? "Untitled Thread"}</span>
            <span className="tabular shrink-0 text-label text-faint">{formatRelative(hit.activityAt)}</span>
          </span>
          {/* The second line: the words that matched, else where it is, so the name keeps the row's width. */}
          {hit.snippet || where ? <span className="truncate text-label text-faint">{hit.snippet ?? where}</span> : null}
        </span>
      </button>
      {(archived || hit.archived) && hit.state !== "remote" ? (
        <button type="button" onClick={() => void restoreIndexedSession(hit.thread)} className="pressable px-2 text-label text-muted-foreground hover:bg-fill-hover">Restore</button>
      ) : hit.state !== "remote" ? (
        <span className={cn("rail-row-actions", ROW_ACTIONS)}>
          <DoneButton thread={hit.thread} title={hit.title ?? "Untitled Thread"} done={done} />
        </span>
      ) : null}
    </div>
  )
}

/**
 * A search's Threads from the index that the rail's own rows didn't find: older than what the window lists, or found by
 * what was said in them rather than their names. `empty` stands when neither found anything.
 */
export function IndexedSearchResults({ needle, shown, archived, empty }: {
  needle: string
  /** Threads the rail already shows for this search. */
  shown: ReadonlySet<string>
  archived: boolean
  empty?: ReactNode
}) {
  const [limit, setLimit] = useState(PAGE)
  const answer = useThreadIndexSearch(needle, { limit, archived: archived ? "only" : "include" })
  const { hits, more } = indexPage(answer, shown, limit)
  const marks = useThreadMarks(state => state.byThread)
  const { open, done } = archived ? { open: hits, done: [] } : splitDone(hits, marks, hit => hit.thread)
  if (!hits.length && !more) return answer.total || !needle.trim() ? null : <>{empty}</>
  return (
    <section data-indexed-results className="pt-2">
      <p className="flex h-7 items-center px-1.5 text-label font-medium text-faint">
        {shown.size ? "More Threads" : "Threads"}
        <span className="tabular ml-1.5 text-faint/60">{answer.total}</span>
      </p>
      {open.map((hit) => <IndexedRow key={hit.thread} hit={hit} archived={archived} />)}
      <DoneRows key={needle} rows={done} render={hit => <IndexedRow key={hit.thread} hit={hit} />} />
      {more ? (
        <button type="button" onClick={() => setLimit(limit + PAGE)} className="pressable h-7 w-full px-2 text-left text-label text-faint hover:text-foreground">
          Show more
        </button>
      ) : null}
    </section>
  )
}

/**
 * The foot of the rail: every Thread older than the oldest the window lists, from the index, folded until asked for.
 * The rail lists a few hundred Threads; this is how the rest stay a click away.
 */
export function OlderThreads({ before, listed }: { before: number | undefined; listed: ReadonlySet<string> }) {
  const [open, setOpen] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const older = useOlderThreads(before, open ? limit : 1)
  const marks = useThreadMarks(state => state.byThread)
  if (!older.total) return null
  const { open: hits, done } = splitDone(older.hits.filter(hit => !listed.has(hit.thread)), marks, hit => hit.thread)
  return (
    <section data-older-threads={older.total} className="pt-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-7 w-full items-center gap-1.5 px-1.5 text-left text-label text-faint transition-colors duration-100 hover:bg-fill-hover hover:text-muted-foreground"
      >
        <ChevronRightIcon className={cn("size-3.5 transition-transform duration-200 ease-out", open && "rotate-90")} />
        Older Threads
        <span className="tabular text-faint/60">{older.total}</span>
      </button>
      {open ? (
        <>
          {hits.map((hit) => <IndexedRow key={hit.thread} hit={hit} />)}
          <DoneRows rows={done} render={hit => <IndexedRow key={hit.thread} hit={hit} />} />
          {older.total > limit ? (
            <button type="button" onClick={() => setLimit(limit + PAGE)} className="pressable h-7 w-full px-2 text-left text-label text-faint hover:text-foreground">
              Show {Math.min(PAGE, older.total - limit)} more
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
