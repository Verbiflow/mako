import { watch, type FSWatcher } from "node:fs"
import { open, readdir, readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { z } from "zod"
import type { SessionNotification } from "@agentclientprotocol/sdk"
import { agyConversationCalls, agyConversationPath, agyRunDirectory, agyStepCallId, agySubagentsFolder, AgySubagentRecord, agyWorkflowOrigin, type AgyWorkflowOrigin } from "@mako/sessions"
import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import type { NativeAgentObservation } from "../../contracts/native-agents.js"
import type { TokenCounts } from "../../contracts/providers-acp.js"
import type { AcpAgentObserver } from "../acp-source.js"

/** A subagent's live transcript line agy writes as each of its steps settles (`.system_generated/logs/transcript.jsonl`). */
const TranscriptLine = z.lazy(() => z.object({
  type: z.string(),
  content: z.string().optional(),
  thinking: z.string().optional(),
  tool_calls: z.array(z.object({ name: z.string(), args: z.record(z.string(), z.unknown()).optional() })).optional(),
}))
/** An argument a step names its target by: the first one given as words. */
const Argument = z.string().min(1)
const SummaryRow = z.lazy(() => z.object({ status: z.string(), killed: z.union([z.number(), z.boolean()]).transform(Boolean) }))
/** A call that starts subagents: `invoke_subagent`'s prompt, or the brief a `swarm` `add` posts for its workers. */
const StartCall = z.lazy(() => z.object({ toolCallId: z.string(), rawInput: z.object({ Prompt: z.string().optional(), brief: z.string().optional() }).optional() }))
const NamedCall = z.lazy(() => z.object({ name: z.string() }))
/**
 * Calls that start, message or end a subagent: what changes the roster, so it's read again at once. A swarm's workers
 * are subagents of the call that added them; read only on the next pass, a quick one had finished before it showed.
 */
const AGENT_CALLS = new Set(["invoke_subagent", "manage_subagents", "send_message", "define_subagent", "run_workflow", "swarm"])
/**
 * A call agy forwards from a subagent's or workflow agent's own conversation onto its parent's session, with its
 * permission request: the child's conversation id, then the call's own (`<childConversationId>:<toolCallId>`). agy
 * 1.5.16 began forwarding them so the editor answers the child's requests; checked on 1.5.22 and 1.5.24 against the
 * scripted model (pair `subagent-command`): a child's `run_command` arrives on the parent as one, and the parent's store
 * keeps nothing of it.
 */
const FORWARDED_CALL = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):./i

/**
 * Whether an update on a session is a child's call agy forwarded there. It's the child's work, which its own row
 * shows (`AntigravityAgents`), so the parent's reply never draws it, live or replayed: drawn there, it split the
 * parent's streaming reply around a call its saved conversation doesn't have.
 */
export function agyChildUpdate(notification: SessionNotification): boolean {
  const update = notification.update
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return false
  const child = FORWARDED_CALL.exec(update.toolCallId)?.[1]
  return child !== undefined && child.toLowerCase() !== notification.sessionId.toLowerCase()
}

/** How long before the observer started a conversation may have been made and still be one of this launch's workflow agents. */
const WORKFLOW_SLACK_MS = 5_000
const stores = { open: (path: string) => openReadOnly(path, { timeout: 150 }).database }
/** The end of a transcript read for a subagent's newest step: a step is a line, and a line seldom passes this. */
const TAIL_BYTES = 64 * 1024
const LIMIT = 256
/** Steps of a child's conversation read between yields to the host's event loop: a long one has thousands. */
const ROWS_PER_YIELD = 16
const SPENT = ["input", "output", "cacheRead", "cacheWrite", "reasoning"] as const

interface Input {
  nativeId: string
  env: NodeJS.ProcessEnv
  observedAgents?: readonly NativeAgentObservation[]
  /** Host epoch ms the session started here: a workflow agent's conversation is no older. Now when not given. */
  since?: number
  publish(agent: NativeAgentObservation): void
  /** What a child's calls spent since its last read (`AcpAgents.observe`'s `spent`). */
  spent?(tokens: TokenCounts): void
}

/** What of a child's conversation has been counted: its database as last read, and the spend counted from it. */
interface ChildSpend {
  stamp?: string
  counted: TokenCounts
}

/**
 * Antigravity's subagents, from what agy keeps of them beside the conversation. ACP shows only the parent's
 * `invoke_subagent` call, which returns at once while the subagent works in a conversation of its own. agy writes a
 * record of each subagent into its parent's folder (`subagents/<id>.json`: what it was started as and the parent's
 * step that started it), keeps whether it runs, went idle or was killed in its summaries, and appends each of its
 * steps to its own transcript. A subagent is working until agy says it's idle, its newest step its activity; idle, it
 * has answered, its last words the summary; killed, it was stopped. Its row is the call that started it (`toolId`).
 * A swarm's workers are recorded the same way, under the `swarm` call that added them, its brief their prompt.
 * A workflow's agents keep no record there: each names the `run_workflow` call that made it in its own conversation's
 * metadata (`agyWorkflowOrigin`), so once the session runs a workflow, conversations made since the observer started
 * are read for it, and each agent is its call's row as a subagent is.
 *
 * agy's prompt reply counts the parent conversation's model calls only, and it sends nothing of a child's over ACP, so
 * each child's spend is read here too: the calls its own conversation's steps record (`agyConversationCalls`, as saved
 * history reads them, each once as the usage scanner keys them), read again whenever that database changes, and what
 * each read adds handed on as `spent`. Its generations' rows, which repeat those calls with their whole requests, aren't
 * read. A call made before the observer started was counted by the launch that made it.
 */
export class AntigravityAgents implements AcpAgentObserver {
  private readonly input: Input
  private readonly data: string | undefined
  /** The summaries of the folder the session's agy runs in, where it says whether each subagent runs (`agyRunDirectory`). */
  private readonly summaries: string
  private readonly prompts = new Map<string, string>()
  private readonly emitted = new Map<string, string>()
  private readonly calls = new Map<string, string>()
  private readonly spend = new Map<string, ChildSpend>()
  /** Since the session's first `run_workflow`: conversations looked at for the workflow run that made them, and what each said. */
  private workflows: Map<string, AgyWorkflowOrigin | null> | undefined
  private readonly since: number
  private watcher: FSWatcher | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private reading = false
  private again = false
  private disposed = false

  constructor(input: Input) {
    this.input = input
    this.since = input.since ?? Date.now()
    const conversation = agyConversationPath(input.env, input.nativeId)
    this.data = conversation && dirname(dirname(conversation))
    this.summaries = join(input.env.GEMINI_HOME || join(input.env.HOME || homedir(), ".gemini"), agyRunDirectory(input.env), "conversation_summaries.db")
    for (const agent of input.observedAgents ?? []) this.emitted.set(agent.nativeId, JSON.stringify(agent))
    this.schedule(0)
  }

  observe(notification: SessionNotification): "child" | void {
    if (this.disposed || notification.sessionId !== this.input.nativeId) return
    // A child's own call, forwarded: its subagent's row and transcript are read from agy's record of it.
    if (agyChildUpdate(notification)) return "child"
    const update = notification.update
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return
    const name = NamedCall.safeParse(update).data?.name
    if (!name || !AGENT_CALLS.has(name)) return
    const call = StartCall.safeParse(update).data
    const prompt = name === "invoke_subagent" ? call?.rawInput?.Prompt : name === "swarm" ? call?.rawInput?.brief : undefined
    if (call && prompt) this.prompts.set(call.toolCallId, prompt.slice(0, 8192))
    if (name === "run_workflow") this.workflows ??= new Map()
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
          working = this.publish(await this.read(data, parent, record)) || working
          // Read after its standing: an agent agy calls idle has written its calls. One that spent is read again soon, for what it wrote last.
          working = await this.countSpend(data, record.conversationId) || working
        }
      }
      // A workflow's agents keep no record in its parent's folder: each names the run that made it in its own metadata.
      for (const [child, origin] of await this.workflowAgents(data)) {
        working = this.publish(await this.readWorkflow(data, child, origin)) || working
        working = await this.countSpend(data, child) || working
      }
    } finally {
      this.reading = false
      // A subagent's steps land in its own transcript, which nothing here watches: read again while one works.
      const again = this.again
      this.again = false
      this.schedule(again ? 0 : working ? 1500 : 30_000)
    }
  }

  /** Hands on an agent that changed; whether it's working. */
  private publish(agent: NativeAgentObservation): boolean {
    const key = JSON.stringify(agent)
    if (this.emitted.get(agent.nativeId) !== key) {
      this.emitted.set(agent.nativeId, key)
      this.input.publish(agent)
    }
    return agent.state.kind === "working"
  }

  /**
   * This session's workflow agents: the conversations made since the observer started whose metadata names a
   * `run_workflow` of this session. One agy is still making is looked at again on the next scan.
   */
  private async workflowAgents(data: string): Promise<[string, AgyWorkflowOrigin][]> {
    const looked = this.workflows
    if (!looked) return []
    const folder = join(data, "conversations")
    for (const name of await readdir(folder).catch(() => [])) {
      const child = name.endsWith(".db") ? name.slice(0, -3) : undefined
      if (!child || child === this.input.nativeId || looked.has(child) || looked.size >= LIMIT * 4) continue
      const info = await stat(join(folder, name)).catch(() => undefined)
      if (!info || (info.birthtimeMs || info.mtimeMs) < this.since - WORKFLOW_SLACK_MS) {
        looked.set(child, null)
        continue
      }
      const origin = agyWorkflowOrigin(stores, join(folder, name))
      if (origin !== undefined) looked.set(child, origin)
    }
    const mine: [string, AgyWorkflowOrigin][] = []
    for (const [child, origin] of looked) if (origin?.parent === this.input.nativeId) mine.push([child, origin])
    return mine
  }

  private async readWorkflow(data: string, child: string, origin: AgyWorkflowOrigin): Promise<NativeAgentObservation> {
    const status = summaryOf(this.summaries, child)
    const last = await lastStep(join(data, "brain", child, ".system_generated", "logs", "transcript.jsonl"))
    const words = last?.type === "PLANNER_RESPONSE" && !last.tool_calls?.length ? last.content?.trim() : undefined
    return {
      nativeId: child,
      parentNativeId: origin.parent,
      ...origin.toolId && { toolId: origin.toolId, nativeRunId: origin.toolId },
      title: (origin.role ?? "Workflow agent").slice(0, 512),
      work: "agent",
      transcript: { path: join(data, "conversations", child + ".db") },
      source: "agy workflow agent metadata, summary and transcript",
      state: status?.killed ? { kind: "canceled" }
        : status?.status === "CASCADE_RUN_STATUS_IDLE" ? { kind: "completed", ...words && { summary: words.slice(0, 8192) } }
          : { kind: "working", ...activityOf(last) && { activity: activityOf(last) } },
    }
  }

  private async read(data: string, parent: string, record: z.infer<typeof AgySubagentRecord>): Promise<NativeAgentObservation> {
    const child = record.conversationId
    const toolId = record.spawnStepIndex === undefined ? undefined : this.callOf(data, parent, record.spawnStepIndex)
    const status = summaryOf(this.summaries, child)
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

  /**
   * Hands on what a child's conversation spent since it was last read, its steps' calls counted as saved history
   * counts them (each once, by its first id); whether it added any. A database that hasn't changed isn't read again, and one
   * agy is writing is read on the next scan.
   */
  private async countSpend(data: string, child: string): Promise<boolean> {
    if (!this.input.spent || this.disposed) return false
    const path = join(data, "conversations", child + ".db")
    const stamp = await stampOf(path)
    const book = this.spend.get(child) ?? { counted: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
    if (!stamp || stamp === book.stamp) return false
    const seen = new Set<string>()
    const total: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
    let rows = 0
    try {
      for (const calls of agyConversationCalls(stores, path, false)) {
        for (const { ids, at, tokens } of calls) {
          if (ids[0] && seen.has(ids[0])) continue
          if (ids[0]) seen.add(ids[0])
          if (at !== undefined && at < this.since) continue
          for (const field of SPENT) total[field] = (total[field] ?? 0) + (tokens[field] ?? 0)
        }
        if (++rows % ROWS_PER_YIELD === 0) await new Promise<void>((resolve) => setImmediate(resolve))
        if (this.disposed) return false
      }
    } catch { return false }
    const added: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    for (const field of SPENT) {
      const more = Math.max(0, (total[field] ?? 0) - (book.counted[field] ?? 0))
      if (more) added[field] = more
      book.counted[field] = Math.max(total[field] ?? 0, book.counted[field] ?? 0)
    }
    this.spend.set(child, { ...book, stamp })
    if (!added.input && !added.output && !added.cacheRead && !added.cacheWrite) return false
    this.input.spent(added)
    return true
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

/**
 * A database's size and time with its write-ahead log's: what changes once agy writes to it. An empty log holds no
 * write: a read-only open leaves one behind, stamped as it opened, which would have every read find it changed.
 */
async function stampOf(path: string): Promise<string | undefined> {
  const [database, wal] = await Promise.all([stat(path).catch(() => undefined), stat(path + "-wal").catch(() => undefined)])
  return database && `${database.size}:${database.mtimeMs}:${wal?.size ?? 0}:${wal?.size ? wal.mtimeMs : 0}`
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
