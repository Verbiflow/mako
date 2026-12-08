import type { ComponentType, ReactNode } from "react"
import type { ToolCall } from "@/extend/slots"
import type { BackgroundLinks, FoldedAct } from "@/lib/background-links"
import type { SubagentStanding } from "@/lib/tools"
import type { NativeAgent } from "@/lib/types"
import type { WorkKit } from "./background-work"
import { argumentsOf, Sent, Written } from "./background-arguments"

/**
 * Where work that outlives its call stands, in one vocabulary for an agent and a command alike, whatever the harness:
 * the same words and the same dot, sea and breathing only while it works, the diff hues once it has an outcome.
 * `background` is a command that went on past its call whose end nothing here says.
 */
export type WorkStanding = SubagentStanding | "background"

const STANDING_WORDS = {
  working: "Running",
  waiting: "Waiting",
  done: "Completed",
  failed: "Failed",
  stopped: "Stopped",
  "cut off": "Cut off",
  canceled: "Canceled",
  background: "In the background",
} as const satisfies Record<WorkStanding, string>

const STANDING_DOTS = {
  working: "animate-live bg-sea",
  waiting: "bg-attention",
  done: "bg-added",
  failed: "bg-removed",
  stopped: "bg-foreground/25",
  "cut off": "bg-foreground/25",
  canceled: "bg-foreground/25",
  background: "bg-foreground/25",
} as const satisfies Record<WorkStanding, string>

function StandingDot({ standing }: { standing: WorkStanding }) {
  return <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${STANDING_DOTS[standing]}`} />
}


/** Where an agent stands, as its opened card says it: the dot, then the word. */
export function StandingLabel({ standing }: { standing: WorkStanding }) {
  return (
    <>
      <StandingDot standing={standing} />
      <span className="text-muted-foreground">{STANDING_WORDS[standing]}</span>
    </>
  )
}

const EXIT = /\bexit(?:ed)?(?: with)?(?: code)?[:\s]+(-?\d+)/i

/** "exit 2", where words say how a command exited. */
function exitOf(text: string | undefined): { code: number; words: string } | undefined {
  const code = text ? EXIT.exec(text)?.[1] : undefined
  return code === undefined ? undefined : { code: Number(code), words: `exit ${code}` }
}

/**
 * Where the work a call started stands once the call has returned and the work runs on, or has an outcome: an agent
 * always, a command once it went to the background (its words named a handle, the roster lists it, or a later call
 * read or stopped it). While the call itself runs the row's sweep says so, and no mark stands at its end.
 */
function standingOf(call: ToolCall, links: BackgroundLinks, entry: NativeAgent | undefined, kit: WorkKit): { standing: WorkStanding; detail?: string } | undefined {
  if (call.pending) return undefined
  if (call.tool.kind === "agent") return links.refused.has(call.id) ? undefined : { standing: (entry && kit.rosterStanding(entry)) ?? kit.subagentStanding(call) }
  const acts = links.acts.get(call.id)
  if (!links.handles.has(call.id) && !acts && !entry?.background) return undefined
  const state = entry?.state
  const ended = exitOf(state?.kind === "completed" ? state.summary : state?.kind === "failed" ? state.error : undefined)
  const settled = entry && kit.rosterStanding(entry)
  if (settled) return { standing: settled === "done" && ended && ended.code !== 0 ? "failed" : settled, ...(ended && { detail: ended.words }) }
  if (acts?.some((each) => each.act === "stop" && !each.call.isError && !each.call.pending)) return { standing: "stopped" }
  // A stop its harness answered that the work had already finished says how it ended.
  if (acts?.some((each) => links.over.has(each.call.id))) return { standing: "done" }
  // The newest answer a read or a write to it gave, which says how it exited once it has.
  const answer = acts?.findLast((each) => (each.act === "read" || each.act === "input") && !each.call.pending)
  const exit = exitOf(answer?.call.result)
  if (exit) return { standing: exit.code === 0 ? "done" : "failed", detail: exit.words }
  return { standing: "background" }
}

const STARTS_WORK = new Set(["shell", "code", "agent"])

/**
 * The row's end: where the work it started stands once it runs on past its call, the same for an agent and a command
 * whatever the harness (its dot, then its word and what else is true: "Completed · exit 0"), else how the call ended
 * when that was other than well.
 */
export function CallEnd({ call, links, kit }: { call: ToolCall; links: BackgroundLinks; kit: WorkKit }): ReactNode {
  const entry = links.entries.get(call.id)
  const reading = STARTS_WORK.has(call.tool.kind) ? standingOf(call, links, entry, kit) : undefined
  // A refused spawn says so in its words, calmly: nothing at its end calls it a failure. Nor does a stop of work that
  // had already finished.
  if (!reading) return links.refused.has(call.id) ? null : links.over.has(call.id) ? <span data-work-over className="shrink-0 text-label text-faint">already finished</span> : <kit.Status call={call} />
  const { standing, detail } = reading
  return (
    <span data-work-standing={standing} className={`flex shrink-0 items-center gap-1.5 text-label ${standing === "failed" ? "text-negative" : "text-faint"}`}>
      <StandingDot standing={standing} />
      {STANDING_WORDS[standing]}
      {detail ? ` · ${detail}` : null}
    </span>
  )
}

/** A refused spawn's line: it didn't start, and its work goes to a Fin. */
export function RefusedSpawn({ call }: { call: ToolCall }): ReactNode {
  return (
    <span data-tool-refused className="min-w-0 truncate text-muted-foreground">
      {`Didn't start ${call.tool.target || "an agent"}`}
      <span className="text-faint"> · delegated work runs as Fins</span>
    </span>
  )
}

/** A command's output as its row prints it: a code-mode script's header taken off; none where it printed nothing. */
function outputOf(call: ToolCall, kit: WorkKit): string | undefined {
  const text = kit.scriptOutput(call.result)?.output ?? call.result
  return text && kit.printed(text).trim() ? text : undefined
}

/** A list of every background task or agent, in words: "Listed background tasks", sweeping "Listing agents" while it runs. */
export function ListWords({ call, on, running, kit }: { call: ToolCall; on: "command" | "agent"; running: boolean; kit: Pick<WorkKit, "Shimmer"> }): ReactNode {
  const what = on === "agent" ? "agents" : "background tasks"
  if (running) return <kit.Shimmer text={`Listing ${what}`} />
  return <span className={`min-w-0 truncate ${call.isError ? "text-negative" : "text-muted-foreground"}`}>{`Listed ${what}`}</span>
}

/** The first text among a call's arguments under `keys`. */
function argument(call: ToolCall, keys: readonly string[], raw = false): string | undefined {
  const args = argumentsOf(call)
  for (const key of keys) {
    const value = (raw ? Written : Sent).safeParse(args?.[key]).data
    if (value) return value
  }
  return undefined
}

/** Where a write to a command or an agent holds what it wrote, across harnesses. */
const SENT = ["chars", "text_input", "Input", "message", "prompt", "content"]

/** What one later call did, in words: "Read its output", "Sent “y”", "Stopped it". */
function actWords({ act, call }: FoldedAct, agent: boolean, over: boolean): string {
  if (act === "stop") return over ? "It had already finished" : call.isError ? "Couldn't stop it" : "Stopped it"
  if (act === "input") {
    // A control character reads as its key, as a terminal echoes it: ^C.
    const line = argument(call, SENT, true)?.split("\n", 1)[0]?.split("").map((char) => (char < " " ? `^${String.fromCharCode(char.charCodeAt(0) + 64)}` : char)).join("").trim()
    return line ? `${agent ? "Messaged" : "Sent"} “${line.length > 80 ? `${line.slice(0, 80)}…` : line}”` : agent ? "Messaged it" : "Sent input"
  }
  if (act === "list") return "Listed it"
  return agent ? "Checked on it" : "Read its output"
}

/** The later calls' lines, under a row that folds them; `over` holds the stops whose work had already finished. */
export function FoldedActs({ acts, agent = false, over, kit }: { acts: readonly FoldedAct[]; agent?: boolean; over: ReadonlySet<string>; kit: Pick<WorkKit, "Shimmer"> }): ReactNode {
  return (
    <ol data-folded-acts={acts.length} className="flex flex-col gap-0.5 text-label text-faint">
      {acts.map((each) => {
        const words = actWords(each, agent, over.has(each.call.id))
        return (
          <li key={each.call.id} data-folded-act={each.act} className="flex min-w-0 items-center gap-1.5">
            {each.call.pending ? <kit.Shimmer text={words} /> : <span className={each.call.isError && !over.has(each.call.id) ? "text-negative/80" : undefined}>{words}</span>}
          </li>
        )
      })}
    </ol>
  )
}

/**
 * An opened command row: a command that went on past its call opens onto the command, its newest output (the last
 * read that printed something, else what the roster kept, else its own call's) and what later calls did to it; any
 * other draws as a command does (`Foreground`).
 */
export function CommandBody({ call, links, dense, kit, Foreground }: { call: ToolCall; links: BackgroundLinks; dense: boolean; kit: WorkKit; Foreground: ComponentType<{ call: ToolCall }> }): ReactNode {
  const acts = links.acts.get(call.id) ?? []
  const entry = links.entries.get(call.id)
  if (!acts.length && !entry?.background && !links.handles.has(call.id)) return <Foreground call={call} />
  const read = acts.findLast((each) => each.act === "read" && outputOf(each.call, kit))?.call
  const handle = links.handles.get(call.id)
  // Its own answer is often only the notice that it went on in the background, which names its handle: those lines go.
  const own = outputOf(call, kit)?.split("\n").filter((line) => !handle || !line.includes(handle)).join("\n").trim()
  const output = read ? outputOf(read, kit) : entry?.output ?? (own || undefined)
  // A command a later call stopped ended as asked, whatever its harness says of its call.
  const stopped = acts.some((each) => each.act === "stop" && !each.call.isError)
  return (
    <div className="space-y-1.5">
      <div className="flex gap-2 font-mono text-label leading-[1.6] text-foreground/90">
        <span className="shrink-0 text-muted-foreground select-none">$</span>
        <span className="whitespace-pre-wrap">{call.tool.command ?? ""}</span>
      </div>
      {output ? <kit.Output text={output} dense={dense} isError={read ? read.isError : call.isError && !stopped} running={read?.pending} /> : null}
      {acts.length ? <FoldedActs acts={acts} over={links.over} kit={kit} /> : null}
      <kit.Ending call={call} />
    </div>
  )
}
