import { toast } from "sonner"
import { z } from "zod"
import type { DiffComment, DiffCommentAnchor, DiffCommentOwner, DiffCommentWrite } from "@mako/host/contracts/diff-comments"
import { getMako, hasBridge } from "@/lib/bridge"
import type { CommentDetail, ContextInput } from "@/lib/context-detail"
import { commentInput, commentSide, workspacePath } from "@/lib/line-comments"
import { addContext } from "@/state/composer-context"
import { createHook, createStore } from "@/state/store"

/**
 * Notes on the diff, addressed to the agent.
 *
 * This is the shape code review takes when the author is a model: you read
 * what it wrote, and where something is wrong you say so *on the line*, the
 * way you would on a pull request. Then all of it goes back in one message
 * rather than as five rounds of "no, the other one".
 *
 * The alternative — describing the location in prose — is what people
 * currently do, and it is where the friction is. "In the retry helper, the
 * second branch" is a sentence you have to compose and the agent has to
 * resolve. `src/net.ts:42` is neither.
 *
 * Each note becomes a chip in the draft (`reviewContext`), beside whatever
 * the person has already written, never instead of it. It goes the other
 * way too: an agent leaves comments on the same lines (`diff_comments`),
 * and reads and resolves the person's.
 */

/**
 * A comment on the diff, as the window holds it: what the host keeps (`DiffComments`), and whose list it's in. A
 * conversation's comments are kept on the host running it, where its agent reads and answers them with
 * `diff_comments`; a folder's are the person's notes on a diff with no conversation on screen.
 */
export interface ReviewComment extends DiffComment {
  owner: DiffCommentOwner
}

export interface Draft extends DiffCommentAnchor {
  /** Whose list a new comment goes into. */
  owner: DiffCommentOwner
  /** Set when editing an existing comment rather than writing a new one. */
  id?: string
}

interface ReviewState {
  /** Each owner's comments as the host last answered, by `ownerKey`. */
  held: Readonly<Record<string, readonly DiffComment[]>>
  /** Every held owner's comments, each with its owner. */
  comments: ReviewComment[]
  draft?: Draft
}

/** Where a window kept its notes before the host did; read once, handed to the host, then removed. */
const KEY = "mako.review.v1"
const LEGACY_KEY = "pi.review.v1"

export const reviewStore = createStore<ReviewState>({ held: {}, comments: [] })
export const useReview = createHook(reviewStore)

export function ownerKey(owner: DiffCommentOwner): string {
  return "conversation" in owner ? `conversation:${owner.conversation}` : `folder:${owner.folder}`
}

function ownerOf(key: string): DiffCommentOwner {
  return key.startsWith("conversation:") ? { conversation: key.slice("conversation:".length) } : { folder: key.slice("folder:".length) }
}

function hold(key: string, comments: readonly DiffComment[]): void {
  // A read that brings back what's shown changes nothing, so the panes drawing it don't draw again.
  const shown = reviewStore.get().held[key]
  if (shown && (shown === comments || JSON.stringify(shown) === JSON.stringify(comments))) return
  reviewStore.set((state) => {
    const held = { ...state.held, [key]: comments }
    return { held, comments: Object.entries(held).flatMap(([each, list]) => list.map((comment) => ({ ...comment, owner: ownerOf(each) }))) }
  })
}

const reading = new Map<string, Promise<void>>()

let following = false

/** Reads an owner's comments from the host; a read under way is joined. From the first read on, follows the host's word that comments changed. */
export function loadComments(owner: DiffCommentOwner): Promise<void> {
  if (!hasBridge()) return Promise.resolve()
  if (!following) {
    following = true
    getMako().onEvent((event) => {
      if (event.type === "diff-comments-changed") diffCommentsChanged(event.owner)
    })
  }
  const key = ownerKey(owner)
  const known = reading.get(key)
  if (known) return known
  const read = (async () => {
    await adoptKept()
    try {
      hold(key, await getMako().diffComments(owner))
    } catch {
      // Unreachable (a cloud Thread's machine asleep): what was shown stays until the next read.
    } finally {
      reading.delete(key)
    }
  })()
  reading.set(key, read)
  return read
}

/** The host says an owner's comments changed: read again when this window shows them. */
function diffCommentsChanged(owner: DiffCommentOwner): void {
  if (ownerKey(owner) in reviewStore.get().held) void loadComments(owner)
}

async function write(owner: DiffCommentOwner, change: DiffCommentWrite): Promise<void> {
  // A page with no host (a check of the components alone) keeps what it shows.
  if (!hasBridge()) return
  const key = ownerKey(owner)
  try {
    hold(key, await getMako().diffCommentWrite(owner, change))
  } catch (error) {
    toast.error("The comment wasn't saved", { description: error instanceof Error ? error.message : String(error) })
    await loadComments(owner)
  }
}

/** Takes a change into the held list before the host answers, so a comment shows the moment it's saved. */
function shown(owner: DiffCommentOwner, change: (comments: readonly DiffComment[]) => readonly DiffComment[]): void {
  const key = ownerKey(owner)
  hold(key, change(reviewStore.get().held[key] ?? []))
}

let adopting: Promise<void> | undefined

/**
 * Notes this window's earlier builds kept in its own storage go to the host once, each folder's into its list under
 * the ids they had, so a second window or a second try adds none twice; the storage is cleared once all are taken.
 */
function adoptKept(): Promise<void> {
  adopting ??= (async () => {
    let raw: string | null
    try {
      raw = localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY)
    } catch {
      return
    }
    if (!raw) return
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = undefined
    }
    const kept = KeptListSchema.safeParse(parsed).data?.flatMap((entry) => {
      const comment = KeptSchema.safeParse(entry)
      return comment.success ? [comment.data] : []
    }) ?? []
    try {
      for (const folder of new Set(kept.map((comment) => comment.workspace)))
        await getMako().diffCommentWrite({ folder }, { op: "adopt", comments: kept.filter((comment) => comment.workspace === folder) })
      localStorage.removeItem(KEY)
      localStorage.removeItem(LEGACY_KEY)
    } catch {
      // Kept where it was; the next window to start hands it over.
    }
  })()
  return adopting
}

const KeptListSchema = z.array(z.unknown())
const KeptSchema = z.object({
  id: z.string().min(1).max(64),
  workspace: z.string().min(1),
  path: z.string().min(1),
  line: z.number().int().positive(),
  side: z.enum(["additions", "deletions"]),
  code: z.string().max(2_000).optional(),
  base: z.string().max(256).optional(),
  body: z.string().min(1),
})

let counter = 0
const nextId = () => `c${Date.now().toString(36)}${(counter += 1).toString(36)}`

export const review = {
  start(draft: Draft) {
    reviewStore.set({ draft })
  },

  cancel() {
    reviewStore.set({ draft: undefined })
  },

  /** Save the draft. An empty body deletes rather than storing a blank note. */
  save(body: string) {
    const draft = reviewStore.get().draft
    if (!draft) return
    const text = body.trim()
    reviewStore.set({ draft: undefined })
    const { owner, id, ...anchor } = draft
    if (id) {
      if (!text) return review.remove({ id, owner })
      shown(owner, (comments) => comments.map((comment) => (comment.id === id ? { ...comment, body: text } : comment)))
      void write(owner, { op: "edit", id, body: text })
      return
    }
    if (!text) return
    const comment: DiffComment = { ...anchor, id: nextId(), body: text, by: { kind: "person" }, at: Date.now() }
    shown(owner, (comments) => [...comments, comment])
    void write(owner, { op: "add", id: comment.id, anchor, body: text })
  },

  edit(comment: ReviewComment) {
    const { owner, id, workspace, path, line, side, code, base } = comment
    reviewStore.set({ draft: { owner, id, workspace, path, line, side, code, base } })
  },

  remove(comment: Pick<ReviewComment, "id" | "owner">) {
    shown(comment.owner, (comments) => comments.filter((each) => each.id !== comment.id))
    void write(comment.owner, { op: "remove", ids: [comment.id] })
  },

  /** Marks a comment addressed, or open again. */
  resolve(comment: ReviewComment, resolved: boolean) {
    void write(comment.owner, resolved ? { op: "resolve", id: comment.id } : { op: "reopen", id: comment.id })
  },

  /** Removes the person's open notes on the workspace's diff: what the review bar counts. */
  clear(workspace: string) {
    removeAll(reviewStore.get().comments.filter((comment) => noteToSend(comment) && comment.workspace === workspace))
  },
}

/** The person's notes still to send: what the review bar counts and adds to the message. */
export function noteToSend(comment: ReviewComment): boolean {
  return comment.by.kind === "person" && !comment.resolved
}

function removeAll(comments: readonly ReviewComment[]): void {
  const byOwner = new Map<string, string[]>()
  for (const comment of comments) byOwner.set(ownerKey(comment.owner), [...(byOwner.get(ownerKey(comment.owner)) ?? []), comment.id])
  for (const [key, ids] of byOwner) {
    const owner = ownerOf(key)
    const gone = new Set(ids)
    shown(owner, (held) => held.filter((comment) => !gone.has(comment.id)))
    void write(owner, { op: "remove", ids })
  }
}

/**
 * The notes as chips, one per note.
 *
 * Ordered by file and then by line, because that is how they will be acted
 * on. Each carries the line it is about and the code on that line: the path
 * and number alone are enough for the agent to find it, but quoting the line
 * is what makes the message readable to the person who wrote it too, when it
 * is sitting in their transcript a week later. Paths are made relative to
 * `cwd`, the workspace the agent runs in, when the repository lies inside it.
 */
export function reviewContext(comments: readonly ReviewComment[], cwd: string | undefined): ContextInput[] {
  return inMessageOrder(comments).map((comment) => commentInput(noteDetail(comment, cwd)))
}

/** By file, in the order the notes first name them, then by line, the old side first. */
function inMessageOrder(comments: readonly ReviewComment[]): ReviewComment[] {
  const files = [...new Set(comments.map((comment) => comment.path))]
  return files.flatMap((path) =>
    comments
      .filter((comment) => comment.path === path)
      .sort((a, b) => a.line - b.line || (a.side === b.side ? 0 : a.side === "deletions" ? -1 : 1))
  )
}

function noteDetail(comment: ReviewComment, cwd: string | undefined): CommentDetail {
  const detail: CommentDetail = {
    kind: "comment",
    path: workspacePath(`${comment.workspace}/${comment.path}`, cwd),
    startLine: comment.line,
    endLine: comment.line,
    side: commentSide(comment.side),
    source: "diff",
    code: comment.code ?? "",
    comment: comment.body,
  }
  if (comment.base) detail.base = comment.base
  return detail
}

/**
 * Put notes into the composer as chips and take them off the diff: once a
 * note is in the message, the message is where it lives. With
 * `conversation`, only that conversation's composer takes them; a note no
 * composer took stays on the diff.
 */
export function addReviewToMessage(comments: readonly ReviewComment[], cwd: string | undefined, conversation?: string): void {
  removeAll(inMessageOrder(comments).filter((comment) => addContext(commentInput(noteDetail(comment, cwd)), conversation)))
}
