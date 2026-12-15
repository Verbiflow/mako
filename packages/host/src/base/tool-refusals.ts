import { appendFile, mkdir, readFile, rename, stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"

/**
 * Each refused or failed call of a `mako` tool, kept as one line of `tool-refusals.jsonl` beside the host log, so what
 * confuses agents is counted from real Threads rather than guessed at (`mako diagnostics refusals` tallies it; the
 * repository's daily confusion report reads the tally). A line names the tool, why it failed, the harness and how many
 * times in a row this conversation's call of that tool had failed already, and the conversation's id, so a reader can
 * leave out an automation's own runs (`readFriction`). Never an argument's value: a refusal's
 * words quote what the agent passed, so they stay in its transcript and out of this file.
 */
export const TOOL_REFUSALS_FILE = "tool-refusals.jsonl"
const MAX_BYTES = 2 * 1024 * 1024
/** A call of the same tool longer than this after a refusal is new work, not a retry of it. */
const STREAK_MS = 10 * 60_000
const MAX_STREAKS = 512

/** Where the call came: a harness's `mako` MCP server (in a Thread or `mako mcp`), or the `mako` command. */
export type ToolDoor = "mcp" | "cli"

export interface ToolCallHeard {
  door: ToolDoor
  tool: string
  /** Why it failed (`refusalCode`); absent when it went. */
  code?: string
  /** The conversation that called, which a streak of refusals is counted in; none from outside a Thread. */
  conversation?: string
  harness?: string
}

/**
 * The `mako` command's word of how one of its calls went (`mako:tool-told`), every call's, so a call that goes ends a
 * streak as it does through the server; its caller names the conversation.
 */
export interface ToolCallTold {
  door: ToolDoor
  tool: string
  /** Why it failed; absent when it went. */
  code?: string
}

export interface ToolRefusalLine {
  at: string
  door: ToolDoor
  tool: string
  code: string
  harness?: string
  /** The conversation that called, when one did. */
  conversation?: string
  /** How many calls of this tool in a row had failed before this one in its conversation: 0 for the first. */
  repeat: number
  /** A call that went after `repeat` failures in a row, the last for `code`: the refusal's words were enough. */
  recovered?: true
}

/** A tool name or refusal code as it may be written: a word, never a value an agent passed. */
const WORD = /^[\w.:-]{1,64}$/

/** A tools/call answer, as much of it as `refusalCode` reads. */
const AnswerSchema = z.lazy(() => z.looseObject({ isError: z.boolean().optional(), content: z.array(z.looseObject({ text: z.string().optional() })) }))
export type ToolAnswer = z.infer<typeof AnswerSchema>

/**
 * Why a `mako` tool's answer failed, as a code, or undefined for one that went: a refusal's own code (`refused: <code>`,
 * or the first field in a JSON status error), `invalid-input` for arguments the tool's schema refused before it
 * ran, else `failed`. Reads only the answer's start; nothing of it is kept.
 */
export function refusalCode(answer: ToolAnswer, tool?: string): string | undefined {
  const head = answer.content.find((block) => block.text !== undefined)?.text?.slice(0, 200) ?? ""
  const refused = /^refused: ([\w-]{1,40})/.exec(head)?.[1]
  if (refused) return refused
  if (answer.isError !== true) return undefined
  if (tool === "agents_status") {
    const code = /^\{"refused":"([\w-]{1,40})"/.exec(head)?.[1]
    if (code) return code
  }
  if (/MCP error -32602|Input validation error|Invalid arguments/.test(head)) return "invalid-input"
  return "failed"
}

const ToolCallSchema = z.lazy(() => z.object({ method: z.literal("tools/call"), params: z.object({ name: z.string() }) }))

/**
 * Tells `heard` each tool call `server` answers, by the tool's name, and how it went (`refusalCode`). Call before
 * registering any tool: the server installs its tools/call handler with its first tool.
 */
export function heardToolCalls(server: McpServer, heard: (tool: string, code: string | undefined) => void): void {
  const inner = server.server
  const set = inner.setRequestHandler.bind(inner)
  inner.setRequestHandler = (schema, handler) =>
    set(schema, async (request, extra) => {
      const result = await handler(request, extra)
      const call = ToolCallSchema.safeParse(request)
      const answer = AnswerSchema.safeParse(result)
      if (call.success) heard(call.data.params.name, answer.success ? refusalCode(answer.data, call.data.params.name) : undefined)
      return result
    })
}

/** One host's record of refused `mako` calls: lines appended in order, streaks counted per conversation and tool. */
export class ToolRefusals {
  readonly path: string
  readonly #streaks = new Map<string, { count: number; code: string; at: number }>()
  readonly #now: () => number
  #queue: Promise<void> = Promise.resolve()

  /** `logs` is the directory the host log is in. */
  constructor(logs: string, now: () => number = Date.now) {
    this.path = join(logs, TOOL_REFUSALS_FILE)
    this.#now = now
  }

  /** A call answered: a failure is written with its streak; a success after failures is written once, as recovered. */
  heard(call: ToolCallHeard): void {
    if (!WORD.test(call.tool) || (call.code !== undefined && !WORD.test(call.code))) return
    const now = this.#now()
    const key = call.conversation === undefined ? undefined : `${call.conversation}\0${call.tool}`
    const held = key === undefined ? undefined : this.#streaks.get(key)
    const streak = held && now - held.at <= STREAK_MS ? held : undefined
    const base = { at: new Date(now).toISOString(), door: call.door, tool: call.tool, ...(call.harness && WORD.test(call.harness) && { harness: call.harness }), ...(call.conversation && WORD.test(call.conversation) && { conversation: call.conversation }) }
    if (call.code === undefined) {
      if (key === undefined || !held) return
      this.#streaks.delete(key)
      if (streak) this.#write({ ...base, code: streak.code, repeat: streak.count, recovered: true })
      return
    }
    this.#write({ ...base, code: call.code, repeat: streak?.count ?? 0 })
    if (key === undefined) return
    this.#streaks.delete(key)
    if (this.#streaks.size >= MAX_STREAKS) this.#streaks.delete(this.#streaks.keys().next().value!)
    this.#streaks.set(key, { count: (streak?.count ?? 0) + 1, code: call.code, at: now })
  }

  /** Resolves once every line so far is on disk. */
  flush(): Promise<void> {
    return this.#queue
  }

  #write(line: ToolRefusalLine): void {
    const text = `${JSON.stringify(line)}\n`
    const path = this.path
    this.#queue = this.#queue.then(() => append(path, text)).catch(() => undefined)
  }
}

async function append(path: string, line: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const size = await stat(path).then((entry) => entry.size, () => 0)
  if (size > 0 && size + line.length > MAX_BYTES) await rename(path, `${path}.1`)
  await appendFile(path, line, "utf8")
}

export interface RefusalTally {
  tool: string
  code: string
  /** Refused or failed calls. */
  count: number
  /** Of those, calls made again after the same tool had just failed in the conversation. */
  repeated: number
  /** Streaks that ended in a call that went. */
  recovered: number
  harnesses: Record<string, number>
  doors: Partial<Record<ToolDoor, number>>
}

export interface RefusalTallies {
  since: string
  until: string
  refused: number
  repeated: number
  recovered: number
  tallies: RefusalTally[]
}

/** The lines kept in `logs` (the file and its rotated copy) from `since` on, oldest first; a line it can't read is passed over. */
export async function readToolRefusals(logs: string, since: number): Promise<ToolRefusalLine[]> {
  const path = join(logs, TOOL_REFUSALS_FILE)
  const texts = await Promise.all([`${path}.1`, path].map((file) => readFile(file, "utf8").catch(() => "")))
  return texts.flatMap((text) => text.split("\n")).flatMap((line) => {
    if (!line.trim()) return []
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return []
    }
    const read = LineSchema.safeParse(parsed)
    return read.success && Date.parse(read.data.at) >= since ? [read.data] : []
  })
}

const LineSchema = z.lazy(() => z.object({
  at: z.string(),
  door: z.enum(["mcp", "cli"]),
  tool: z.string(),
  code: z.string(),
  harness: z.string().optional(),
  conversation: z.string().optional(),
  repeat: z.number(),
  recovered: z.literal(true).optional(),
}))

/** The lines counted by tool and code, most refused first. */
export function tallyToolRefusals(lines: readonly ToolRefusalLine[], since: number, until: number): RefusalTallies {
  const tallies = new Map<string, RefusalTally>()
  for (const line of lines) {
    const key = `${line.tool}\0${line.code}`
    const tally = tallies.get(key) ?? { tool: line.tool, code: line.code, count: 0, repeated: 0, recovered: 0, harnesses: {}, doors: {} }
    tallies.set(key, tally)
    if (line.recovered) {
      tally.recovered += 1
      continue
    }
    tally.count += 1
    if (line.repeat > 0) tally.repeated += 1
    const harness = line.harness ?? "unknown"
    tally.harnesses[harness] = (tally.harnesses[harness] ?? 0) + 1
    tally.doors[line.door] = (tally.doors[line.door] ?? 0) + 1
  }
  const sorted = [...tallies.values()].sort((a, b) => b.count - a.count || a.tool.localeCompare(b.tool) || a.code.localeCompare(b.code))
  return {
    since: new Date(since).toISOString(),
    until: new Date(until).toISOString(),
    refused: sorted.reduce((sum, tally) => sum + tally.count, 0),
    repeated: sorted.reduce((sum, tally) => sum + tally.repeated, 0),
    recovered: sorted.reduce((sum, tally) => sum + tally.recovered, 0),
    tallies: sorted,
  }
}

/** The tallies as lines a person or an agent reads. */
export function refusalTallyText(tallies: RefusalTallies): string {
  if (!tallies.tallies.length) return `No mako tool call was refused from ${tallies.since} to ${tallies.until}.`
  const rows = tallies.tallies.map((tally) => {
    const by = Object.entries(tally.harnesses).sort((a, b) => b[1] - a[1]).map(([harness, count]) => `${harness} ${count}`).join(", ")
    return `${String(tally.count).padStart(5)}  ${tally.tool} ${tally.code}  repeated ${tally.repeated}, recovered ${tally.recovered}${by ? `  (${by})` : ""}`
  })
  return [`${tallies.refused} refused, ${tallies.repeated} of them repeats, ${tallies.recovered} streaks recovered, ${tallies.since} to ${tallies.until}:`, ...rows].join("\n")
}
