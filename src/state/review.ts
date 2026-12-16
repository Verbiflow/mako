import { toast } from "sonner"
import { z } from "zod"
import { afterDelivery, type DiffComment, type DiffCommentAnchor, type DiffCommentOwner, type DiffCommentWrite } from "@mako/host/contracts/diff-comments"
import { getMako, hasBridge } from "@/lib/bridge"
import type { Attachment } from "@/lib/attachments"
import type { CommentDetail } from "@/lib/context-detail"
import type { LineRange } from "@/lib/line-comments"
import { commentInput, commentSide, workspacePath } from "@/lib/line-comments"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { addContext } from "@/state/composer-context"
import { draftField, ownerKey, sameDraft, type ReviewDraft } from "@/state/review-drafts"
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

interface PickedLines {
  id: string
  range: LineRange
  revision: string
  field: ReturnType<typeof draftField>
}

interface ReviewState {
  /** Each owner's comments as the host last answered, by `ownerKey`. */
  held: Readonly<Record<string, readonly DiffComment[]>>
  /** Every held owner's comments, each with its owner. */
  comments: ReviewComment[]
  drafts: readonly ReviewDraft[]
  picks: ReadonlyMap<string, PickedLines>
}

/** Where a window kept its notes before the host did; read once, handed to the host, then removed. */
const KEY = "mako.review.v1"
const LEGACY_KEY = "pi.review.v1"

export const reviewStore = createStore<ReviewState>({ held: {}, comments: [], drafts: [], picks: new Map() })
export const useReview = createHook(reviewStore)

export { ownerKey }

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
// Until a read succeeds the optimistic copy on screen is no evidence that the host saved it.
const uncertain = new Map<ReviewDraft, { id: string; body: string }>()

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
      const notes = await getMako().diffComments(owner)
      hold(key, notes)
      for (const [draft, change] of uncertain) {
        if (ownerKey(draft.owner) !== key) continue
        uncertain.delete(draft)
        if (!notes.some((note) => note.id === change.id && note.body === change.body)) openDraft(draft)
      }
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

async function write(owner: DiffCommentOwner, change: DiffCommentWrite, recover?: ReviewDraft): Promise<void> {
  // A page with no host (a check of the components alone) keeps what it shows.
  if (!hasBridge()) return
  const key = ownerKey(owner)
  try {
    hold(key, await getMako().diffCommentWrite(owner, change))
  } catch (error) {
    // A read already in flight may predate the write. Check again without ever repeating the write.
    if (recover && (change.op === "add" || change.op === "edit")) {
      await reading.get(key)
      uncertain.set(recover, change)
      await loadComments(owner)
      if (uncertain.has(recover)) {
        toast.error("Couldn't confirm the note was saved", { duration: ACTION_TOAST_MS, action: { label: "Check again", onClick: () => void loadComments(owner) } })
      }
      return
    }
    await loadComments(owner)
    toast.error("The comment wasn't saved", { description: error instanceof Error ? error.message : String(error) })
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

function openDraft(draft: ReviewDraft): ReviewDraft {
  const { drafts } = reviewStore.get()
  const existing = drafts.find((other) => sameDraft(other, draft))
  if (existing) return existing
  reviewStore.set({ drafts: [...drafts, draft] })
  return draft
}

function cancel(draft: ReviewDraft) {
  reviewStore.set(({ drafts }) => ({ drafts: drafts.filter((other) => other !== draft) }))
}

export const review = {
  /** A review has one active range. Its input lives until the person adds, replaces or releases the range. */
  pick(view: string, selection: Omit<PickedLines, "field"> | null) {
    const picks = new Map(reviewStore.get().picks)
    if (selection) picks.set(view, { ...selection, field: draftField() })
    else picks.delete(view)
    reviewStore.set({ picks })
  },

  start({ owner, ...anchor }: DiffCommentAnchor & { owner: DiffCommentOwner }, view: string, revision: string) {
    return openDraft({ owner, anchor, view, revision, field: draftField() })
  },

  cancel,

  /** Only the editor holding this exact draft can submit it. No local field state enters the wire anchor. */
  save(draft: ReviewDraft) {
    const { drafts, comments } = reviewStore.get()
    if (!drafts.includes(draft)) return
    const { owner, anchor, edit } = draft
    const text = draft.field.get().text.trim()
    if (edit && !comments.some((c) => c.id === edit.id && ownerKey(c.owner) === ownerKey(owner) && c.body === edit.original && c.editId === edit.editId && noteToSend(c))) return
    cancel(draft)
    if (edit) {
      if (!text) return review.remove({ id: edit.id, owner })
      const editId = crypto.randomUUID()
      shown(owner, (notes) => notes.map((comment) => (comment.id === edit.id ? { ...comment, body: text, editId } : comment)))
      void write(owner, { op: "edit", id: edit.id, body: text, editId }, draft)
      return
    }
    if (!text) return
    const comment: DiffComment = { ...anchor, id: crypto.randomUUID(), body: text, by: { kind: "person" }, at: Date.now() }
    shown(owner, (notes) => [...notes, comment])
    void write(owner, { op: "add", id: comment.id, anchor, body: text }, draft)
  },

  edit(comment: ReviewComment, view: string, revision: string) {
    const { owner, id, workspace, path, line, side, code, base, body } = comment
    return openDraft({ owner, anchor: { workspace, path, line, side, code, base }, view, revision, edit: { id, original: body, editId: comment.editId }, field: draftField(body) })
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
  clear: removeAll,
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
export function reviewContext(comments: readonly ReviewComment[], cwd: string | undefined) {
  return inMessageOrder(comments).map(comment => {
    const { owner, id, editId } = comment
    return { ...commentInput(noteDetail(comment, cwd)), feedback: { kind: "diff" as const, owner, id, editId } }
  })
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

/** The chip is a snapshot. The original stays editable until its message is accepted. */
export function addReviewToMessage(comments: readonly ReviewComment[], cwd: string | undefined, conversation?: string): void {
  const open = comments.filter(comment => reviewStore.get().comments.some(current =>
    current.id === comment.id && ownerKey(current.owner) === ownerKey(comment.owner) &&
    current.editId === comment.editId && current.body === comment.body && noteToSend(current)))
  for (const chip of reviewContext(open, cwd)) {
    const { owner } = chip.feedback
    const to = "conversation" in owner ? owner.conversation : conversation
    if (conversation && conversation !== to) continue
    addContext(chip, to)
  }
}

/** Check inside the host's per-owner write too. A different desk can save an edit after our last read. */
export async function acceptReviewNotes(items: readonly Attachment[]): Promise<void> {
  const groups = new Map<string, Extract<DiffCommentWrite, { op: "delivered" }>["notes"]>()
  for (const { feedback, detail } of items) {
    if (feedback?.kind !== "diff" || detail?.kind !== "comment") continue
    const { owner, id, editId } = feedback
    const key = ownerKey(owner)
    const notes = groups.get(key) ?? []
    notes.push({ id, editId, body: detail.comment })
    groups.set(key, notes)
  }
  await Promise.all([...groups].map(async ([key, notes]) => {
    const owner = ownerOf(key)
    if (hasBridge()) {
      await write(owner, { op: "delivered", notes })
    } else shown(owner, held => afterDelivery(held, notes))
    // The person may still be typing when the original leaves the diff. Keep the field and its caret,
    // now saving a new note instead of trying to edit one the host retired.
    const { drafts, held } = reviewStore.get()
    if (!drafts.length) return
    const retired = notes.filter(note => !held[key]?.some(comment => comment.id === note.id))
    reviewStore.set({ drafts: drafts.map(draft => {
      const edit = draft.edit
      return edit && ownerKey(draft.owner) === key && retired.some(note =>
        note.id === edit.id && note.editId === edit.editId && note.body === edit.original)
        ? { ...draft, edit: undefined } : draft
    }) })
  }))
}
