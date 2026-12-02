import { askWords, childGroup, childLine, childStateOf, childWord, openAsk, orderedChildren } from "@mako/host/contracts/children"
import { placeDevice } from "@mako/host/contracts/agents"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { memo } from "react"
import { useHarnessIdentity } from "@/lib/harness-label"
import { StatusDot } from "@/components/rail/status-dot"
import { finMarkState } from "@/lib/live-mark-state"
import { useNeedsYouFins } from "@/state/fin-pips"
import { acp, acpStore } from "@/state/acp"
import { apexConversation, openFinInApex, useApexView, useFinOpenable, useThreadChildren } from "@/state/apex-fins"
import { stage } from "@/state/stage"
import { threads, threadsStore } from "@/state/threads"
import { cn } from "@/lib/utils"
import { FinContextMenu } from "@/components/apexes/fin-menu"

/** Open Fins listed under an Apex before the rest wait behind "N more". */
const FINS_SHOWN = 6

/** Opens the Apex's own conversation and, beside it, its Overview: every Fin by where it stands. */
function openApexOverview(apex: string): void {
  const conversation = apexConversation(acpStore.get(), apex)
  if (conversation) acp.open(conversation.key)
  else {
    const ref = threadsStore.get().threads.find((each) => each.threadId === apex)
    if (ref) void threads.view(ref)
  }
  stage.open("agents")
}

/**
 * An Apex's Fins under its rail row, as Capy hangs a captain's crew: a 1 px line from the Apex's fin and a square
 * elbow into each. Folded (the default) none hang: what waits on the person is the Apex's second line. Open
 * (`prefs.openApexes`, its own per Apex) its open Fins show, those that need the person first, then those at work,
 * then the queued and the quiet, six at most and the rest as "N more", which opens its Overview; with none open, one
 * quiet line says so. A finished Fin isn't listed: the Apex's line counts it. A row opens its Fin in place in the
 * Apex's Thread, as the Agents panel does.
 */
export const ApexAsks = memo(function ApexAsks({ apex, apexTitle, open = false }: { apex: string | undefined; apexTitle: string; open?: boolean }) {
  const asking = useNeedsYouFins(open ? apex : undefined)
  const all = useThreadChildren(open ? apex : undefined)
  if (!apex || !open) return null
  const asks = new Set(asking.map((agent) => agent.nativeId))
  const live = orderedChildren(all.filter((agent) => childStateOf(agent).kind !== "ended" && childGroup(childStateOf(agent)) !== "failed"))
  const ordered = [...live.filter((agent) => asks.has(agent.nativeId)), ...live.filter((agent) => !asks.has(agent.nativeId))]
  const shown = ordered.slice(0, FINS_SHOWN)
  const more = ordered.length - shown.length
  return (
    <div data-hung-fins={apex} data-hung-fins-open>
      {shown.map((agent, index) => (
        <FinRow key={agent.nativeId} apex={apex} apexTitle={apexTitle} agent={agent} needs={asks.has(agent.nativeId)} last={index === shown.length - 1 && !more} />
      ))}
      {more ? (
        <button
          type="button"
          data-fins-more={more}
          onClick={() => openApexOverview(apex)}
          className="pressable relative flex h-7 w-full items-center pl-[52px] text-left text-label text-faint transition-colors duration-100 hover:bg-fill-hover hover:text-muted-foreground"
        >
          <span aria-hidden className="rail-branch" data-last />
          {more} more
        </button>
      ) : null}
      {shown.length ? null : (
        <div data-fins-none className="relative flex h-7 items-center pl-[52px] text-label text-faint">
          <span aria-hidden className="rail-branch" data-last />
          No open Fins
        </div>
      )}
    </div>
  )
})

/** What a row says of a Fin this window can't open: it runs on a device whose row isn't here. */
export const NOT_OPENABLE = "Not openable from here: it runs on another device, and its Thread isn't listed yet"

const FinRow = memo(function FinRow({ apex, apexTitle, agent, needs, last }: { apex: string; apexTitle: string; agent: NativeAgent; needs: boolean; last: boolean }) {
  useHarnessIdentity()
  const thread = agent.child?.thread
  const lit = useApexView((state) => thread !== undefined && state.open?.child === thread)
  const state = childStateOf(agent)
  // A Fin on another device whose row this window doesn't hold opens nothing: the row says so.
  const openable = useFinOpenable(agent)
  // A Fin on another device says which, in its tip, as its row there would.
  const where = agent.child?.place ? placeDevice(agent.child.place) : undefined
  const ask = openAsk(state)
  const line = ask ? askWords(ask) : childLine(state)
  // Beside the title there's room for a few words: the question itself, without the "Done · needs you" the fin already shows.
  const beside = ask ? ask.question : line
  const asked = needs && Boolean(beside)
  return (
    <FinContextMenu agent={agent} apex={{ thread: apex }} apexTitle={apexTitle}>
      <button
        type="button"
        data-asking-fin={needs ? thread : undefined}
        data-fin-row={thread}
        data-asked={asked || undefined}
        data-fin-place={where}
        data-active={lit || undefined}
        data-openable={openable}
        aria-disabled={openable ? undefined : true}
        aria-label={[agent.title, needs ? "needs you" : undefined, line, where ? `on ${where}` : undefined].filter(Boolean).join(", ")}
        data-tip={[agent.title, needs ? `Needs you${line ? `: ${line}` : ""}` : line, where ? (agent.child?.placedBecause ? `Ran ${agent.child.placedBecause}` : `On ${where}`) : undefined, openable ? undefined : NOT_OPENABLE].filter(Boolean).join("\n")}
        onClick={() => openFinInApex(apex, apexTitle, agent)}
        className={cn(
          "rail-calm group relative flex w-full items-center gap-2 pr-1.5 pl-[30px] text-left transition-colors duration-100 hover:bg-fill-hover data-active:bg-raised data-active:hover:bg-raised",
          asked ? "min-h-7 py-1" : "h-7",
          !openable && "cursor-default opacity-60 hover:bg-transparent",
        )}
      >
        <span aria-hidden className="rail-branch" data-last={last || undefined} />
        <span className="flex size-4 shrink-0 items-center justify-center">
          <StatusDot state={finMarkState(state)} label={line ? `${childWord(state)}: ${line}` : childWord(state)} />
        </span>
        {/* What it needs goes under its name, never beside it: beside, a question took the row and left the name a few
            letters. "Needs you" is never the whole of it, and the fin already says it needs you. */}
        <span className="flex min-w-0 flex-1 flex-col">
          <span data-asking-title className={cn("rail-fade min-w-0 text-ui", lit ? "font-medium text-foreground" : needs ? "text-foreground" : "text-foreground/65")}>
            {agent.title}
          </span>
          {asked ? <span data-asking-line className="min-w-0 truncate text-label leading-4 text-faint">{beside}</span> : null}
        </span>
      </button>
    </FinContextMenu>
  )
})
