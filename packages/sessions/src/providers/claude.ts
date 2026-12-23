import { sessionPathBelow } from "../linked-paths.js"
import { readPromptAttachments, legacyTextAttachment, type PromptAttachmentProjection } from "../prompt-attachments.js"
import {
  claudeCommandPrompt,
  claudeInterrupted,
} from "./claude-presentation.js"
import {
  claudeCompactSummary,
  claudeLocalCommand,
} from "./claude-events.js"
import {
  compactionEvent,
  event,
  messageEvent,
  modelChangedEvent,
  turnFailedEvent,
  type Compaction,
  type TranscriptEvent,
} from "../events.js"
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"
import { claudeAttachment, ClaudeProjection } from "../claude-projection.js"
import { CLAUDE_ATTACHMENT_TYPES, CLAUDE_RECORD_TYPES, CLAUDE_SYSTEM_SUBTYPES, claudeTaskMarker, claudeTaskReadsOutput, claudeTaskTurn, claudeTokens, ClaudeUsage, parseClaudeTaskNotification } from "../harnesses/claude.js"
import { claudeTaskOutput } from "./claude-task-output.js"
import { KeptOutputs, keptOutputsPath, type OutputOrigin } from "../kept-outputs.js"
import type { NativeStores } from "../read-only-sqlite.js"
import type { HarnessTokens } from "../harnesses/tokens.js"
import type { AttachmentContent } from "../content.js"
import { reduceLiveUpdates } from "../live-content.js"
import { liveEvent, liveToolEntry } from "../live-entries.js"
/**
 * Claude Code sessions.
 *
 * Native store: `~/.claude/projects/<cwd-slug>/<session-uuid>.jsonl`. Lines
 * are heterogeneous: `user` / `assistant` carry the conversation as
 * Anthropic-format messages; `summary`, `file-history-snapshot`, mode records
 * and hook records are bookkeeping. Tool use pairs an assistant `tool_use`
 * block with a later user-role `tool_result` block by id. Subagent traffic is
 * marked `isSidechain` and is skipped — a sidechain is the agent's internal
 * conversation, not the user's.
 */
import { homedir } from "node:os"
import { existsSync, realpathSync } from "node:fs"
import { claudeTranscriptRoots } from "./claude-location.js"
import { lstat, realpath, stat, rm } from "node:fs/promises"
import { titleFrom, type DecodedBlock, type Thread, type DecodedEntry, type ThreadRef, type ThreadTail, type UnreadRecord } from "../format.js"
import {
  createJsonlFollower,
  decodeFrom,
  decodeRecord,
  lineRecord,
  parseLine,
  readHead,
  readLines,
  walkFiles,
  type LinePlace,
  unparsedLine,
  type RecordTranslator,
  type FollowStart,
  type ResumePoint,
} from "../jsonl.js"
import { UNNAMED_TURN, type ProviderTurnCause } from "../provider-turn.js"
import type { SessionSettings } from "../settings.js"
import type { NativeFile, SessionProvider } from "./types.js"
import { filesUnder, type RecordRoot, type SessionRecords } from "../harness-records.js"
import { extraRoot } from "../record-roots.js"
import { fieldScan, type RecordWriterRule } from "../record-writers.js"
import type { ChildTranscript } from "../children.js"
import { ClaudeChildren, claudeChildPath } from "./claude-children.js"
import { basename, dirname, join } from "node:path"
import { followCurrentCwd } from "./current-cwd.js"
import type { Entry } from "../entries.js"
import { EntrySink, type TurnState } from "../entry-sink.js"
import { claudeFork } from "./claude-fork.js"
import { isJsonObject, isStringValue, numberValue, stringValue, type JsonObject, type JsonValue } from "../json-value.js"

const RECORD_TYPES = new Set(CLAUDE_RECORD_TYPES)
const SYSTEM_SUBTYPES = new Set(CLAUDE_SYSTEM_SUBTYPES)
const ATTACHMENT_TYPES = new Set(CLAUDE_ATTACHMENT_TYPES)

interface ClaudeTextContent {
  type: "text"
  text?: string
}

interface ClaudeToolResultContent {
  type: "tool_result"
  toolUseId: string
}

interface ClaudeOtherContent {
  type: "other"
}

/** The API answered on another model than the one asked (a refusal's fallback). */
interface ClaudeFallbackContent {
  type: "fallback"
  from?: string
  to?: string
}

type ClaudeContentBlock =
  | ClaudeTextContent
  | ClaudeToolResultContent
  | ClaudeFallbackContent
  | ClaudeOtherContent
  | { type: "attachment"; value: AttachmentContent }
type ClaudeContent = string | ClaudeContentBlock[]

interface SavedUsage extends HarnessTokens {
  speed?: string
}

interface ClaudeMessage {
  /** The API message; Claude Code writes each of its content blocks as its own line, all with this id. */
  id?: string
  role?: string
  model?: string
  content?: ClaudeContent
  usage?: SavedUsage
  /** `tool_use` while the turn waits on a call, `end_turn` once it answered. */
  stopReason?: string
}

interface ClaudeLine {
  effort?: string
  type: string
  /** A title Claude Code wrote for the session, rewritten as it evolves. */
  title?: string
  /** The name `/rename` gave the session. It outranks Claude Code's own. */
  customTitle?: string
  uuid?: string
  timestamp?: string
  sessionId?: string
  /** The session a `--fork-session` copy of this line came from. */
  forkedFrom?: string
  cwd?: string
  isSidechain: boolean
  isMeta: boolean
  isCompactSummary: boolean
  isAbortedMidStream: boolean
  message?: ClaudeMessage
  /** The message as saved, which `savedMessage` screens for the shared decoder. */
  saved?: JsonObject
  subtype?: string
  requestId?: string
  /** The `error` of a message Claude Code composed to report an API failure. */
  apiError?: string
  /** A `system` record's own fields. */
  system?: JsonObject
  /** An `attachment` record's attachment. */
  attachment?: JsonObject
  /** The record as saved. */
  record: JsonObject
  /** The message a rewind continues from, which an explicit `last-prompt` names. */
  rewoundTo?: string
}

/** The leaf an explicit `last-prompt` names to clear an earlier one: the conversation's newest message leads again. */
const NO_LEAF = "00000000-0000-0000-0000-000000000000"

type AssistantEntry = Extract<DecodedEntry, { kind: "assistant" }>
type UserEntry = Extract<DecodedEntry, { kind: "user" }>
type EventEntry = Extract<DecodedEntry, { kind: "event" }>
type ClaudeToolBlock = DecodedBlock & { type: "tool" }

type ClaudeTranslator = RecordTranslator

/**
 * What a transcript's translator knew before a line a decode can start again from (`TurnPoint.state`): a turn's
 * prompt, or a reply's first line once every call before it has its result. A Fin's transcript is one long turn, so
 * the second kind is what lets a decode of one continue from near its end. Besides what the translator goes on from
 * (`latest`, `started`, `running`, `opener`, `cwd`), what lines after it could still reach back to: the reply
 * entry then being written (`reply`), the API message its lines came under (`message`), and the requests a
 * fallback marker waits on (`fallbacks`). A line that reaches one asks for a whole read.
 */
const ClaudeTurnStateSchema = z.lazy(() => z.object({
  latest: z.string().optional(),
  started: z.boolean(),
  running: z.boolean(),
  opener: z.string().optional(),
  cwd: z.string().optional(),
  reply: z.string().optional(),
  message: z.string().optional(),
  fallbacks: z.array(z.string()).optional(),
}))

/**
 * Text a user line starts with when the harness, not the user, wrote it; and
 * `/compact`, which Mako sends without a prompt of its own and the
 * compaction's marker shows.
 */
const NOT_A_PROMPT =
  /^(?:<(?:command-name|command-message|local-command|system-reminder|task-notification)|Caveat: |\/compact(?:\s|$))/

/**
 * Claude Code writes a `<task-notification>` user line (origin
 * `task-notification`) when a background command, agent or monitor settles
 * or reports, and runs a turn on it when nothing else is queued. Its summary
 * is the turn's cause; an agent's report, a monitor's output, or the end of
 * a command's output while its file is still there is what opens under it.
 */
function taskNotification(text: string, outputs: KeptOutputs | undefined): (ProviderTurnCause & { from?: OutputOrigin }) | undefined {
  const notification = parseClaudeTaskNotification(text)
  if (!notification) return undefined
  if (!notification.summary) return UNNAMED_TURN
  const read = claudeTaskReadsOutput(notification) ? claudeTaskOutput(notification.outputFile, notification.taskId, outputs) : undefined
  const turn = claudeTaskTurn(notification, read?.output)
  return read && turn.body ? { ...turn, from: read.from } : turn
}

/** The label of what was said aloud on a voice call beside the session. */
const VOICE_CALL = "Voice call"
/** The line Claude Code puts above a voice call's words for the model, which isn't the call's own. */
const VOICE_CALL_HEADER = "[TALK FROM A VOICE CALL - NOT USER INPUT]"

/**
 * What was said on a voice call alongside the session, which the host that
 * ran it handed Claude Code as background: it starts no turn and is never the
 * person's prompt. Claude Code 2.1.326 keeps it as a `voice_call_talk` system
 * row (with `fold` when it came in while a turn ran) and unfolds that row
 * into a user line or a queued command with the same origin, the forms a
 * build may also have written. Undefined when `holder`'s origin isn't a
 * voice call, or it says nothing.
 */
function voiceCallNote(holder: JsonObject, text: string | undefined): string | undefined {
  const origin = holder["origin"]
  if (!isJsonObject(origin) || origin["kind"] !== "voice-call") return undefined
  const lines = (text ?? "").split("\n")
  const words = (lines[0]?.trim() === VOICE_CALL_HEADER ? lines.slice(1) : lines).join("\n").trim()
  return words || undefined
}

/** Claude's own words on a refusal, then the API's explanation when it gave one. */
function refusalText(record: JsonObject): string | undefined {
  return (
    [
      stringValue(record["content"]),
      stringValue(record["apiRefusalExplanation"]),
    ]
      .filter(Boolean)
      .join("\n\n") || undefined
  )
}

const SourceSchema = z.lazy(() => z.object({ type: z.string(), media_type: z.string().optional(), data: z.string().optional(), url: z.string().optional(), text: z.string().optional() }))
const AttachmentBlockSchema = z.lazy(() => z.object({ type: z.enum(["image", "document"]), title: z.string().nullish(), source: SourceSchema }))
const TextBlockSchema = z.lazy(() => z.object({ type: z.literal("text"), text: z.string() }))
const Dropped = z.unknown().transform(() => null)
const ToolResultBlockSchema = z.lazy(() => z.object({
  type: z.literal("tool_result"),
  tool_use_id: z.string(),
  is_error: z.boolean().optional(),
  content: z.union([
    z.string(),
    z.array(z.union([TextBlockSchema, AttachmentBlockSchema, Dropped])).transform((parts) => parts.filter((part) => part !== null)),
  ]).optional(),
}))
/**
 * The blocks history reads of each role, with every field it reads of each:
 * the reply's for `ClaudeProjection`, and the person's, whose tool results
 * it decodes into their calls.
 */
const READ_BLOCKS = {
  assistant: {
    text: TextBlockSchema,
    thinking: z.object({ type: z.literal("thinking"), thinking: z.string() }),
    tool_use: z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string().transform((name) => name.trim() || "tool"), input: z.unknown() }),
  },
  user: { text: TextBlockSchema, image: AttachmentBlockSchema, document: AttachmentBlockSchema, tool_result: ToolResultBlockSchema },
} satisfies Record<"assistant" | "user", Record<string, z.ZodType>>
/** Blocks history leaves out: thinking the API sent encrypted, and Claude Code's `fallback`, which a marker draws. */
const LEFT_OUT_BLOCKS = new Set(["redacted_thinking", "fallback"])

interface ScreenedBlocks {
  /** The blocks history reads, as their screen left them. */
  read: { type: string; block: unknown }[]
  unread: { kind: string; reason: UnreadRecord["reason"]; block: JsonValue }[]
}

/** A message's content, each block read by its type's screen, left out, or kept as unread. */
function screenedBlocks(role: "assistant" | "user", content: JsonValue | undefined): ScreenedBlocks | undefined {
  if (!Array.isArray(content)) return undefined
  const screens: Record<string, z.ZodType> = READ_BLOCKS[role]
  const screened: ScreenedBlocks = { read: [], unread: [] }
  for (const block of content) {
    const type = isJsonObject(block) ? stringValue(block["type"]) : undefined
    if (type !== undefined && LEFT_OUT_BLOCKS.has(type)) continue
    const screen = type !== undefined && Object.hasOwn(screens, type) ? screens[type] : undefined
    const parsed = screen?.safeParse(block)
    if (type !== undefined && parsed?.success) screened.read.push({ type, block: parsed.data })
    else screened.unread.push({ kind: `${role} ${type ?? "(no type)"}`, reason: screen ? "unreadable" : "unknown", block })
  }
  return screened
}

/**
 * A transcript line as the SDK message it saved, for the decoder the live
 * session runs: Claude Code writes the SDK's assistant and user messages
 * to its transcript, one content block a line.
 */
function savedMessage(line: ClaudeLine, content: ScreenedBlocks | undefined): SDKMessage | undefined {
  const saved = line.saved
  if (!saved || !line.uuid || !content) return undefined
  const base = { uuid: line.uuid, session_id: line.sessionId ?? "", parent_tool_use_id: null }
  if (line.type === "assistant") {
    const message = { ...base, type: "assistant", message: { id: stringValue(saved["id"]) ?? line.uuid, model: stringValue(saved["model"]) ?? "", content: content.read.map((read) => read.block) }, ...line.apiError !== undefined && { error: line.apiError } }
    // SAFETY: the screen kept every field `ClaudeProjection` reads of an assistant message, and only blocks it decodes.
    return message as SDKMessage
  }
  const results = content.read.flatMap((read) => read.type === "tool_result" ? [read.block] : [])
  // The call's structured result, which states the exact change an edit or a command made.
  const result = line.record["toolUseResult"]
  const meta = line.record["mcpMeta"]
  const message = { ...base, type: "user", message: { role: "user", content: results }, ...result !== undefined && { tool_use_result: result }, ...meta !== undefined && { mcp_meta: meta } }
  // SAFETY: the screen kept every field `ClaudeProjection` reads of a user message, and only its tool results; their structured result and MCP `_meta` are read as unknown.
  return message as SDKMessage
}

function parseContentBlock(value: JsonValue): ClaudeContentBlock {
  if (!isJsonObject(value)) return { type: "other" }
  switch (stringValue(value["type"])) {
    case "image":
    case "document": {
      const block = AttachmentBlockSchema.safeParse(value)
      return block.success ? { type: "attachment", value: claudeAttachment(block.data) } : { type: "other" }
    }
    case "text":
      return { type: "text", text: stringValue(value["text"]) }
    case "tool_result":
      return { type: "tool_result", toolUseId: stringValue(value["tool_use_id"]) ?? "" }
    case "fallback":
      return {
        type: "fallback",
        from: modelName(value["from"]),
        to: modelName(value["to"]),
      }
    default:
      return { type: "other" }
  }
}

function modelName(value: JsonValue | undefined): string | undefined {
  return isJsonObject(value) ? stringValue(value["model"]) : undefined
}

function parseContent(
  value: JsonValue | undefined
): ClaudeContent | undefined {
  if (isStringValue(value)) return value
  if (!Array.isArray(value)) return undefined
  return value.map(parseContentBlock)
}

function parseUsage(
  value: JsonValue | undefined
): SavedUsage | undefined {
  if (!isJsonObject(value)) return undefined
  const usage = ClaudeUsage.parse(value)
  return usage.speed ? { speed: usage.speed, ...claudeTokens(usage) } : claudeTokens(usage)
}

function parseMessage(
  value: JsonValue | undefined
): ClaudeMessage | undefined {
  if (!isJsonObject(value)) return undefined
  return {
    id: stringValue(value["id"]),
    role: stringValue(value["role"]),
    model: stringValue(value["model"]),
    content: parseContent(value["content"]),
    usage: parseUsage(value["usage"]),
    stopReason: stringValue(value["stop_reason"]),
  }
}

function parseClaudeLine(raw: string): ClaudeLine | null {
  const root = parseLine(raw)
  if (!root) return null
  const type = stringValue(root["type"])
  if (!type) return null
  return {
    type,
    record: root,
    title: stringValue(root["aiTitle"]) ?? stringValue(root["summary"]),
    customTitle:
      type === "custom-title" ? stringValue(root["customTitle"]) : undefined,
    effort: stringValue(root["effort"]),
    uuid: stringValue(root["uuid"]),
    timestamp: stringValue(root["timestamp"]),
    sessionId: stringValue(root["sessionId"]),
    forkedFrom: forkedFromSession(root["forkedFrom"]),
    cwd: stringValue(root["cwd"]),
    isSidechain: root["isSidechain"] === true,
    isMeta: root["isMeta"] === true,
    isCompactSummary: root["isCompactSummary"] === true,
    isAbortedMidStream: root["isAbortedMidStream"] === true,
    message: parseMessage(root["message"]),
    saved: isJsonObject(root["message"]) ? root["message"] : undefined,
    subtype: stringValue(root["subtype"]),
    requestId: stringValue(root["requestId"]),
    apiError:
      root["isApiErrorMessage"] === true
        ? (stringValue(root["error"]) ?? "unknown")
        : undefined,
    system: type === "system" ? root : undefined,
    attachment:
      type === "attachment" && isJsonObject(root["attachment"])
        ? root["attachment"]
        : undefined,
    rewoundTo: type === "last-prompt" && root["explicit"] === true ? leafOf(root["leafUuid"]) : undefined,
  }
}

function leafOf(value: JsonValue | undefined): string | undefined {
  const leaf = stringValue(value)
  return leaf && leaf !== NO_LEAF ? leaf : undefined
}

function forkedFromSession(
  value: JsonValue | undefined
): string | undefined {
  return isJsonObject(value) ? stringValue(value["sessionId"]) : undefined
}

function plainText(content: ClaudeContent | undefined): string {
  if (!Array.isArray(content)) return content ?? ""
  return content
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("")
}

/** Native user parts keep staged files separate from authored text and tool results. */
function userContent(content: ClaudeContent | undefined): PromptAttachmentProjection {
  if (!Array.isArray(content)) return readPromptAttachments(content ?? "")
  const texts: string[] = []
  const attachments = attachmentParts(content)
  let seenText = false
  for (const part of content) {
    if (part.type !== "text") continue
    const text = part.text ?? ""
    const legacy = seenText ? legacyTextAttachment(text) : undefined
    seenText = true
    if (legacy) { attachments.push(legacy); continue }
    const projected = readPromptAttachments(text)
    texts.push(projected.text)
    attachments.push(...projected.attachments)
  }
  return { text: texts.join(""), attachments }
}

export class ClaudeProvider implements SessionProvider {
  /** Where its records state the build that wrote them. */
  readonly recordWriter = CLAUDE_WRITER
  harness = "claude" as const
  displayName = "Claude Code"
  /** How a session is written again as its own fork (`claude-fork.ts`). */
  readonly fork = claudeFork
  /**
   * Claude Code touches a session file for reasons that are not a
   * conversation: a `last-prompt` bookkeeping line when the CLI exits, a
   * `cost-state` line, an `ai-title` rewrite. The file's mtime is therefore
   * not when the thread was last used; its newest message is.
   */
  activityFromContent = true
  /** 2: rows carry `currentCwd` (EnterWorktree, or the shell changing folder), one folder's two spellings counted as one. */
  peekVersion = 2
  private home: string
  private extraRoots: { at: number; root: string; value: string[] } | null = null
  private readonly stores: NativeStores | undefined
  /** What background commands printed, kept for when Claude Code's output files are gone; opened on first use. */
  private keptOutputs: KeptOutputs | undefined
  private readonly childLinks = new ClaudeChildren()

  private readonly keptPath: string

  /** `stores` is the host's; a strict one reads kept outputs without writing any. */
  constructor(home = homedir(), stores?: NativeStores, kept = keptOutputsPath(home)) {
    this.home = home
    this.stores = stores
    this.keptPath = kept
  }

  private outputs(): KeptOutputs {
    return (this.keptOutputs ??= new KeptOutputs(this.keptPath, this.stores))
  }

  /**
   * `claudeTranscriptRoots`, each folder once. Cached briefly: roots() is
   * called on every watch and scan setup, and the declared ones are read
   * from a file.
   */
  roots(): string[] {
    if (this.extraRoots && Date.now() - this.extraRoots.at < 60_000) {
      return [this.extraRoots.root, ...this.extraRoots.value]
    }
    const [root, ...declared] = claudeTranscriptRoots(this.home)
    const extras: string[] = []
    // Identity is the *real* path: account homes symlink their projects dir
    // straight back at ~/.claude/projects, and scanning the same store
    // through several names lists every session several times.
    const seen = new Set<string>()
    const realOf = (dir: string): string => {
      try {
        return realpathSync(dir)
      } catch {
        return dir
      }
    }
    if (existsSync(root)) seen.add(realOf(root))
    for (const dir of declared) {
      if (!existsSync(dir)) continue
      const real = realOf(dir)
      if (seen.has(real)) continue
      seen.add(real)
      extras.push(real)
    }
    this.extraRoots = { at: Date.now(), root, value: extras }
    return [root, ...extras]
  }

  async discover(): Promise<NativeFile[]> {
    const paths = (
      await Promise.all(
        this.roots().map((root) =>
          walkFiles(root, (name) => name.endsWith(".jsonl"), 2)
        )
      )
    ).flat()
    const files = await Promise.all(
      paths.map(async (path) => {
        try {
          const info = await stat(path)
          return { path, bytes: info.size, mtimeMs: info.mtimeMs }
        } catch {
          return null
        }
      })
    )
    return files.filter((file): file is NativeFile => file !== null)
  }

  async peek(file: NativeFile): Promise<ThreadRef | null> {
    // A subagent's transcript is read through its parent (`children`), never
    // listed: its lines carry the parent's `sessionId`, so peeked as a session
    // it named the parent and a write to it re-bound the parent's conversation.
    if (claudeChildPath(file.path, this.roots())) return null
    const head = await readHead(file.path, 262_144)
    const ref: ThreadRef = {
      harness: this.harness,
      nativeId: "",
      path: file.path,
      updatedAt: new Date(file.mtimeMs).toISOString(),
      bytes: file.bytes,
    }
    let spoke = false
    const named: TitleSource = { written: false, renamed: false }
    for (const raw of head.split("\n")) {
      const line = parseClaudeLine(raw)
      if (!line) continue
      fillClaudeRef(ref, line, named)
      spoke ||= line.type === "user" || line.type === "assistant"
      if (ref.nativeId && ref.model) break
    }
    ref.settings = {}
    let lastMessageAt: string | undefined
    await readLines(
      file.path,
      Math.max(0, file.bytes - 2 * 1024 * 1024),
      (raw) => {
        const line = parseClaudeLine(raw)
        if (line) fillClaudeRef(ref, line, named)
        spoke ||= line?.type === "user" || line?.type === "assistant"
        lastMessageAt = newerMessageTimestamp(lastMessageAt, line)
        const model = line ? sessionModel(line) : undefined
        if (line && model) {
          ref.model = model
          const options: NonNullable<SessionSettings["options"]> = {}
          if (line.effort) options.effort = line.effort
          if (line.message?.usage?.speed === "standard") options.fast = false
          if (line.message?.usage?.speed === "fast") options.fast = true
          ref.settings = { model, options }
        }
      }
    )
    // The tail is where the newest messages are; a file whose tail holds no
    // message at all keeps the file's own time rather than claiming none.
    if (lastMessageAt !== undefined) ref.updatedAt = lastMessageAt
    // A session file with no session id yet is a placeholder, not a session.
    // So is one holding only the records Claude Code writes before the first
    // message (queued prompts, worktree state): it hasn't said where it runs,
    // and listed now it would file under no project until its next write.
    return ref.nativeId && (ref.cwd || spoke) ? ref : null
  }

  /** Its account roots are read again: a restore may have made one (`SessionProvider.storeWritten`). */
  storeWritten(): void {
    this.extraRoots = null
  }

  /** Its subagents, from the transcripts beside it and the calls that started them. */
  async children(path: string): Promise<ChildTranscript[] | null> {
    if (!path.endsWith(".jsonl") || claudeChildPath(path, this.roots()) || !this.roots().some((root) => sessionPathBelow(root, path))) return null
    return this.childLinks.list(path)
  }

  /**
   * The transcript, the folder beside it (subagent transcripts, tool results
   * too large to inline), and what Claude Code keeps under the session's id
   * in its config folder: the file snapshots its rewind restores, and todo
   * lists.
   */
  /**
   * `claude`: the first of Claude Code's account roots, its config folder. A session captured under another account's
   * root (`claude@…`) is read back into this one: the account a machine signs in as is its own.
   */
  recordRoots(): RecordRoot[] {
    const root = this.roots()[0]
    if (!root) return []
    return [{ name: "claude", path: basename(root) === "projects" ? dirname(root) : root }]
  }

  private async transcript(path: string) {
    if (!path.endsWith(".jsonl")) return null
    const id = basename(path, ".jsonl")
    if (!id || id === "." || id === "..") return null
    const root = this.roots().find(candidate => sessionPathBelow(candidate, path))
    if (!root) return null
    // Account roots can be links. A nested link cannot claim another store's transcripts.
    const [home, parent] = await Promise.all([root, dirname(path)].map(folder => realpath(folder).catch(() => null)))
    if (!home || !parent || (home !== parent && !sessionPathBelow(home, parent))) return null
    return { root, id }
  }

  async records(path: string): Promise<SessionRecords | null> {
    const transcript = await this.transcript(path)
    if (!transcript || !(await lstat(path).catch(() => null))?.isFile()) return null
    const { id, root } = transcript
    const files = [path, ...await filesUnder(path.slice(0, -".jsonl".length))]
    const config = basename(root) === "projects" ? dirname(root) : root
    if (config !== root) {
      files.push(...await filesUnder(join(config, "file-history", id)))
      files.push(...(await filesUnder(join(config, "todos"))).filter((file) => basename(file).startsWith(`${id}-`)))
    }
    const roots = [root === this.roots()[0] ? { name: "claude", path: config } : extraRoot("claude", config)]
    const children = files.filter((file) => claudeChildPath(file, this.roots())?.parentPath === path)
    return { roots, files, databases: [], writer: CLAUDE_WRITER, children }
  }

  /** Remove a session file; Claude Code keeps no index that names it. */
  async remove(path: string): Promise<boolean> {
    const transcript = await this.transcript(path)
    if (!transcript) return false
    await rm(path, { force: true })
    // The folder beside it named for the session is the session's own: its subagents' transcripts and the tool
    // results Claude Code kept out of the transcript. Left behind, nothing lists or removes them.
    await rm(join(dirname(path), transcript.id), { recursive: true, force: true })
    return true
  }

  /**
   * Claude Code appends its own `ai-title` (once `summary`) line after the
   * conversation has moved on. Only the appended bytes can carry a new one,
   * and a later settings line there moves the row's model with it. The row's
   * time moves only when those bytes hold a message; an exit-time
   * `last-prompt` or `cost-state` record leaves it where it was.
   */
  async refine(ref: ThreadRef, fromByte: number): Promise<ThreadRef> {
    const next: ThreadRef = { ...ref }
    let lastMessageAt: string | undefined
    let named = false
    let written: string | undefined
    await readLines(ref.path, fromByte, (raw) => {
      const line = parseClaudeLine(raw)
      if (!line || line.isSidechain) return
      lastMessageAt = newerMessageTimestamp(lastMessageAt, line)
      if (line.customTitle?.trim()) {
        next.title = titleFrom(line.customTitle) ?? next.title
        named = true
      } else if (
        line.title?.trim() &&
        (line.type === "ai-title" || line.type === "summary")
      ) {
        written = line.title
      }
      const model = sessionModel(line)
      if (model) next.model = model
      followCurrentCwd(next, line.cwd)
    })
    // Claude Code writes the `/rename` name again just before each title of
    // its own, so a renamed session's is in the bytes right before this one.
    if (written && !named && !(await renamedBefore(ref.path, fromByte)))
      next.title = titleFrom(written) ?? next.title
    if (lastMessageAt !== undefined && lastMessageAt > (next.updatedAt ?? ""))
      next.updatedAt = lastMessageAt
    return next
  }

  async read(path: string): Promise<Thread | null> {
    const file = await stat(path).catch(() => null)
    if (!file) return null
    const child = claudeChildPath(path, this.roots())
    const ref = child
      ? await this.childLinks.ref(path, child)
      : await this.peek({
          path,
          bytes: file.size,
          mtimeMs: file.mtimeMs,
        })
    if (!ref) return null
    const decode = await decodeRecord([{ path }], translator(this.outputs(), Boolean(child)))
    const thread: Thread = { ref, checkpoint: decode.checkpoint, entries: decode.entries }
    if (decode.unread) thread.unread = decode.unread
    if (decode.resume) thread.resume = decode.resume
    return thread
  }

  async readFrom(path: string, from: ResumePoint, after: string | undefined): Promise<ThreadTail | null> {
    const file = await stat(path).catch(() => null)
    if (!file) return null
    const child = claudeChildPath(path, this.roots())
    const ref = child ? await this.childLinks.ref(path, child) : await this.peek({ path, bytes: file.size, mtimeMs: file.mtimeMs })
    const decode = ref && (await decodeFrom(path, from, translator(this.outputs(), Boolean(child), after, from.state)))
    return decode && { ref, ...decode }
  }

  createFollower(path: string, fromByte: number, start?: FollowStart) {
    const child = Boolean(claudeChildPath(path, this.roots()))
    return createJsonlFollower(path, fromByte, (after, state) => translator(this.outputs(), child, after, state), undefined, start)
  }

  async tail(
    path: string,
    fromByte: number
  ): Promise<{ entries: Entry[]; nextByte: number }> {
    const into = translator(this.outputs(), Boolean(claudeChildPath(path, this.roots())))
    const nextByte = await readLines(path, fromByte, into.push)
    return { entries: into.done(), nextByte }
  }
}

/**
 * `sidechain` reads a subagent's own transcript, whose every line is marked
 * so. One begun at a `ResumePoint` takes the id of the entry before it
 * (`after`) and what the translator knew there (`state`).
 */
function translator(outputs: KeptOutputs | undefined, sidechain = false, after?: string, state?: TurnState): ClaudeTranslator {
  const sink = new EntrySink(after)
  const carried = state === undefined ? undefined : ClaudeTurnStateSchema.safeParse(state).data
  /**
   * The reply being written where this decode began, which a line after it can still add to: it stands for that
   * entry, held by the decode before, so a line that would add to it asks for a whole read instead.
   */
  const inherited: AssistantEntry | null = carried?.reply === undefined ? null : { kind: "assistant", id: carried.reply, blocks: [] }
  let assistant: AssistantEntry | null = inherited
  const projection = new ClaudeProjection()
  projection.at(carried?.cwd)
  /** Calls waiting on their result: the decoded call, and the saved block and entry its result completes. */
  const tools = new Map<string, { live: Extract<Entry, { type: "tool" }>; block: ClaudeToolBlock; entry: AssistantEntry }>()
  let started = carried?.started ?? false
  let needsReset = state !== undefined && !carried
  /** What the line being read found, for a turn it begins. */
  let startedBefore = started
  let runningBefore = false
  let latestBefore: string | undefined
  let openerBefore: string | undefined
  /** The prompt that opened the running turn; a prompt Claude folds into the turn steers it. */
  let opener: string | undefined = carried?.opener
  /** The API message the latest reply line came under: its lines share a usage reading and number their blocks. */
  let replied: string | undefined = carried?.message
  /**
   * Claude's last reply asked for a tool, so its turn runs on: Claude Code
   * 2.1.283 saves a message steered in then as a plain prompt after the
   * call's result, where a prompt after an answered turn opens the next.
   */
  let running = carried?.running ?? false
  /** The latest boundary's marker, which the summary written after it completes. */
  let compaction: { entry: EventEntry; kept: Compaction } | null = null
  /** The latest terminal slash command's marker, which the output written after it completes. */
  let command: { entry: EventEntry; name: string } | null = null
  /** Fallback markers by API request: the reply's `fallback` block and Claude's notice after it are one change. */
  const fallbacks = new Map<string, EventEntry>()
  /** Requests whose fallback marker the decode before this one began holds. */
  const heldFallbacks = new Set(carried?.fallbacks)
  /**
   * The entry carrying each API call's usage. Every line of a reply repeats
   * it, the later ones with more output streamed, so one entry holds the
   * latest reading and the call counts once. The holder moves to the newest
   * line that drew something: a line of only empty thinking draws no entry
   * to carry it, and the reading closes the call where its output ends.
   */
  const spent = new Map<string, AssistantEntry>()
  /** The newest message read, and where the entries after each message began: what a rewind to it cuts back to. */
  let latest: string | undefined = carried?.latest
  const followedAt = new Map<string, number>()

  /** The line being read begins where a decode can start again, knowing what the translator knew before it. */
  const resumable = (): void => {
    const waiting = [...heldFallbacks, ...fallbacks.keys()]
    sink.turn({
      ...latestBefore !== undefined && { latest: latestBefore },
      started: startedBefore,
      running: runningBefore,
      ...openerBefore !== undefined && { opener: openerBefore },
      ...projection.folder !== undefined && { cwd: projection.folder },
      ...assistant?.id !== undefined && { reply: assistant.id },
      ...replied !== undefined && { message: replied },
      ...waiting.length > 0 && { fallbacks: waiting },
    })
  }

  const mark = (
    marker: TranscriptEvent,
    at: string | undefined,
    id?: string
  ): EventEntry => {
    const entry: EventEntry = { kind: "event", at, ...marker }
    if (id) {
      entry.id = id
      entry.source = { harness: "claude", record: id }
    }
    sink.push(entry)
    assistant = null
    return entry
  }
  const conversing = (): void => {
    compaction = null
    command = null
  }

  const system = (line: ClaudeLine, record: JsonObject): void => {
    switch (line.subtype) {
      case "compact_boundary": {
        const metadata = isJsonObject(record["compactMetadata"])
          ? record["compactMetadata"]
          : {}
        const trigger = metadata["trigger"]
        const kept: Compaction = {
          trigger:
            trigger === "auto"
              ? "automatic"
              : trigger === "manual"
                ? "manual"
                : undefined,
          tokensBefore: numberValue(metadata["preTokens"]),
          tokensAfter: numberValue(metadata["postTokens"]),
          durationMs: numberValue(metadata["durationMs"]),
        }
        compaction = {
          entry: mark(compactionEvent(kept), line.timestamp, line.uuid),
          kept,
        }
        return
      }
      case "model_refusal_fallback": {
        const from = stringValue(record["originalModel"])
        const to = stringValue(record["fallbackModel"])
        if (!from || !to) {
          sink.unread(`system ${line.subtype}`, "unreadable", record)
          return
        }
        const marker = modelChangedEvent(
          from,
          to,
          record["scope"] === "local"
            ? "for one reply after a refusal"
            : "after a refusal",
          refusalText(record)
        )
        const earlier = line.requestId
          ? fallbacks.get(line.requestId)
          : undefined
        if (!earlier && line.requestId && heldFallbacks.has(line.requestId)) needsReset = true
        if (earlier) {
          Object.assign(earlier, marker)
          sink.edited(earlier)
        } else mark(marker, line.timestamp, line.uuid)
        return
      }
      case "model_refusal_no_fallback":
        mark(
          turnFailedEvent(
            `${stringValue(record["originalModel"]) ?? "The model"} declined the request`,
            refusalText(record)
          ),
          line.timestamp,
          line.uuid
        )
        return
      case "voice_call_talk": {
        const note = voiceCallNote(record, stringValue(record["content"]))
        if (note === undefined) sink.unread(`system ${line.subtype}`, "unreadable", record)
        else mark(messageEvent(VOICE_CALL, note), line.timestamp, line.uuid)
        return
      }
      case "local_command": {
        const local = claudeLocalCommand(stringValue(record["content"]) ?? "")
        if (local.kind === "command") {
          command = {
            entry: mark(
              event("Notice", local.command),
              line.timestamp,
              line.uuid
            ),
            name: local.command,
          }
          return
        }
        if (!local.output) return
        const printed = messageEvent(
          "Notice",
          command ? `${command.name} · ${local.output}` : local.output
        )
        const marker: TranscriptEvent = local.failed
          ? { ...printed, tone: "warning" }
          : printed
        if (command) {
          Object.assign(command.entry, marker)
          sink.edited(command.entry)
        } else mark(marker, line.timestamp, line.uuid)
        command = null
        return
      }
    }
    if (!SYSTEM_SUBTYPES.has(line.subtype ?? "")) sink.unread(`system ${line.subtype ?? "(no subtype)"}`, "unknown", record)
  }

  /** A prompt or background result Claude took in while a turn ran, recorded only as a queued command. */
  const queued = (line: ClaudeLine, attachment: JsonObject): void => {
    const type = stringValue(attachment["type"])
    if (type !== "queued_command") {
      if (!ATTACHMENT_TYPES.has(type ?? "")) sink.unread(`attachment ${type ?? "(no type)"}`, "unknown", line.record)
      return
    }
    const prompt = parseContent(attachment["prompt"])
    const spoken = voiceCallNote(attachment, plainText(prompt))
    if (spoken !== undefined) {
      mark(messageEvent(VOICE_CALL, spoken), line.timestamp, line.uuid)
      return
    }
    const projected = userContent(prompt)
    const text = claudeCommandPrompt(projected.text)
    const notification = taskNotification(text, outputs)
    if (notification) {
      const entry = mark(claudeTaskMarker(notification), line.timestamp, line.uuid)
      if (notification.from && entry.source) entry.source.body = notification.from
      return
    }
    if (attachment["commandMode"] !== "prompt") return
    const attachments = projected.attachments
    if (
      (!text.trim() && !attachments.length) ||
      NOT_A_PROMPT.test(text.trimStart())
    )
      return
    const entry: UserEntry = {
      kind: "user",
      id: line.uuid,
      at: line.timestamp,
      text,
      attachments,
    }
    if (opener) entry.steeringFor = opener
    conversing()
    assistant = null
    sink.push(entry)
  }

  const unread = (screened: ScreenedBlocks | undefined): ScreenedBlocks | undefined => {
    for (const { kind, reason, block } of screened?.unread ?? []) sink.unread(kind, reason, block)
    return screened
  }

  /**
   * A rewind leaves the abandoned turns in the file and appends an explicit
   * `last-prompt` naming the message the conversation continues from; the
   * next turns hang off it. What followed that message is dropped, as Claude
   * Code no longer shows or sends it. A message from before this read began
   * can't be cut back to here, so the whole record is read again.
   */
  const rewind = (leaf: string): void => {
    if (leaf === latest) return
    const at = followedAt.get(leaf)
    if (at === undefined) {
      needsReset = true
      return
    }
    sink.rewind(at)
    latest = leaf
    assistant = null
    opener = undefined
    running = false
    tools.clear()
    conversing()
  }

  const push = (raw: string, place?: LinePlace): void => {
    sink.reading(lineRecord(place))
    startedBefore = started
    runningBefore = running
    latestBefore = latest
    openerBefore = opener
    const line = parseClaudeLine(raw)
    if (!line) {
      const record = parseLine(raw)
      if (record) sink.unread("record (no type)", "unreadable", record)
      else {
        const sample = unparsedLine(raw, place)
        if (sample !== undefined) sink.unread("line", "unreadable", sample)
      }
      return
    }
    if (line.isSidechain !== sidechain) return
    if (!RECORD_TYPES.has(line.type)) {
      sink.unread(`record ${line.type}`, "unknown", line.record)
      return
    }

    // Session-level records: a title Claude Code wrote, and its bookkeeping.
    if (line.type === "last-prompt") {
      if (line.rewoundTo) rewind(line.rewoundTo)
      return
    }
    if (line.type === "summary" || line.type === "ai-title") return

    if (line.uuid) {
      if (latest !== undefined) followedAt.set(latest, sink.position)
      latest = line.uuid
    }
    if (line.system) return system(line, line.system)
    if (line.attachment) return queued(line, line.attachment)

    if (line.type === "user") {
      const screened = unread(screenedBlocks("user", line.saved?.["content"]))
      const content = line.message?.content
      // Tool results ride user-role messages; attach them to their calls
      // rather than showing them as turns the user took.
      if (Array.isArray(content)) {
        let results = 0
        for (const part of content) {
          if (part.type !== "tool_result") continue
          results++
          if (part.toolUseId && !tools.has(part.toolUseId)) needsReset = true
        }
        const saved = results ? savedMessage(line, screened) : undefined
        projection.at(line.cwd)
        for (const update of saved ? projection.project(saved) : []) {
          const call = update.kind === "tool-update" ? tools.get(update.id) : undefined
          if (!call) continue
          const [live] = reduceLiveUpdates([call.live], [update])
          if (live?.type === "tool") Object.assign(call.block, liveToolEntry(live))
          tools.delete(call.live.id)
          sink.edited(call.entry)
        }
        if (results === content.length) return
      }
      if (line.isCompactSummary) {
        const summary = claudeCompactSummary(plainText(content))
        if (compaction) {
          Object.assign(
            compaction.entry,
            compactionEvent({ ...compaction.kept, summary })
          )
          sink.edited(compaction.entry)
        } else mark(compactionEvent({ summary }), line.timestamp, line.uuid)
        compaction = null
        return
      }
      const spoken = voiceCallNote(line.record, plainText(content))
      if (spoken !== undefined) {
        mark(messageEvent(VOICE_CALL, spoken), line.timestamp, line.uuid)
        return
      }
      if (line.isMeta) return
      const projected = userContent(content)
      const text = claudeCommandPrompt(projected.text)
      if (claudeInterrupted(text)) {
        mark({ label: "Interrupted" }, line.timestamp, line.uuid)
        running = false
        return
      }
      const notification = taskNotification(text, outputs)
      if (notification) {
        assistant = null
        started = true
        opener = undefined
        sink.push({
          kind: "event",
          id: line.uuid,
          ...line.uuid && { source: { harness: "claude", record: line.uuid, ...notification.from && { body: notification.from } } },
          at: line.timestamp,
          label: notification.reason,
          ...notification.cause && { cause: notification.cause },
          ...notification.body && { body: notification.body },
          opensTurn: true,
        })
        return
      }
      const attachments = projected.attachments
      if (
        (!text.trim() && !attachments.length) ||
        NOT_A_PROMPT.test(text.trimStart())
      )
        return
      assistant = null
      started = true
      conversing()
      if (running && opener) {
        sink.push({ kind: "user", id: line.uuid, at: line.timestamp, steeringFor: opener, text, attachments })
        return
      }
      opener = line.uuid
      fallbacks.clear()
      heldFallbacks.clear()
      resumable()
      sink.push({
        kind: "user",
        id: line.uuid,
        at: line.timestamp,
        text,
        attachments,
      })
      return
    }

    if (line.type !== "assistant") return
    const message = line.message
    const reply = message?.id
    // A new API message once every call before it has its result: nothing written before this line changes after it.
    if (started && line.uuid && reply !== undefined && reply !== replied && !tools.size && !compaction && !command) resumable()
    // A line of the API message the decode before this one was in when it began: its blocks and usage are that message's.
    if (reply !== undefined && reply === carried?.message) needsReset = true
    if (reply !== undefined) replied = reply
    if (!started) needsReset = true
    started = true
    if (line.isAbortedMidStream || line.apiError !== undefined) running = false
    else if (message?.stopReason) running = message.stopReason === "tool_use"
    const saved = savedMessage(line, unread(screenedBlocks("assistant", line.saved?.["content"])))
    if (!message || !Array.isArray(message.content) || !saved) {
      if (line.isAbortedMidStream) {
        mark({ label: "Interrupted" }, line.timestamp, line.uuid)
      }
      return
    }
    projection.at(line.cwd)
    const blocks = reduceLiveUpdates([], projection.project(saved))
    const failure = blocks.find((block) => block.type === "event")
    if (failure) {
      mark(liveEvent(failure), line.timestamp, line.uuid)
      return
    }
    for (const part of message.content) {
      if (part.type !== "fallback" || !part.from || !part.to) continue
      const entry = mark(modelChangedEvent(part.from, part.to), line.timestamp)
      if (line.requestId) fallbacks.set(line.requestId, entry)
    }
    // Claude Code's filler for a turn with nothing to answer decodes to nothing, as do fallback-only lines.
    if (!blocks.length) return
    if (!assistant || (line.uuid && assistant.id !== line.uuid)) {
      conversing()
      assistant = {
        id: line.uuid,
        kind: "assistant",
        at: line.timestamp,
        model: message.model,
        blocks: [],
      }
      sink.push(assistant)
    } else if (assistant === inherited) needsReset = true
    else sink.edited(assistant)
    const turn: AssistantEntry = assistant
    for (const block of blocks) {
      switch (block.type) {
        case "text":
        case "thinking":
          if (block.text) turn.blocks.push({ type: block.type, text: block.text, ...block.id && { id: block.id } })
          break
        case "attachment":
          turn.blocks.push(block.attachment)
          break
        case "proposed-plan":
          turn.blocks.push({ type: block.type, id: block.id, text: block.text, status: block.status, ...block.truncated && { truncated: true } })
          break
        case "tool": {
          const saved = liveToolEntry(block)
          tools.set(block.id, { live: block, block: saved, entry: turn })
          turn.blocks.push(saved)
          break
        }
      }
    }
    if (message.usage) {
      const { speed: _speed, ...usage } = message.usage
      const call = message.id && `${message.id}:${line.requestId ?? ""}`
      const owner = call ? spent.get(call) : undefined
      if (call && owner && owner !== turn && turn.blocks.length) {
        delete owner.usage
        sink.edited(owner)
        turn.usage = usage
        spent.set(call, turn)
      } else if (owner) {
        owner.usage = usage
        if (owner !== turn) sink.edited(owner)
      } else {
        turn.usage = usage
        if (call) spent.set(call, turn)
      }
    }
    if (line.isAbortedMidStream) {
      mark({ label: "Interrupted" }, line.timestamp, line.uuid)
      tools.clear()
    }
  }

  return {
    push,
    snapshot: () => sink.snapshot(),
    done: () => sink.snapshot(),
    unread: () => sink.unreadRecords,
    get needsReset() {
      return needsReset
    },
    get unchanged() {
      return sink.unchanged
    },
    get resume() {
      return sink.resume
    },
  }
}

function attachmentParts(
  content: ClaudeContent | undefined
): AttachmentContent[] {
  return Array.isArray(content)
    ? content.flatMap((part) =>
        part.type === "attachment" ? [part.value] : []
      )
    : []
}

/** What has named a ref so far in one read of its file. */
interface TitleSource {
  /** Claude Code wrote a title; a prompt never replaces it. */
  written: boolean
  /** `/rename` named it; neither a prompt nor Claude Code's title replaces that. */
  renamed: boolean
}

/** Whether a `/rename` name was written from 64 KB before `byte` on. */
async function renamedBefore(path: string, byte: number): Promise<boolean> {
  let found = false
  await readLines(path, Math.max(0, byte - 65_536), (raw) => {
    if (!raw.includes('"custom-title"')) return
    found = Boolean(parseClaudeLine(raw)?.customTitle?.trim())
    return !found
  })
  return found
}

/**
 * The timestamp of a conversation message, or the one already held if this
 * line is not one. Only `user` and `assistant` lines on the main chain count:
 * bookkeeping records (`last-prompt`, `cost-state`, `ai-title`, snapshots)
 * carry no timestamp and say nothing about when the thread was used.
 */
function newerMessageTimestamp(
  held: string | undefined,
  line: ClaudeLine | null
): string | undefined {
  if (
    !line ||
    line.isSidechain ||
    (line.type !== "user" && line.type !== "assistant") ||
    line.timestamp === undefined
  )
    return held
  return held === undefined || line.timestamp > held ? line.timestamp : held
}

/**
 * The model a main-chain assistant message ran on. Claude Code writes
 * `<synthetic>` on messages it composed itself (an API error notice, "no
 * response requested"); that is not a model the session can continue with
 * and must never become the row's reading.
 */
function sessionModel(line: ClaudeLine): string | undefined {
  if (line.type !== "assistant" || line.isSidechain) return undefined
  const model = line.message?.model
  return model && !model.startsWith("<") ? model : undefined
}

function fillClaudeRef(ref: ThreadRef, line: ClaudeLine, named: TitleSource): void {
  if (line.isSidechain) return
  if (!ref.nativeId && line.sessionId !== undefined)
    ref.nativeId = line.sessionId
  if (
    !ref.parentNativeId &&
    line.forkedFrom &&
    line.forkedFrom !== ref.nativeId
  )
    ref.parentNativeId = line.forkedFrom
  if (!ref.cwd && line.cwd !== undefined) ref.cwd = line.cwd
  followCurrentCwd(ref, line.cwd)
  if (!ref.startedAt && line.timestamp !== undefined)
    ref.startedAt = line.timestamp
  if (!ref.model) {
    const model = sessionModel(line)
    if (model) ref.model = model
  }
  // A `/rename` name is the user's; the latest one wins over everything.
  if (line.customTitle?.trim()) {
    ref.title = titleFrom(line.customTitle)
    named.renamed = true
    named.written = true
    return
  }
  // Claude Code names the session itself (`ai-title`, once `summary`) and
  // rewrites that name as the conversation moves on, so the latest one wins.
  // The first prompt only stands in until a written title exists.
  if (
    line.title?.trim() &&
    (line.type === "ai-title" || line.type === "summary")
  ) {
    if (named.renamed) return
    ref.title = titleFrom(line.title)
    named.written = true
    return
  }
  if (
    !ref.title &&
    !named.written &&
    line.type === "user" &&
    !line.isSidechain &&
    !line.isMeta
  ) {
    const text = claudeCommandPrompt(userContent(line.message?.content).text)
    if (text.trim() && !NOT_A_PROMPT.test(text.trimStart()))
      ref.title = titleFrom(text)
  }
}

/**
 * Claude Code states its version on every transcript line it writes for a
 * turn, right after the session's id (`"sessionId":"…","version":"2.1.283"`);
 * bookkeeping lines (titles, the queue, the last prompt) state none. A
 * subagent's transcript does the same.
 */
const CLAUDE_WRITER: RecordWriterRule = {
  file: (key) => (key.endsWith(".jsonl") ? claudeVersions() : null),
}
const claudeVersions = fieldScan('","version":"', /"sessionId":"[^"]{1,80}","version":"([^"]{1,64})"/, { before: 96, after: 72 })
