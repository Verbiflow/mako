import { watch, type FSWatcher } from "node:fs"
import { open, readdir, readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import type { SessionNotification } from "@agentclientprotocol/sdk"
import { agyConversationPath, agyStepCallId, agySubagentsFolder, AgySubagentRecord } from "@mako/sessions"
import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import type { NativeAgentObservation } from "../../contracts/native-agents.js"
import type { AcpAgentObserver } from "../acp-source.js"

/** A subagent's live transcript line agy writes as each of its steps settles (`.system_generated/logs/transcript.jsonl`). */
const TranscriptLine = z.object({
  type: z.string(),
  content: z.string().optional(),
  thinking: z.string().optional(),
  tool_calls: z.array(z.object({ name: z.string(), args: z.record(z.string(), z.unknown()).optional() })).optional(),
})
/** An argument a step names its target by: the first one given as words. */
const Argument = z.string().min(1)
const SummaryRow = z.object({ status: z.string(), killed: z.union([z.number(), z.boolean()]).transform(Boolean) })
const StartCall = z.object({ toolCallId: z.string(), rawInput: z.object({ Prompt: z.string().optional() }).optional() })
const NamedCall = z.object({ name: z.string() })
/** Calls that start, message or end a subagent: what changes the roster, so it's read again at once. */
const AGENT_CALLS = new Set(["invoke_subagent", "manage_subagents", "send_message", "define_subagent"])
/** The end of a transcript read for a subagent's newest step: a step is a line, and a line seldom passes this. */
const TAIL_BYTES = 64 * 1024
const LIMIT = 256

interface Input {
  nativeId: string
  env: NodeJS.ProcessEnv
  observedAgents?: readonly NativeAgentObservation[]
  publish(agent: NativeAgentObservation): void
}

/**
 * Antigravity's subagents, from what agy keeps of them beside the conversation. ACP shows only the parent's
 * `invoke_subagent` call, which returns at once while the subagent works in a conversation of its own. agy writes a
 * record of each subagent into its parent's folder (`subagents/<id>.json`: what it was started as and the parent's
 * step that started it), keeps whether it runs, went idle or was killed in its summaries, and appends each of its
 * steps to its own transcript. A subagent is working until agy says it's idle, its newest step its activity; idle, it
 * has answered, its last words the summary; killed, it was stopped. Its row is the call that started it (`toolId`).
 */
export class AntigravityAgents implements AcpAgentObserver {
  private readonly input: Input
  private readonly data: string | undefined
  private readonly prompts = new Map<string, string>()
  private readonly emitted = new Map<string, string>()
  private readonly calls = new Map<string, string>()
  private watcher: FSWatcher | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private reading = false
  private again = false
  private disposed = false

  constructor(input: Input) {
    this.input = input
    const conversation = agyConversationPath(input.env, input.nativeId)
    this.data = conversation && dirname(dirname(conversation))
    for (const agent of input.observedAgents ?? []) this.emitted.set(agent.nativeId, JSON.stringify(agent))
    this.schedule(0)
  }

  observe(notification: SessionNotification): void {
    if (this.disposed || notification.sessionId !== this.input.nativeId) return
    const update = notification.update
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return
    const name = NamedCall.safeParse(update).data?.name
    if (!name || !AGENT_CALLS.has(name)) return
    const call = StartCall.safeParse(update).data
    if (name === "invoke_subagent" && call?.rawInput?.Prompt) this.prompts.set(call.toolCallId, call.rawInput.Prompt.slice(0, 8192))
    this.schedule(0)
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.watcher?.close()
    this.watcher = undefined
  }

  private schedule(ms: number): void {
    if (this.disposed || !this.data) return
    if (this.reading) {
      this.again = true
      return
    }
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.scan()
    }, ms)
    this.timer.unref()
  }

  /** The parent's folder of subagent records; watched once it exists, so a new subagent is read as agy writes it. */
  private watchRecords(folder: string): void {
    if (this.watcher) return
    try {
      const watcher = watch(folder, () => this.schedule(50))
      watcher.unref()
      watcher.on("error", () => {
        watcher.close()
        if (this.watcher === watcher) this.watcher = undefined
      })
      this.watcher = watcher
    } catch { /* Not made yet: the next scan watches it. */ }
  }

  private async scan(): Promise<void> {
    const data = this.data
    if (this.disposed || !data) return
    this.reading = true
    let working = false
    try {
      const parents = [this.input.nativeId]
      const folder = agySubagentsFolder(data, this.input.nativeId)
      this.watchRecords(folder)
      let seen = 0
      for (let parent = parents.shift(); parent && seen < LIMIT; parent = parents.shift()) {
        const names = await readdir(agySubagentsFolder(data, parent)).catch(() => [])
        for (const name of names) {
          if (this.disposed || !name.endsWith(".json") || ++seen > LIMIT) continue
          const record = await readRecord(join(agySubagentsFolder(data, parent), name))
          if (!record) continue
          parents.push(record.conversationId)
          const agent = await this.read(data, parent, record)
          working ||= agent.state.kind === "working"
          const key = JSON.stringify(agent)
          if (this.emitted.get(agent.nativeId) === key) continue
          this.emitted.set(agent.nativeId, key)
          this.input.publish(agent)
        }
      }
    } finally {
      this.reading = false
      // A subagent's steps land in its own transcript, which nothing here watches: read again while one works.
      const again = this.again
      this.again = false
      this.schedule(again ? 0 : working ? 1500 : 30_000)
    }
  }

  private async read(data: string, parent: string, record: z.infer<typeof AgySubagentRecord>): Promise<NativeAgentObservation> {
    const child = record.conversationId
    const toolId = record.spawnStepIndex === undefined ? undefined : this.callOf(data, parent, record.spawnStepIndex)
    const status = summaryOf(join(data, "conversation_summaries.db"), child)
    const last = await lastStep(join(data, "brain", child, ".system_generated", "logs", "transcript.jsonl"))
    const killed = record.state === "SUBAGENT_STATE_KILLED" || status?.killed
    const idle = status?.status === "CASCADE_RUN_STATUS_IDLE"
    const words = last?.type === "PLANNER_RESPONSE" && !last.tool_calls?.length ? last.content?.trim() : undefined
    const role = record.subagentDescriptor?.role
    const prompt = toolId ? this.prompts.get(toolId) : undefined
    return {
      nativeId: child,
      parentNativeId: parent,
      ...(toolId && { toolId, nativeRunId: toolId }),
      title: (role ?? record.subagentDescriptor?.typeName ?? "Subagent").slice(0, 512),
      ...record.subagentDescriptor?.typeName && { role: record.subagentDescriptor.typeName.slice(0, 256) },
      work: "agent",
      background: true,
      ...prompt && { detail: prompt },
      transcript: { path: join(data, "conversations", child + ".db") },
      source: "agy subagent record, summary and transcript",
      state: killed ? { kind: "canceled" }
        : idle ? { kind: "completed", ...words && { summary: words.slice(0, 8192) } }
          : { kind: "working", ...activityOf(last) && { activity: activityOf(last) } },
    }
  }

  /** The parent's call that started a subagent, read once from the parent's step agy names. */
  private callOf(data: string, parent: string, step: number): string | undefined {
    const key = `${parent}:${step}`
    const known = this.calls.get(key)
    if (known) return known
    const id = agyStepCallId({ open: (path) => openReadOnly(path, { timeout: 150 }).database }, join(data, "conversations", parent + ".db"), step)
    if (id) this.calls.set(key, id)
    return id
  }
}

async function readRecord(path: string): Promise<z.infer<typeof AgySubagentRecord> | undefined> {
  try { return AgySubagentRecord.safeParse(JSON.parse(await readFile(path, "utf8"))).data }
  catch { return undefined }
}

function summaryOf(path: string, conversation: string): z.infer<typeof SummaryRow> | undefined {
  try {
    const { database } = openReadOnly(path, { timeout: 150 })
    try { return SummaryRow.safeParse(database.prepare("SELECT status, killed FROM conversation_summaries WHERE conversation_id = ?").get(conversation)).data }
    finally { database.close() }
  } catch { return undefined }
}

async function lastStep(path: string): Promise<z.infer<typeof TranscriptLine> | undefined> {
  try {
    const file = await open(path, "r")
    try {
      const size = (await file.stat()).size
      const start = Math.max(0, size - TAIL_BYTES)
      const bytes = Buffer.alloc(size - start)
      await file.read(bytes, 0, bytes.length, start)
      const lines = bytes.toString("utf8").split("\n").filter(Boolean)
      for (let index = lines.length - 1; index >= 0 && index >= lines.length - 8; index -= 1) {
        try {
          const step = TranscriptLine.safeParse(JSON.parse(lines[index]!)).data
          if (step && step.type !== "SYSTEM_MESSAGE") return step
        } catch { /* A line cut at the read's start, or one still being written. */ }
      }
    } finally { await file.close() }
  } catch { /* No transcript yet. */ }
  return undefined
}

/** What a working subagent is doing, as its newest step says: the call it made, else its words. */
function activityOf(step: z.infer<typeof TranscriptLine> | undefined): string | undefined {
  const call = step?.tool_calls?.at(-1)
  if (call) {
    const target = Object.values(call.args ?? {}).map((value) => Argument.safeParse(value).data).find(Boolean)
    return `${call.name}${target ? ` ${target.replace(/^"|"$/g, "").split("\n", 1)[0]!.slice(0, 200)}` : ""}`
  }
  return (step?.content ?? step?.thinking)?.trim().split("\n", 1)[0]?.slice(0, 200) || undefined
}
