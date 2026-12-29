import { ROUTED_LEAD } from "@mako/host/contracts/routed-lead"
import { backgroundCall, type BackgroundCall } from "@mako/sessions/background-calls"
import type { ComponentType } from "react"
import type { ToolCall } from "@/extend/slots"
import type { BackgroundLinks, FoldedAct } from "@/lib/background-links"
import type { SubagentStanding } from "@/lib/tools"
import type { ChatMessage, NativeAgent } from "@/lib/types"
import { argumentsOf } from "./background-arguments"

export { CallEnd, CommandBody, FoldedActs, ListWords, RefusedSpawn, StandingLabel } from "./background-rows"

/**
 * Background work as the transcript draws it, the same for every harness, read where the transcript is drawn
 * (`desk/pieces.ts`): which calls fold into which row (`linksOf`), where a row's work stands at its end (`CallEnd`),
 * and what an opened row of it shows (`CommandBody`, `FoldedActs`). What it needs of the transcript (its rows'
 * pieces, the roster, the pairing of calls) is handed in (`WorkKit`), so this code imports none of the transcript's
 * and splits none of it off into a chunk of its own.
 */
export interface WorkKit {
  pairTools(blocks: ChatMessage["blocks"]): ToolCall[]
  callEntryId(callId: string): string
  rosterStanding(agent: NativeAgent): SubagentStanding | undefined
  subagentStanding(call: ToolCall): SubagentStanding
  /** A code-mode script's output past its header (`parseToolExecutionOutput`), and output as the row prints it. */
  scriptOutput(result: string | undefined): { output?: string } | null
  printed(text: string): string
  Status: ComponentType<{ call: ToolCall }>
  Output: ComponentType<{ text: string; dense?: boolean; isError?: boolean; running?: boolean }>
  Ending: ComponentType<{ call: ToolCall }>
  Shimmer: ComponentType<{ text: string }>
}

interface Fact {
  call: ToolCall
  reading: BackgroundCall
}

const read = new WeakMap<ChatMessage, readonly Fact[]>()

/** What a call does to background work, as its harness declares. */
export function callReading(call: ToolCall, harness: string | undefined): BackgroundCall | undefined {
  return backgroundCall({ harness, name: call.tool.tool ?? call.tool.name, kind: call.tool.kind, args: argumentsOf(call), result: call.result })
}

/** A message's calls that start or act on background work, read once per message: a message is replaced when it changes. */
function factsOf(message: ChatMessage, kit: Pick<WorkKit, "pairTools">): readonly Fact[] {
  const known = read.get(message)
  if (known) return known
  const facts = kit.pairTools(message.blocks).flatMap((call) => {
    const reading = callReading(call, message.provider)
    return reading ? [{ call, reading }] : []
  })
  read.set(message, facts)
  return facts
}

/**
 * The one command whose words named no handle that was still running when `act` was made, where there is exactly one:
 * agy's `run_command` goes on as a background task whose id ACP never says, and Grok streams a backgrounded command's
 * output in place of its task id, so a read naming that id is about the command it was made beside. Two running at
 * once could be either, so neither is chosen.
 */
function runningAt(commands: readonly ToolCall[], act: ToolCall): ToolCall | undefined {
  const at = act.startedAt
  if (at === undefined) return undefined
  const running = commands.filter((command) => command.startedAt !== undefined && command.startedAt <= at && (command.pending || (command.endedAt !== undefined && command.endedAt > at)))
  return running.length === 1 ? running[0] : undefined
}

/**
 * The links over a transcript's messages in order. A handle names the newest call that started work under it; the
 * roster names the call that started each of its entries (`toolId`) where the call's words don't say the handle; else
 * the one command still running beside the call (`runningAt`). `previous` is kept while the folding is the same, so a
 * streamed token draws no row again.
 */
export function linksOf(messages: Iterable<ChatMessage>, roster: readonly NativeAgent[] | undefined, previous: BackgroundLinks | undefined, kit: Pick<WorkKit, "pairTools" | "callEntryId">): BackgroundLinks {
  const started = new Map<string, ToolCall>()
  const byNative = new Map<string, ToolCall>()
  const unnamed: ToolCall[] = []
  const into = new Map<string, string>()
  const acts = new Map<string, FoldedAct[]>()
  const handles = new Map<string, string>()
  const names = new Map<string, string>()
  const refused = new Set<string>()
  const lists = new Map<string, "command" | "agent">()
  const entries = new Map<string, NativeAgent>()
  const over = new Set<string>()
  const index = roster?.length ? rosterIndex(roster) : undefined
  const rostered = new Map((roster ?? []).flatMap((agent) => (agent.toolId ? [[agent.nativeId, agent.toolId] as const] : [])))
  for (const message of messages)
    for (const { call, reading } of factsOf(message, kit)) {
      if ("starts" in reading) {
        const native = kit.callEntryId(call.id)
        byNative.set(native, call)
        // The roster's entry for it: by the call that started it (`toolId`, or the call itself, as Devin's, Codex's and
        // agy's commands are listed), else by the handle its words name.
        const entry = index && (index.get(`call:${native}`) ?? index.get(native) ?? (reading.handle ? index.get(reading.handle) : undefined))
        if (entry) entries.set(call.id, entry)
        if (reading.starts === "agent" && !call.pending && call.result?.includes(ROUTED_LEAD)) refused.add(call.id)
        if (reading.handle) {
          started.set(reading.handle, call)
          handles.set(call.id, reading.handle)
        } else if (reading.starts === "command") unnamed.push(call)
        continue
      }
      // A list of every task or agent names none: its row says what it did.
      if (reading.acts === "list") lists.set(call.id, reading.on === "agent" ? "agent" : "command")
      if (reading.over) over.add(call.id)
      const handle = reading.handles[0]
      if (handle) handles.set(call.id, handle)
      // A read of several at once (Grok's `task_ids`) folds only where it reads one.
      if (reading.handles.length !== 1 || !handle) continue
      const native = rostered.get(handle)
      const origin = started.get(handle) ?? (native ? byNative.get(native) : undefined) ?? runningAt(unnamed, call)
      if (!origin) continue
      if (!started.has(handle)) {
        started.set(handle, origin)
        handles.set(origin.id, handle)
      }
      into.set(call.id, origin.id)
      names.set(call.id, origin.tool.command ?? origin.tool.target ?? "")
      const list = acts.get(origin.id) ?? []
      list.push({ act: reading.acts, call })
      acts.set(origin.id, list)
    }
  const next = { into, acts, handles, names, refused, entries, lists, over }
  return previous && sameLinks(previous, next) ? previous : next
}

function sameValues<T extends string | NativeAgent>(one: ReadonlyMap<string, T>, other: ReadonlyMap<string, T>): boolean {
  if (one.size !== other.size) return false
  for (const [id, value] of one) if (other.get(id) !== value) return false
  return true
}

function sameIds(one: ReadonlySet<string>, other: ReadonlySet<string>): boolean {
  if (one.size !== other.size) return false
  for (const id of one) if (!other.has(id)) return false
  return true
}

/** Rows look up calls by id. Only the acts inside a row are drawn in transcript order. */
function sameLinks(one: BackgroundLinks, other: BackgroundLinks): boolean {
  if (one.acts.size !== other.acts.size) return false
  for (const [id, acts] of one.acts) {
    const others = other.acts.get(id)
    if (!others || others.length !== acts.length) return false
    for (let index = 0; index < acts.length; index++) {
      const each = acts[index]!
      const next = others[index]!
      if (each.call !== next.call || each.act !== next.act) return false
    }
  }
  return sameValues(one.into, other.into) && sameValues(one.names, other.names) &&
    sameValues(one.lists, other.lists) && sameValues(one.handles, other.handles) &&
    sameValues(one.entries, other.entries) && sameIds(one.refused, other.refused) && sameIds(one.over, other.over)
}

const indexed = new WeakMap<readonly NativeAgent[], Map<string, NativeAgent>>()

/** The roster by the call each entry names (`toolId`) and by its own id, made once for the roster as it stands. */
function rosterIndex(agents: readonly NativeAgent[]): Map<string, NativeAgent> {
  let index = indexed.get(agents)
  if (index) return index
  index = new Map()
  for (const agent of agents) {
    index.set(agent.nativeId, agent)
    if (agent.toolId) index.set(`call:${agent.toolId}`, agent)
  }
  indexed.set(agents, index)
  return index
}
