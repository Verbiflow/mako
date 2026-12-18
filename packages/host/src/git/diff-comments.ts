import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile } from "node:fs/promises"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { z } from "zod"
import type { Git } from "@mako/git"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { hostWarn } from "../base/host-log.js"
import { GATEWAY_CLIENT, hostClient } from "../base/host-client.js"
import {
  DIFF_COMMENT_CHARS,
  DIFF_COMMENT_REPLIES,
  DIFF_COMMENTS_KEPT,
  DiffCommentAnchorSchema,
  afterDelivery,
  diffCommentOrder,
  DiffCommentOwnerSchema,
  DiffCommentSchema,
  type DiffComment,
  type DiffCommentAnchor,
  type DiffCommentAuthor,
  type DiffCommentOwner,
  type DiffCommentWrite,
} from "../contracts/diff-comments.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { MethodTable } from "../base/methods.js"
import type { RepositoryPlace } from "./pull-request-tools.js"

/** Owners whose comments stay in memory once read; the rest are read again from their file when next asked. */
const OWNERS_HELD = 64
const PERSON: DiffCommentAuthor = { kind: "person" }

/**
 * The comments on each conversation's and folder's diffs, one file each under `root` (`<data root>/diff-comments`):
 * read when a window or an agent asks, never on a turn's way, and written whole through a temporary file, one change
 * at a time per owner. A file whose records don't all read keeps the ones that do.
 */
export class DiffComments {
  readonly #root: string
  readonly #emit: (event: HostEvent) => void
  readonly #now: () => number
  readonly #held = new Map<string, DiffComment[]>()
  readonly #writing = new Map<string, Promise<unknown>>()

  constructor(options: { root: string; emit?: (event: HostEvent) => void; now?: () => number }) {
    this.#root = options.root
    this.#emit = options.emit ?? (() => {})
    this.#now = options.now ?? Date.now
  }

  /** The owner's comments, open first. */
  async list(owner: DiffCommentOwner): Promise<DiffComment[]> {
    return [...(await this.#read(owner))].sort(diffCommentOrder)
  }

  /** A window's change, as the person's. Answers every comment the owner keeps after it. */
  async write(owner: DiffCommentOwner, change: DiffCommentWrite): Promise<DiffComment[]> {
    if (change.op === "adopt") {
      const adopted = change.comments.flatMap((each) => {
        const parsed = DiffCommentSchema.safeParse({ ...each, by: PERSON, at: each.at ?? this.#now() })
        return parsed.success ? [parsed.data] : []
      })
      await this.#change(owner, (comments) => {
        const known = new Set(comments.map((comment) => comment.id))
        const added = adopted.filter((comment) => !known.has(comment.id))
        return added.length ? [...comments, ...added] : undefined
      })
      return this.list(owner)
    }
    if (change.op === "add") await this.add(owner, change.anchor, change.body, PERSON, change.id)
    else if (change.op === "edit") await this.#edit(owner, change.id, (comment) => ({ ...comment, body: body(change.body), editId: change.editId ?? randomUUID() }))
    else if (change.op === "delivered") {
      await this.#change(owner, (comments) => {
        const kept = afterDelivery(comments, change.notes)
        return kept.length === comments.length ? undefined : kept
      })
    } else if (change.op === "remove") {
      const ids = new Set(change.ids)
      await this.#change(owner, (comments) => (comments.some((comment) => ids.has(comment.id)) ? comments.filter((comment) => !ids.has(comment.id)) : undefined))
    } else if (change.op === "resolve") await this.resolve(owner, change.id, PERSON, change.reply)
    else if (change.op === "reopen") await this.#edit(owner, change.id, (comment) => {
      if (!comment.resolved) return undefined
      const open = { ...comment }
      delete open.resolved
      return open
    })
    else await this.#edit(owner, change.id, (comment) => withReply(comment, change.reply, PERSON, this.#now()))
    return this.list(owner)
  }

  /** A comment, once by its id: an id already kept is the comment there. */
  async add(owner: DiffCommentOwner, anchor: DiffCommentAnchor, text: string, by: DiffCommentAuthor, id: string = randomUUID()): Promise<DiffComment> {
    const comment = DiffCommentSchema.parse({ ...DiffCommentAnchorSchema.parse(anchor), id, body: body(text), by, at: this.#now() })
    let kept = comment
    await this.#change(owner, (comments) => {
      const known = comments.find((each) => each.id === id)
      if (known) {
        kept = known
        return undefined
      }
      if (comments.length >= DIFF_COMMENTS_KEPT) throw new Error(`This diff holds ${DIFF_COMMENTS_KEPT} comments, the most it keeps: resolve and remove some first.`)
      return [...comments, comment]
    })
    return kept
  }

  /** Marks a comment resolved, with a reply when one is given; a resolved one changes nothing. */
  async resolve(owner: DiffCommentOwner, id: string, by: DiffCommentAuthor, reply?: { id: string; body: string }): Promise<DiffComment> {
    const at = this.#now()
    return this.#edit(owner, id, (comment) => {
      const replied = reply ? withReply(comment, reply, by, at) ?? comment : comment
      if (comment.resolved) return replied === comment ? undefined : replied
      return { ...replied, resolved: { at, by } }
    })
  }

  /** Changes one comment; `edit` answers undefined for no change. Refused when no comment has the id. */
  async #edit(owner: DiffCommentOwner, id: string, edit: (comment: DiffComment) => DiffComment | undefined): Promise<DiffComment> {
    let result: DiffComment | undefined
    await this.#change(owner, (comments) => {
      const index = comments.findIndex((comment) => comment.id === id)
      const comment = comments[index]
      if (!comment) throw new DiffCommentMissing(id)
      const changed = edit(comment)
      result = changed ?? comment
      if (!changed) return undefined
      const next = [...comments]
      next[index] = DiffCommentSchema.parse(changed)
      return next
    })
    // SAFETY: `#change` ran the edit, which set `result` or threw.
    return result!
  }

  /** One change at a time per owner: read, changed, and written whole only when it changed something. */
  #change(owner: DiffCommentOwner, change: (comments: DiffComment[]) => DiffComment[] | undefined): Promise<void> {
    const key = ownerKey(owner)
    const last = this.#writing.get(key) ?? Promise.resolve()
    const next = last.catch(() => {}).then(async () => {
      const comments = await this.#read(owner)
      const changed = change(comments)
      if (!changed) return
      await mkdir(this.#root, { recursive: true })
      const path = join(this.#root, `${key}.json`)
      await writeFileAtomically(path, `${JSON.stringify({ version: 1, owner, comments: changed })}\n`)
      this.#hold(key, changed)
      this.#emit({ type: "diff-comments-changed", owner })
    })
    this.#writing.set(key, next)
    void next.finally(() => {
      if (this.#writing.get(key) === next) this.#writing.delete(key)
    }).catch(() => {})
    return next
  }

  async #read(owner: DiffCommentOwner): Promise<DiffComment[]> {
    const key = ownerKey(owner)
    const held = this.#held.get(key)
    if (held) return held
    let text: string
    try {
      text = await readFile(join(this.#root, `${key}.json`), "utf8")
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return this.#hold(key, [])
      throw error
    }
    let records: unknown[] = []
    try {
      records = KeptFileSchema.parse(JSON.parse(text)).comments
    } catch {
      hostWarn("git", "a diff comments file that isn't JSON was read as empty", { owner: key })
    }
    const comments = records.flatMap((record) => {
      const parsed = DiffCommentSchema.safeParse(record)
      return parsed.success ? [parsed.data] : []
    })
    if (comments.length < records.length) hostWarn("git", "diff comments that didn't read were left out", { owner: key, dropped: records.length - comments.length })
    return this.#hold(key, comments)
  }

  #hold(key: string, comments: DiffComment[]): DiffComment[] {
    this.#held.delete(key)
    this.#held.set(key, comments)
    if (this.#held.size > OWNERS_HELD) this.#held.delete(this.#held.keys().next().value!)
    return comments
  }
}

export class DiffCommentMissing extends Error {
  constructor(id: string) {
    super(`No comment ${id} on this diff: diff_comments list names them.`)
  }
}

function body(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) throw new Error("A comment needs words.")
  if (trimmed.length > DIFF_COMMENT_CHARS) throw new Error(`A comment is at most ${DIFF_COMMENT_CHARS} characters.`)
  return trimmed
}

function withReply(comment: DiffComment, reply: { id: string; body: string }, by: DiffCommentAuthor, at: number): DiffComment | undefined {
  const replies = comment.replies ?? []
  if (replies.some((each) => each.id === reply.id)) return undefined
  if (replies.length >= DIFF_COMMENT_REPLIES) throw new Error(`A comment keeps at most ${DIFF_COMMENT_REPLIES} replies.`)
  return { ...comment, replies: [...replies, { id: reply.id, body: body(reply.body), by, at }] }
}

/** A kept file, read record by record: each comment is held to its schema on its own. */
const KeptFileSchema = z.lazy(() => z.object({ comments: z.array(z.unknown()) }))

/** The owner's file name: a conversation's id as it is when it's a plain id, a folder's path hashed. */
export function ownerKey(owner: DiffCommentOwner): string {
  if ("conversation" in owner) return /^[\w-]{1,128}$/.test(owner.conversation) ? `c-${owner.conversation}` : `c-${hash(owner.conversation)}`
  return `f-${hash(resolve(owner.folder))}`
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32)

/**
 * `mako:diff-comments` and `mako:diff-comment-write`, for windows. A folder's comments are this device's alone: a
 * caller through the gateway reaches only a conversation's, on the host running it.
 */
export function declareDiffCommentMethods(methods: MethodTable, comments: DiffComments): void {
  const owned = (owner: DiffCommentOwner): DiffCommentOwner => {
    const parsed = DiffCommentOwnerSchema.parse(owner)
    if ("folder" in parsed) {
      if (hostClient().startsWith(GATEWAY_CLIENT)) throw new Error("A folder's diff comments are read on its own device.")
      if (!isAbsolute(parsed.folder)) throw new Error("A folder's diff comments name it by its absolute path.")
    }
    return parsed
  }
  methods.handle("mako:diff-comments", async (owner: DiffCommentOwner) => comments.list(owned(owner)))
  methods.handle("mako:diff-comment-write", async (owner: DiffCommentOwner, change: DiffCommentWrite) => comments.write(owned(owner), change))
}

/** What the `diff_comments` tool needs of the host. */
export interface DiffCommentToolDeps {
  comments: DiffComments
  git: Git
  /** The conversation's folder; undefined when Mako isn't running it. */
  cwd(conversationId: string): string | undefined
  /** The harness running the conversation, which an agent's comment is drawn with. */
  harness(conversationId: string): string | undefined
  /** The repositories the conversation reaches, and where each Thread worktree started. */
  place(conversationId: string): Promise<RepositoryPlace>
}

export interface DiffCommentTools {
  list(conversationId: string): Promise<string>
  add(conversationId: string, input: { path: string; line: number; side?: "additions" | "deletions"; body: string }): Promise<string>
  resolve(conversationId: string, input: { id: string; reply?: string }): Promise<string>
}

/** The `diff_comments` tool's work, for one conversation's comments. */
export function diffCommentTools(deps: DiffCommentToolDeps): DiffCommentTools {
  const author = (conversationId: string): DiffCommentAuthor => ({ kind: "agent", harness: deps.harness(conversationId) ?? "agent" })
  return {
    async list(conversationId) {
      const comments = await deps.comments.list({ conversation: conversationId })
      if (!comments.length) return "No comments on this Thread's diff."
      const cwd = deps.cwd(conversationId)
      const open = comments.filter((comment) => !comment.resolved).length
      return [`${open} open, ${comments.length - open} resolved.`, ...comments.map((comment) => commentLines(comment, cwd))].join("\n\n")
    },
    async add(conversationId, input) {
      const cwd = deps.cwd(conversationId)
      if (!cwd) throw new Error("Mako isn't running this conversation.")
      const place = await deps.place(conversationId)
      const path = resolve(cwd, input.path)
      const repository = place.repositories.find((each) => path === each.root || path.startsWith(each.root + sep))
      if (!repository) throw new Error(`${input.path} isn't in this Thread's ${place.repositories.length > 1 ? "repositories" : "repository"}.`)
      const file = relative(repository.root, path)
      const side = input.side ?? "additions"
      const changed = (await deps.git.output(repository.root, ["status", "--porcelain", "--untracked-files=all", "--", file])).trim() !== ""
        || (repository.startedFrom !== null && !(await deps.git.succeeds(repository.root, ["diff", "--quiet", repository.startedFrom, "--", file])))
      if (!changed) throw new Error(`${file} has no changes in this checkout, so the Changes pane wouldn't show a comment on it.`)
      const text = side === "additions"
        ? await readFile(path, "utf8").catch(() => undefined)
        : await deps.git.output(repository.root, ["show", `HEAD:${file}`]).catch(() => undefined)
      if (text === undefined) throw new Error(side === "additions" ? `${file} isn't in the checkout now: comment on its removed lines with side: deletions.` : `${file} isn't in HEAD: comment on its lines with side: additions.`)
      const lines = text.split("\n")
      const count = text.endsWith("\n") ? lines.length - 1 : lines.length
      if (input.line > count) throw new Error(`${file} has ${count} lines on that side; line ${input.line} isn't one.`)
      const code = lines[input.line - 1]!.replace(/\r$/, "").slice(0, 2_000)
      const comment = await deps.comments.add({ conversation: conversationId }, { workspace: repository.root, path: file, line: input.line, side, code }, input.body, author(conversationId))
      return `Added comment ${comment.id} on ${file}:${comment.line}. The person sees it in the Changes pane.`
    },
    async resolve(conversationId, input) {
      const comment = await deps.comments.resolve({ conversation: conversationId }, input.id, author(conversationId), input.reply ? { id: randomUUID(), body: input.reply } : undefined)
      return `Resolved ${comment.id} on ${comment.path}:${comment.line}.`
    },
  }
}

/** One comment as the agent reads it: where, whose, its state, its words and replies. */
function commentLines(comment: DiffComment, cwd: string | undefined): string {
  const absolute = join(comment.workspace, comment.path)
  const shown = cwd && (absolute === cwd || absolute.startsWith(cwd + sep)) ? relative(cwd, absolute) : absolute
  const head = `[${comment.id}] ${shown}:${comment.line}${comment.side === "deletions" ? " (removed line)" : ""} · ${who(comment.by)}${comment.resolved ? ` · resolved by ${who(comment.resolved.by)}` : ""}`
  const code = comment.code ? `\n  > ${comment.code.trim()}` : ""
  const replies = (comment.replies ?? []).map((reply) => `\n  ↳ ${who(reply.by)}: ${reply.body}`).join("")
  return `${head}${code}\n${comment.body}${replies}`
}

const who = (author: DiffCommentAuthor) => (author.kind === "person" ? "the person" : author.harness)

async function reply(work: () => Promise<string>) {
  try {
    return { content: [{ type: "text" as const, text: await work() }] }
  } catch (error) {
    return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] }
  }
}

/** `diff_comments` on a conversation's `mako` server: the person's line comments on this Thread's diff, and its own. */
export function registerDiffCommentTools(server: McpServer, tools: DiffCommentTools, conversationId: () => string): void {
  server.registerTool(
    "diff_comments",
    {
      description:
        "Line comments on this Thread's diff in Mako's Changes pane, the person's and agents'. Call list when the person mentions their comments or a review, and before calling work done after one. add one for the person instead of a GitHub comment.",
      inputSchema: z.object({
        action: z.enum(["list", "add", "resolve"]).describe("list; add: a comment on a changed line for the person (review findings, a question about a line); resolve: marks one addressed, with a reply saying how."),
        path: z.string().min(1).max(4096).optional().describe("add: the file, relative to your folder or absolute."),
        line: z.number().int().positive().optional().describe("add: the line number on that side of the diff."),
        side: z.enum(["additions", "deletions"]).optional().describe("add: deletions for a removed line's old number; additions (the default) otherwise."),
        body: z.string().min(1).max(DIFF_COMMENT_CHARS).optional().describe("add: the comment."),
        id: z.string().min(1).max(64).optional().describe("resolve: the comment's id, as list shows it."),
        reply: z.string().min(1).max(DIFF_COMMENT_CHARS).optional().describe("resolve: what you did about it."),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ action, path, line, side, body, id, reply: answer }) => reply(async () => {
      if (action === "list") return tools.list(conversationId())
      if (action === "add") {
        if (!path || !line || !body) throw new Error("add needs path, line and body.")
        return tools.add(conversationId(), { path, line, ...(side && { side }), body })
      }
      if (!id) throw new Error("resolve needs the comment's id.")
      return tools.resolve(conversationId(), { id, ...(answer && { reply: answer }) })
    })
  )
}
