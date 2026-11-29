import { useEffect, useMemo } from "react"
import { PauseIcon, PlayIcon, PlusIcon } from "lucide-react"
import { childStateOf, finsAsChildren, rollup } from "@mako/host/contracts/children"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { ApexMark } from "@/components/ui/apex-mark"
import { cn } from "@/lib/utils"
import { loadWebPaused, pauseWebMacs, useEveryWebApex, useWebPaused, type WebPlanAsk } from "./apexes"
import { useWebClient } from "./client"
import type { WebThread } from "./threads"

/** One row of the glance: an Apex, a line under it, and what it opens. */
interface GlanceRow {
  key: string
  apex: string
  line?: string
  end?: string
  thread?: WebThread
}

/** An Apex's Fins as its row lists them. */
function rosterOf(thread: WebThread | undefined): readonly NativeAgent[] {
  return finsAsChildren(thread?.sessions.find((session) => session.summary.fins)?.summary.fins)
}

const startOfDay = (now: number) => new Date(new Date(now).toDateString()).getTime()

/**
 * The phone's Apexes, three things first, in order: what needs the person, what's running and what's done today.
 * Everything else is the list below. One column, a thumb's height a row, no borders: spacing parts the groups, and a
 * group with nothing in it isn't shown. Each row opens its Apex.
 */
export function ApexGlance({ threads, planAsks, onOpen, onNewApex, now }: { threads: readonly WebThread[]; planAsks: readonly WebPlanAsk[]; onOpen: (thread: WebThread) => void; onNewApex?: () => void; now: number }) {
  const deliberate = useEveryWebApex()
  // Every Apex, as the desk's rail has them: the ones made on purpose, and the Threads that lead Fins, by their title.
  const apexes = useMemo(() => {
    const made = new Set(deliberate.map((apex) => apex.thread))
    const led = threads.flatMap((thread) => {
      const device = thread.sessions.find((session) => session.row.runsOn.kind === "device")?.row.runsOn
      return !made.has(thread.id) && rosterOf(thread).length && device?.kind === "device" ? [{ thread: thread.id, name: thread.title, deviceId: device.deviceId }] : []
    })
    return [...deliberate.map((apex) => ({ thread: apex.thread, name: apex.name, deviceId: apex.deviceId })), ...led]
  }, [deliberate, threads])
  const groups = useMemo(() => {
    const byId = new Map(threads.map((thread) => [thread.id, thread]))
    const needs: GlanceRow[] = planAsks.map((ask) => ({ key: `plan:${ask.apex.thread}:${ask.section}:${ask.index}`, apex: ask.apex.name, line: ask.text.replace(/\s*\[[^\]]*\]\s*$/, ""), thread: byId.get(ask.apex.thread) }))
    const running: GlanceRow[] = []
    const done: GlanceRow[] = []
    const today = startOfDay(now)
    for (const apex of apexes) {
      const thread = byId.get(apex.thread)
      const roster = rosterOf(thread)
      const counts = rollup(roster)
      if (counts.working || thread?.standing === "working")
        running.push({ key: `run:${apex.thread}`, apex: apex.name, end: counts.working ? `${counts.working} ${counts.working === 1 ? "Fin" : "Fins"}` : "working", thread })
      for (const fin of roster) {
        const state = childStateOf(fin)
        if (state.kind === "ended" && state.outcome === "done" && (fin.since ?? 0) >= today)
          done.push({ key: `done:${fin.child?.thread ?? fin.nativeId}`, apex: apex.name, line: fin.title ?? fin.child?.name ?? "A Fin", thread })
      }
    }
    return [
      { id: "needs", label: "Needs you", rows: needs, attention: true },
      { id: "running", label: "Running", rows: running, attention: false },
      { id: "done", label: "Done today", rows: done, attention: false },
    ].filter((group) => group.rows.length)
  }, [threads, planAsks, apexes, now])
  if (!apexes.length) return null
  return (
    <section data-apex-glance className="pt-4">
      <div className="flex items-center pr-2">
        <h2 data-list-heading className="web-section-label min-w-0 flex-1">Apexes</h2>
        <PauseAllButton macs={[...new Set(apexes.map((apex) => apex.deviceId))].sort()} />
        {onNewApex ? (
          <button type="button" aria-label="New Apex" data-new-apex onClick={onNewApex} className="web-icon-button text-faint">
            <PlusIcon className="size-[18px]" />
          </button>
        ) : null}
      </div>
      {groups.length ? groups.map((group) => (
        <div key={group.id} data-apex-glance-group={group.id} className="pb-2">
          <p className={cn("px-4 pt-2 pb-1 text-label font-medium", group.attention ? "text-attention" : "text-muted-foreground")}>
            {group.label} <span className="tabular font-normal text-faint">· {group.rows.length}</span>
          </p>
          <ul role="list">
            {group.rows.slice(0, group.id === "done" ? 3 : 5).map((row) => (
              <li key={row.key}>
                <button type="button" disabled={!row.thread} onClick={() => row.thread && onOpen(row.thread)} className="web-row flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left">
                  <ApexMark className="size-4 shrink-0 text-faint" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ui">{row.apex}</span>
                    {row.line ? <span className="block truncate text-label text-muted-foreground">{row.line}</span> : null}
                  </span>
                  {row.end ? <span className="tabular shrink-0 text-label text-faint">{row.end}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )) : <p className="px-4 pt-1 pb-2 text-label text-faint">Nothing needs you, and nothing is running.</p>}
    </section>
  )
}

/**
 * Pause all, in the phone's header (design §21): every Mac that runs one of the person's Apexes stops its turns and
 * holds its messages; pressed again while any stands paused, Resume all.
 */
function PauseAllButton({ macs }: { macs: readonly string[] }) {
  const client = useWebClient()
  const key = macs.join("\n")
  useEffect(() => {
    if (key) void loadWebPaused(client, key.split("\n"))
  }, [client, key])
  const paused = useWebPaused((state) => macs.some((mac) => state.byDevice[mac]))
  if (!macs.length) return null
  return (
    <button type="button" aria-label={paused ? "Resume all work" : "Pause all work"} data-pause-all={paused ? "paused" : "running"} onClick={() => void pauseWebMacs(client, macs, paused)} className="web-icon-button text-faint">
      {paused ? <PlayIcon className="size-[18px]" /> : <PauseIcon className="size-[18px]" />}
    </button>
  )
}
