import { open, readdir, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import type { HookCallback, SDKMessage } from "@anthropic-ai/claude-agent-sdk"

const ChainEntry = z.lazy(() => z.object({
  uuid: z.string().uuid(),
  parentUuid: z.string().uuid().nullable(),
  sessionId: z.string(),
  isSidechain: z.boolean().optional(),
}))
const ChainLink = z.lazy(() => z.object({ parentUuid: z.json() }))
const PersistedHead = z.lazy(() => z.object({
  type: z.literal("last-prompt"),
  sessionId: z.string(),
  leafUuid: z.string().uuid(),
}))
const tailBytes = 16 * 1024 * 1024
const recordBytes = 1024 * 1024

/** What a start already knows of where its session's transcript is: the path its binding saved, and its working folder. */
export interface ClaudeTranscriptHint {
  path?: string
  cwd?: string
}

/** How many project folders are tried at once when the transcript is in none of the known places. */
const SCAN_AT_ONCE = 64

/**
 * The folder under `projects` Claude Code keeps a working folder's sessions in: its path with every character that
 * isn't a letter or a digit made a dash. A guess only (Claude shortens a very long one its own way): a file not found
 * there is looked for in every folder.
 */
export function claudeProjectFolder(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-")
}

/** The SDK supplies the account-scoped transcript path through its lifecycle hook. */
export class ClaudeTranscript {
  path: string | undefined
  private lastMessageId: string | undefined

  /** The account's Claude home the process runs under. */
  private readonly configDir: string | undefined

  /** Told the path when a hook first reports it or a new one, so the binding records it mid-turn. */
  private readonly located: ((path: string) => void) | undefined

  /** Where the session's file is already said to be, tried before any folder is listed (`locate`). */
  private readonly known: ClaudeTranscriptHint

  constructor(configDir?: string, located?: (path: string) => void, known: ClaudeTranscriptHint = {}) {
    this.configDir = configDir
    this.located = located
    this.known = known
  }

  readonly hook: HookCallback = async (input) => {
    if (input.agent_id || input.transcript_path === this.path) return {}
    this.path = input.transcript_path
    this.located?.(input.transcript_path)
    return {}
  }

  /**
   * The transcript path, found by the session's file name when no hook has
   * reported it: a fresh session's hooks report it only when its first turn
   * ends, and a process that dies in that turn must still leave the record
   * it resumes from. Session IDs are unique across project folders.
   *
   * One stat where the path is already known: the one the binding saved, when it is this session's file in this
   * account's home, then the folder Claude names after the working folder. Only then is every project folder
   * tried, all at once: one at a time, 152 folders took 13 s on average on a busy Mac, on every wake.
   */
  async locate(sessionId: string | undefined): Promise<string | undefined> {
    if (this.path || !sessionId || !this.configDir) return this.path
    const root = join(this.configDir, "projects")
    const file = `${sessionId}.jsonl`
    const isFile = (candidate: string) => stat(candidate).then((entry) => entry.isFile(), () => false)
    const saved = this.known.path
    // Another account's home, or another session's file (a fork's source), is not what this process writes.
    if (saved && basename(saved) === file && dirname(dirname(saved)) === root && await isFile(saved)) return (this.path ??= saved)
    const derived = this.known.cwd && join(root, claudeProjectFolder(this.known.cwd), file)
    if (derived && derived !== saved && await isFile(derived)) return (this.path ??= derived)
    const candidates = (await readdir(root).catch(() => [])).map((project) => join(root, project, file))
    for (let offset = 0; offset < candidates.length; offset += SCAN_AT_ONCE) {
      const batch = candidates.slice(offset, offset + SCAN_AT_ONCE)
      const found = await Promise.all(batch.map(isFile))
      const index = found.indexOf(true)
      // A hook may have reported the path while the folders were read: that one stands.
      if (index >= 0) return (this.path ??= batch[index])
    }
    return this.path
  }

  reset(): void {
    this.lastMessageId = undefined
  }

  /** `/clear` continues under a new session ID and file; a path for the old one no longer applies. */
  follow(sessionId: string): void {
    if (this.path && basename(this.path) !== `${sessionId}.jsonl`) this.path = undefined
    this.lastMessageId = undefined
  }

  observe(message: SDKMessage): void {
    if (
      (message.type === "assistant" || message.type === "user") &&
      !message.parent_tool_use_id &&
      message.uuid
    )
      this.lastMessageId = message.uuid
  }

  /**
   * The `<task-notification>` a turn Claude started itself runs on: the
   * newest prompt in the transcript, when it is one written since `since`
   * (epoch milliseconds). The SDK's own notification leaves out an agent's
   * report and a monitor's output, and sends nothing at all for a monitor's
   * event; the line Claude writes as the turn's prompt has both.
   */
  async taskNotification(sessionId: string | undefined, since: number): Promise<{ id: string; at: number; text: string } | undefined> {
    const path = await this.locate(sessionId)
    if (!path || !sessionId) return undefined
    const prompt = await readNewestPrompt(path, sessionId)
    if (!prompt || prompt.at < since) return undefined
    return prompt.text.trimStart().startsWith("<task-notification>") ? prompt : undefined
  }

  async forkPoint(sessionId: string | undefined): Promise<string | undefined> {
    if (
      !this.path ||
      !this.lastMessageId ||
      !sessionId ||
      basename(this.path) !== `${sessionId}.jsonl`
    )
      return undefined
    // A streamed result can precede the native writer's flush. Keep this turn
    // closed to new input while waiting briefly for its observed answer to land.
    const deadline = Date.now() + 1000
    do {
      const point = await readClaudeForkPoint(
        this.path,
        sessionId,
        this.lastMessageId
      )
      if (point) return point
      await delay(25)
    } while (Date.now() < deadline)
    return undefined
  }
}

const PromptRecord = z.lazy(() => z.object({
  type: z.literal("user"),
  uuid: z.string(),
  sessionId: z.string(),
  timestamp: z.string(),
  isSidechain: z.boolean().optional(),
  message: z.object({ content: z.union([z.string(), z.array(z.object({ type: z.string(), text: z.string().optional() }).loose())]) }),
}))
/** Enough of the transcript's end to hold the turn's prompt: a long agent report is tens of kilobytes. */
const promptTailBytes = 2 * 1024 * 1024

/**
 * The session's newest main-chain user record, read from the end of its
 * transcript: its id, when it was written, and its text. A tool result is
 * a user record too, so the newest one may be no prompt at all.
 */
async function readNewestPrompt(path: string, sessionId: string): Promise<{ id: string; at: number; text: string } | undefined> {
  const file = await open(path, "r").catch(() => undefined)
  if (!file) return undefined
  try {
    const { size } = await file.stat()
    const offset = Math.max(0, size - promptTailBytes)
    const buffer = Buffer.alloc(size - offset)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
    let end = buffer.lastIndexOf(10, bytesRead - 1)
    while (end > 0) {
      const start = buffer.lastIndexOf(10, end - 1) + 1
      if (start === 0 && offset > 0) return undefined
      const line = buffer.toString("utf8", start, end)
      end = start - 1
      if (!line.includes('"type":"user"')) continue
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        continue
      }
      const record = PromptRecord.safeParse(value)
      if (!record.success || record.data.isSidechain || record.data.sessionId !== sessionId) continue
      const content = record.data.message.content
      const text = Array.isArray(content) ? content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n") : content
      return { id: record.data.uuid, at: Date.parse(record.data.timestamp) || 0, text }
    }
    return undefined
  } finally {
    await file.close()
  }
}

/** Keep the final chain entry, including output attachments after the assistant.
 * Missing, oversized, torn or changing evidence disables native forking for this turn.
 * Claude's own leaf (`last-prompt`) must be that entry or one before it on the
 * chain: Claude Code 2.1.293 writes the leaf for a turn's closing
 * `stop_hook_summary` only once the next prompt comes, but a leaf on another
 * branch means the chain moved.
 */
export async function readClaudeForkPoint(
  path: string,
  sessionId: string,
  observedId: string
): Promise<string | undefined> {
  const file = await open(path, "r").catch(() => undefined)
  if (!file) return undefined
  try {
    const before = await file.stat()
    if (!before.isFile()) return undefined
    const offset = Math.max(0, before.size - tailBytes)
    const buffer = Buffer.alloc(Math.min(before.size, tailBytes))
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
    if (!bytesRead || buffer[bytesRead - 1] !== 10) return undefined
    let start = offset ? buffer.indexOf(10) + 1 : 0
    if (offset && !start) return undefined
    let head: string | undefined
    let persistedHead: string | undefined
    const parents = new Map<string, string | null>()
    while (start < bytesRead) {
      const end = buffer.indexOf(10, start)
      if (end < 0 || end >= bytesRead) return undefined
      const length = end - start
      if (length > recordBytes) {
        if (head) return undefined
      } else if (length) {
        let value: unknown
        try {
          value = JSON.parse(buffer.toString("utf8", start, end))
        } catch {
          if (head) return undefined
        }
        const entry = ChainEntry.safeParse(value)
        const persisted = PersistedHead.safeParse(value)
        if (persisted.success && persisted.data.sessionId === sessionId)
          persistedHead = persisted.data.leafUuid
        if (head && !entry.success && ChainLink.safeParse(value).success)
          return undefined
        if (entry.success && !entry.data.isSidechain) {
          if (entry.data.sessionId !== sessionId) return undefined
          parents.set(entry.data.uuid, entry.data.parentUuid)
          if (entry.data.uuid === observedId) head = observedId
          else if (head) {
            if (entry.data.parentUuid !== head) return undefined
            head = entry.data.uuid
          }
        }
      }
      start = end + 1
    }
    const after = await file.stat()
    let leaf = head
    for (let steps = 0; leaf !== undefined && leaf !== persistedHead; steps++)
      leaf = steps < parents.size ? parents.get(leaf) ?? undefined : undefined
    return head !== undefined && leaf !== undefined &&
      before.size === after.size &&
      before.mtimeMs === after.mtimeMs
      ? head
      : undefined
  } catch {
    return undefined
  } finally {
    await file.close()
  }
}
