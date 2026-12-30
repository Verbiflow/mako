import type { Json } from "@mako/protocol"
import { z } from "zod"
import { part as diagnosticPart, scrubRun } from "../base/diagnostic-output.js"
import { RETAINED_PREVIEW, retainText, saveOutput } from "../base/retained-output.js"
import { AGENT_TOOLS } from "../contracts/agent-tools.js"
import { ReportStatusSchema } from "../contracts/agents.js"
import { SIMULATOR_TOOLS } from "../contracts/simulators.js"
import { THREAD_TOOLS } from "../contracts/thread-tools.js"

/** Only these registrars promise JSON. In particular, call_tool can carry any other server's text. */
const jsonTools = new Set([...AGENT_TOOLS, ...THREAD_TOOLS, ...SIMULATOR_TOOLS].map(tool => tool.mcp.name))
const Fields = z.lazy(() => z.record(z.string(), z.json()))
const Message = z.lazy(() => z.string().transform(diagnostic))
const Spend = z.lazy(() => z.object({ usd: z.number(), threads: z.number(), unread: z.number().optional(), basis: z.string() }))
const Actions = z.lazy(() => z.object({ total: z.number(), next: z.string().optional() }))
const State = z.lazy(() => z.object({ kind: z.string(), on: z.string().optional(), question: Message.optional() }))
const Waiting = z.lazy(() => z.object({
  outcome: z.string(), answers: z.string().optional(), question: Message.optional(),
  report: z.object({ status: ReportStatusSchema, unfinished: z.boolean().optional() }).optional(),
}))
const Questions = z.lazy(() => z.object({ asks: z.array(z.object({ id: z.string(), on: z.string() })), more: z.number().optional() }))
const Reports = z.lazy(() => z.array(z.object({ status: ReportStatusSchema })))
const Unconfirmed = z.lazy(() => z.array(z.object({ name: z.string().optional(), unconfirmed: Message.optional() })))
const Move = z.lazy(() => z.object({ name: z.string().optional(), state: z.string().optional() }))
const Moves = z.lazy(() => z.array(Move))

function parseBody(text: string) {
  try {
    return Fields.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

/** A long diagnostic can end with the only recovery advice. Shorten its words before encoding, never the JSON. */
function diagnostic(value: string) {
  return value.length <= 512 ? value : diagnosticPart(value, 256) + " " + diagnosticPart(value, 256, true)
}

/** A batch can include both confirmed and outstanding operations. A row count alone would hide that. */
function batch(reply: Record<string, Json>) {
  const counts: Record<string, number> = {}
  const examples: Record<string, Json> = {}
  for (const [key, value] of Object.entries(reply)) if (Array.isArray(value)) counts[key] = value.length
  if (counts.children) {
    const uncertain = Unconfirmed.safeParse(reply.children).data?.filter(row => row.unconfirmed !== undefined)
    if (uncertain?.length) {
      counts.unconfirmed = uncertain.length
      examples.unconfirmedExample = uncertain[0]!
    }
  }
  if (counts.moved) {
    const shared = Move.safeParse(reply.each).data?.state
    const moving = Moves.safeParse(reply.moved).data?.filter(row => (row.state ?? shared) === "moving")
    if (moving?.length) {
      counts.moving = moving.length
      examples.movingExample = { ...moving[0], state: "moving" }
    }
  }
  const reports = counts.reports ? Reports.safeParse(reply.reports).data : undefined
  const reportStatus: Record<string, number> = {}
  for (const { status } of reports ?? []) reportStatus[status] = (reportStatus[status] ?? 0) + 1
  if (reports && Array.isArray(reply.reports)) {
    const index = reports.findIndex(row => row.status !== "done" && row.status !== "progress")
    if (index >= 0) examples.reportExample = reply.reports[index]!
  }
  return { totals: { ...(Object.keys(counts).length && { counts }), ...(reports && { reportStatus }) }, examples }
}

/** Keep each field that fits independently. One large page mustn't erase a refusal, a pending stop or a question. */
function summary(reply: Record<string, Json>, overflow: { chars: number; file?: string; unkept?: string }, prefix: string): string {
  const fields: Record<string, Json> = {}
  let room = RETAINED_PREVIEW - prefix.length - 2
  function keep(key: string, value: Json | undefined): boolean {
    if (value === undefined) return false
    // Replace the braces with the separator between fields. Leave one character spare for the first entry.
    const size = JSON.stringify({ [key]: value }).length - 1
    if (size > room) return false
    fields[key] = value
    room -= size
    return true
  }

  // Status refusal readers take the code from the first field. The other tools have a separate first line.
  keep("refused", reply.refused)
  const { totals, examples } = batch(reply)
  keep("overflow", { ...overflow, ...totals })
  for (const key of ["outcome", "status", "deduped", "delivery", "answered", "timedOut", "cursor", "what", "live", "cut", "truncated", "complete", "more"])
    keep(key, reply[key])
  for (const key of ["unconfirmed", "unconfirmedWhy", "why", "error", "reason", "next", "fix", "note"])
    if (reply[key] !== undefined) keep(key, Message.safeParse(reply[key]).data)
  for (const key of ["id", "child", "report", "name", "request", "ask", "questionRef", "proposal", "expiresAt", "wait", "move", "path", "artifact", "whole"])
    keep(key, reply[key])

  if (reply.state && !Array.isArray(reply.state) && !keep("state", reply.state)) keep("state", State.safeParse(reply.state).data)
  if (reply.waited && !keep("waited", reply.waited)) keep("waited", Waiting.safeParse(reply.waited).data)
  if (reply.pending && !keep("pending", reply.pending)) {
    if (Array.isArray(reply.pending)) keep("pendingExample", reply.pending[0])
    else {
      const page = Questions.safeParse(reply.pending).data
      if (page) keep("pendingQuestions", { count: page.asks.length + (page.more ?? 0), first: page.asks[0] })
    }
  }
  if (reply.actions && !keep("actions", reply.actions)) keep("actions", Actions.safeParse(reply.actions).data)
  if (reply.spend) keep("spend", Spend.safeParse(reply.spend).data)
  for (const key of ["fins", "followUp", "action", "waits", "room", "context", "tree", "folded", "pulls", "each", "left", "stayed", "stopped"]) {
    const value = reply[key]
    if (!keep(key, value) && Array.isArray(value) && value.length) keep(key + "Example", value[0])
  }
  if (overflow.unkept) for (const [key, value] of Object.entries(examples)) keep(key, value)
  return prefix + JSON.stringify(fields)
}

/** Preserve the entire text, including a legacy refusal line, and replace just its JSON body with a receipt. */
export async function retainMakoReply(text: string, folder: string | undefined, tool: string, failed: boolean): Promise<string> {
  const prefix = failed && text.startsWith("refused: ") ? text.slice(0, text.indexOf("\n") + 1) : ""
  // Apart from status, the tools throw plain messages. Even a JSON-looking exception isn't a host receipt.
  const structured = jsonTools.has(tool) && (!failed || prefix || tool === "agents_status")
  const reply = structured && text.startsWith("{", prefix.length) ? parseBody(text.slice(prefix.length)) : undefined
  if (!reply || (prefix && prefix !== `refused: ${reply.refused}\n`)) {
    if (!failed || tool === "call_tool") return retainText(text, folder, tool)
    const clean = scrubRun(text)
    return retainText(clean, folder, tool, {
      budget: { chars: 2_048 },
      excerpt: () => ({ shows: "shown are the start and end", text: diagnosticPart(clean, 1_024) + "\n" + diagnosticPart(clean, 1_024, true) }),
    })
  }

  if (tool === "agents_read") return summary({ ...reply, truncated: true, complete: false }, { chars: text.length, unkept: "Scoped read. Use select for local report fields or reduce maxChars." }, prefix)
  const saved = await saveOutput(text, folder, tool)
  const overflow = "file" in saved ? saved : { unkept: diagnostic(saved.unkept) }
  return summary(reply, { chars: text.length, ...overflow }, prefix)
}
