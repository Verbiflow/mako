import { existsSync } from "node:fs"
import { z } from "zod"
import type { TraceCompaction, TraceLayer, TraceResponse } from "../../contracts/model-trace.js"
import { deliveredOf, namedLayers, type RecordedTurn, type RecordedTurns } from "../model-trace.js"
import { detail, eachRecord, maybe } from "../trace-records.js"
import { openCodeRequestsFile, RECORD_BYTES } from "./call-plugin.js"

/**
 * What OpenCode's model saw, from the requests Mako's plugin recorded (`call-plugin.ts`). Each line is one request
 * OpenCode prepared: a turn's (`context`) or a compaction's, with the system blocks and tool list when they changed,
 * the model and agent, its token limit, how many messages it carried, the person's words since the model's last answer,
 * and the cuts OpenCode marked in a tool's output since. A request carrying new words opens a turn; the requests after
 * it, carrying the turn's tool results, are its steps.
 */

const Text = z.string()
const RequestLine = z.lazy(() => z.looseObject({
  at: maybe(z.number()),
  kind: maybe(Text),
  agent: maybe(Text),
  model: maybe(z.looseObject({ providerID: maybe(Text), id: maybe(Text) })),
  maxTokens: maybe(z.number()),
  messages: maybe(z.number()),
  words: maybe(z.array(Text)),
  cuts: maybe(z.array(Text)),
  system: maybe(z.array(Text)),
  tools: maybe(z.array(z.tuple([Text, Text]))),
}))
type Request = z.output<typeof RequestLine>

interface Building extends RecordedTurn {
  /** The words that opened it, to tell a repeated request from a new turn. */
  opened: string
  messages?: number
}

/** Reads the requests recorded for the session `path` names (`<database>#<session>`) into its turns. */
export async function readOpenCodeModelTrace(path: string): Promise<RecordedTurns> {
  const session = path.slice(path.lastIndexOf("#") + 1).split("/")[0] ?? ""
  const file = openCodeRequestsFile(session)
  const source = `Mako's record of OpenCode's requests, ${file}`
  if (!session || !existsSync(file)) return { source, turns: [], unknowable: ["Mako has no record of this session's requests: its turns ran before Mako recorded them or outside Mako, or the system cleared its temporary folder since."] }
  const turns: Building[] = []
  const unknowable: string[] = []
  let system: readonly string[] = []
  let tools: ReadonlyArray<readonly [string, string]> = []
  let pending: TraceCompaction[] = []
  let current: Building | undefined

  await eachRecord(file, RequestLine, (line) => {
    if (line.system) system = line.system
    if (line.tools) tools = line.tools
    if (line.kind === "stopped") {
      unknowable.push(`Mako stopped recording this session's requests at ${(RECORD_BYTES / 1_000_000).toLocaleString("en-US")} MB, so its later turns aren't in the record.`)
      return
    }
    if (line.kind === "compaction") {
      const compaction: TraceCompaction = {
        ...line.at !== undefined && { at: line.at },
        trigger: "OpenCode",
        summaryUnknown: `OpenCode asked its model to summarize ${line.messages ?? "the"} messages; the summary is in its session, as the transcript shows it.`,
      }
      if (current) current.trace.compactions.push(compaction)
      else pending.push(compaction)
      return
    }
    if (line.kind !== "context") return
    const words = line.words ?? []
    const opened = words.join("\n")
    // Identical words after another answer open a new turn. A retry with the same history does not.
    const later = current?.messages !== undefined && line.messages !== undefined && line.messages > current.messages
    if (words.length && (opened !== current?.opened || later)) {
      const delivered = words.map((text, index) => deliveredOf(index ? "queued" : "prompt", text, line.at))
      current = {
        ids: [],
        ...line.at !== undefined && { at: line.at },
        words: delivered[0]?.words ?? "",
        opened,
        ...line.messages !== undefined && { messages: line.messages },
        trace: { layers: layersOf(system, tools), delivered, compactions: pending, truncations: [], responses: [] },
      }
      pending = []
      turns.push(current)
    }
    if (!current) return
    current.trace.responses.push(requestOf(line))
    for (const cut of line.cuts ?? []) current.trace.truncations.push({ what: "A tool's output", detail: `OpenCode cut it before the model read it: ${cut}` })
  })

  return {
    source,
    turns: turns.map((turn): RecordedTurn => ({ ids: turn.ids, ...turn.at !== undefined && { at: turn.at }, words: turn.words, trace: turn.trace })),
    ...unknowable.length && { unknowable },
  }
}

/** One request, as the response it asked for: what it was sent with, since its answer's own facts are OpenCode's. */
function requestOf(line: Request): TraceResponse {
  const response: TraceResponse = { requestOnly: true, ...line.at !== undefined && { at: line.at }, details: [] }
  const model = [line.model?.providerID, line.model?.id].filter(Boolean).join("/")
  if (model) response.model = model
  detail(response.details, "agent", line.agent)
  detail(response.details, "max output tokens", line.maxTokens)
  detail(response.details, "messages in the request", line.messages)
  return response
}

/** The system blocks, Mako's named, and the tool list with each tool's description. */
function layersOf(system: readonly string[], tools: ReadonlyArray<readonly [string, string]>): TraceLayer[] {
  const blocks = system.flatMap((text, index): TraceLayer[] => (text ? [{ by: "harness", label: `System block ${index + 1}`, slot: "system", text }] : []))
  const list = tools.map(([name, description]) => (description ? `${name}: ${description.replace(/\r?\n/g, " ")}` : name)).join("\n")
  return [...namedLayers(blocks), ...tools.length ? [{ by: "tools" as const, label: `${tools.length} tools`, slot: "tools" as const, text: list }] : []]
}
