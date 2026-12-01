import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ArrowLeftIcon, ChevronRightIcon } from "lucide-react"
import { askWords, childGroup, childLine, childStateOf, openAsk, rollup, rollupLine, type ChildGroup } from "@mako/host/contracts/children"
import { placeDevice } from "@mako/host/contracts/agents"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { finMarkState } from "@/lib/live-mark-state"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { ApexAvatar } from "@/components/rail/apex-avatar"
import { StatusDot } from "@/components/rail/status-dot"
import { NOT_OPENABLE } from "@/components/rail/apex-asks"
import { harnessLabel } from "@/components/rail/harness-meta"
import { acp, acpStore, useAcp } from "@/state/acp"
import { apexConversation, openFinInApex, useApexView, useFinOpenable, useThreadChildren } from "@/state/apex-fins"
import { useApexes } from "@/state/apexes"
import { focusApex } from "@/state/rail-focus"
import { useThreadTitles } from "@/state/thread-titles"
import { threads, threadsStore, useThreads } from "@/state/threads"

/** The groups as this view names them, in the order every surface lists Fins (`CHILD_GROUPS`). */
const SECTIONS: ReadonlyArray<readonly [ChildGroup, string]> = [
  ["needs", "Needs you"],
  ["working", "At work"],
  ["queued", "Queued"],
  ["idle", "Quiet"],
  ["failed", "Failed"],
  ["done", "Done"],
]
/** Done Fins shown before "N more done": the rest are a press away. */
const DONE_SHOWN = 4

/** Opens the Apex's own conversation: the one on screen or its newest with Fins, else its saved transcript. */
function openApex(apex: string): void {
  const conversation = apexConversation(acpStore.get(), apex)
  if (conversation) {
    acp.open(conversation.key)
    return
  }
  const ref = threadsStore.get().threads.find((each) => each.threadId === apex)
  if (ref) void threads.view(ref)
}

/**
 * One Apex in the rail, in place of every Thread: its name and where its Fins stand, then its Fins by where each
 * stands (needs you, at work, queued, quiet, failed, done), each its Fin's name, one quiet line of what it's doing or
 * asking, and its status as a dot. A Fin opens in place in the Apex's Thread. Back, Escape or ← returns to every Thread.
 */
export default function ApexFocus({ apex, head }: { apex: string; head?: ReactNode }) {
  const fins = useThreadChildren(apex)
  const named = useThreadTitles((state) => state.byThread[apex]?.title)
  const profile = useApexes((state) => state.byThread[apex]?.name)
  const listed = useThreads((state) => state.threads.find((ref) => ref.threadId === apex)?.title)
  const liveTitle = useAcp((state) => Object.values(state.conversations).find((conversation) => conversation.threadId === apex)?.title)
  const title = named ?? profile ?? listed ?? liveTitle ?? "Apex"
  const counts = rollup(fins)
  const groups = useMemo(() => {
    const by = new Map<ChildGroup, NativeAgent[]>()
    for (const agent of fins) {
      const group = childGroup(childStateOf(agent))
      by.set(group, [...(by.get(group) ?? []), agent])
    }
    return by
  }, [fins])
  const [allDone, setAllDone] = useState(false)
  const back = useRef<HTMLButtonElement>(null)
  // Focus lands on Back, so the keys work at once: ↓ walks the Fins, Escape or ← goes back.
  useEffect(() => back.current?.focus({ preventScroll: true }), [apex])
  return (
    <div
      data-apex-focus={apex}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return
        if (event.key === "Escape" || (event.key === "ArrowLeft" && !(event.target instanceof HTMLInputElement))) {
          event.preventDefault()
          event.stopPropagation()
          focusApex(null)
        }
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="shrink-0 px-2 pt-1">
        <button
          ref={back}
          type="button"
          data-apex-focus-back
          data-rail-nav
          onClick={() => focusApex(null)}
          title="Back to every Thread  Esc"
          className="pressable flex h-7 w-full items-center gap-2 px-2 text-left text-label text-faint transition-colors duration-100 hover:bg-fill-hover hover:text-foreground focus-visible:text-foreground"
        >
          <ArrowLeftIcon className="size-3.5" />
          All threads
        </button>
        {head ? <div data-apex-focus-head className="mt-1">{head}</div> : <button
          type="button"
          data-apex-focus-head
          data-rail-nav
          onClick={() => openApex(apex)}
          title={`Open ${title}`}
          className="pressable mt-1 flex w-full items-center gap-2.5 px-2 py-2 text-left transition-colors duration-100 hover:bg-fill-hover"
        >
          <ApexAvatar thread={apex} size={28} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="rail-fade text-ui font-medium text-foreground">{title}</span>
            <span data-apex-focus-line className="rail-fade text-label text-faint">{counts.total ? rollupLine(counts) : "No Fins yet"}</span>
          </span>
        </button>}
      </div>
      <div className="scroll-fade-scope flex min-h-0 flex-1 flex-col">
      <div data-rail-scroller className="scroll-fade-scroller min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pt-2 pb-7 [scrollbar-gutter:stable]">
        {fins.length === 0 ? (
          <p className="px-2 pt-4 text-ui leading-relaxed text-faint">Its Fins show here as it starts them: what each is doing, what needs you, and what's done.</p>
        ) : (
          SECTIONS.map(([group, label]) => {
            const members = groups.get(group)
            if (!members?.length) return null
            const shown = group === "done" && !allDone ? members.slice(0, DONE_SHOWN) : members
            return (
              <section key={group} data-focus-section={group} aria-label={label} className="pb-3">
                <h3 className="flex h-7 items-center gap-1.5 px-2 text-label font-medium text-faint">
                  {label}
                  <span className="tabular font-normal text-faint/70">{members.length}</span>
                </h3>
                {shown.map((agent) => (
                  <FocusFin key={agent.nativeId} apex={apex} apexTitle={title} agent={agent} />
                ))}
                {group === "done" && members.length > DONE_SHOWN ? (
                  <button type="button" data-focus-more-done onClick={() => setAllDone((shownAll) => !shownAll)} className="pressable flex h-7 w-full items-center gap-1.5 pl-[30px] text-left text-label text-faint hover:bg-fill-hover hover:text-muted-foreground">
                    {allDone ? "Fewer" : `${members.length - DONE_SHOWN} more done`}
                    <ChevronRightIcon className={cn("size-3 transition-transform duration-200", allDone && "rotate-90")} />
                  </button>
                ) : null}
              </section>
            )
          })
        )}
      </div>
      {/* A row's height, as the list's foot fades: a Fin cut there fades out whole. */}
      <span aria-hidden className="scroll-fade-bottom [--fade-from:var(--shell)]" style={{ height: 28 }} />
      </div>
    </div>
  )
}

/** One Fin: its status dot, its name, and under it what it asks the person or what it's doing, then how long since. */
const FocusFin = memo(function FocusFin({ apex, apexTitle, agent }: { apex: string; apexTitle: string; agent: NativeAgent }) {
  const thread = agent.child?.thread
  const state = childStateOf(agent)
  const lit = useApexView((view) => thread !== undefined && view.open?.child === thread)
  const openable = useFinOpenable(agent)
  const ask = openAsk(state)
  const line = ask ? ask.question : childLine(state)
  const where = agent.child?.place ? placeDevice(agent.child.place) : undefined
  const needs = childGroup(state) === "needs"
  const settled = state.kind === "ended" || state.kind === "idle"
  return (
    <button
      type="button"
      data-fin-row={thread}
      data-asking-fin={needs ? thread : undefined}
      data-focus-fin={childGroup(state)}
      data-active={lit || undefined}
      data-openable={openable}
      aria-disabled={openable ? undefined : true}
      aria-label={[agent.title, ask ? askWords(ask) : line, where ? `on ${where}` : undefined].filter(Boolean).join(", ")}
      data-tip={[agent.title, ask ? askWords(ask) : line, harnessLabel(agent.provider), where ? `On ${where}` : undefined, openable ? undefined : NOT_OPENABLE].filter(Boolean).join("\n")}
      onClick={() => openFinInApex(apex, apexTitle, agent)}
      className={cn(
        "rail-calm group relative flex min-h-10 w-full items-start gap-2.5 py-1.5 pr-1.5 pl-2 text-left transition-colors duration-100 hover:bg-fill-hover data-active:bg-raised data-active:hover:bg-raised",
        !openable && "cursor-default opacity-60 hover:bg-transparent",
      )}
    >
      <span className="flex h-5 shrink-0 items-center">
        <StatusDot state={finMarkState(state)} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span data-fin-name className={cn("rail-fade text-ui leading-5", lit ? "font-medium text-foreground" : needs ? "text-foreground" : settled ? "text-foreground/60" : "text-foreground/85")}>{agent.title}</span>
        {line ? <span data-fin-line className={cn("truncate text-label leading-4", needs ? "text-muted-foreground" : "text-faint")}>{line}</span> : null}
      </span>
      {agent.since ? <span className="tabular h-5 shrink-0 text-label leading-5 text-faint">{formatRelative(new Date(agent.since).toISOString())}</span> : null}
    </button>
  )
})
