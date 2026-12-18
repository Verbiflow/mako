import { z } from "zod"

/**
 * Comments on a diff's lines, the person's and agents' alike (`git/diff-comments.ts`). A comment is anchored as the
 * Changes and Review panes anchor one: the repository's root (`workspace`), the path inside it, a line on one side of
 * the diff, the code on that line and what the diff compared against. Each conversation's are kept in a file of their
 * own on the host running it; a folder's are what the person wrote on a diff with no conversation on screen, which
 * stay on this device and no agent reads.
 */

/** Whose comments: a conversation's, which its agent reads with `diff_comments`, or a folder's, the person's alone. */
export type DiffCommentOwner = { conversation: string } | { folder: string }

export const DiffCommentOwnerSchema = z.lazy(() => z.union([
  z.object({ conversation: z.string().min(1).max(200) }).strict(),
  z.object({ folder: z.string().min(1).max(4096) }).strict(),
]))

/** Who wrote a comment or a reply: the person, or an agent, by its harness. */
export type DiffCommentAuthor = { kind: "person" } | { kind: "agent"; harness: string }

const AuthorSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person") }),
  z.object({ kind: z.literal("agent"), harness: z.string().min(1).max(64) }),
]))

/** The longest comment or reply, in characters. */
export const DIFF_COMMENT_CHARS = 8_000
/** The most replies a comment keeps, and comments one conversation or folder keeps. */
export const DIFF_COMMENT_REPLIES = 50
export const DIFF_COMMENTS_KEPT = 500

const IdSchema = z.string().min(1).max(64)
const BodySchema = z.string().trim().min(1).max(DIFF_COMMENT_CHARS)

export const DiffCommentReplySchema = z.lazy(() => z.object({ id: IdSchema, body: BodySchema, by: AuthorSchema, at: z.number() }))
export type DiffCommentReply = z.infer<typeof DiffCommentReplySchema>

/** Where a comment is: the same anchor a line comment in the Changes pane has always had. */
export const DiffCommentAnchorSchema = z.object({
  /** The repository's root, absolute. */
  workspace: z.string().min(1).max(4096),
  /** Relative to `workspace`, as the diff names it. */
  path: z.string().min(1).max(4096),
  line: z.number().int().positive(),
  side: z.enum(["additions", "deletions"]),
  /** The line's code, so a comment reads without the file. */
  code: z.string().max(2_000).optional(),
  /** What the diff compared against (`HEAD`, a branch, a commit's parent). */
  base: z.string().max(256).optional(),
})
export type DiffCommentAnchor = z.infer<typeof DiffCommentAnchorSchema>

export const DiffCommentSchema = DiffCommentAnchorSchema.extend({
  id: IdSchema,
  body: BodySchema,
  /** Changes even when the person edits back to the original words. */
  editId: IdSchema.optional(),
  by: AuthorSchema,
  at: z.number(),
  resolved: z.object({ at: z.number(), by: AuthorSchema }).optional(),
  replies: z.array(DiffCommentReplySchema).max(DIFF_COMMENT_REPLIES).optional(),
})
export type DiffComment = z.infer<typeof DiffCommentSchema>

/**
 * A window's change to an owner's comments, each settled by the ids it names, so a repeat after a lost answer is the
 * same change: an add whose id is kept is the comment already there, a resolve of a resolved one changes nothing.
 * `adopt` takes comments a window kept before the host did, keeping each id once.
 */
export type DiffCommentWrite =
  | { op: "add"; id: string; anchor: DiffCommentAnchor; body: string }
  | { op: "edit"; id: string; body: string; editId?: string }
  | { op: "delivered"; notes: { id: string; editId?: string; body: string }[] }
  | { op: "remove"; ids: string[] }
  | { op: "resolve"; id: string; reply?: { id: string; body: string } }
  | { op: "reopen"; id: string }
  | { op: "reply"; id: string; reply: { id: string; body: string } }
  | { op: "adopt"; comments: (DiffCommentAnchor & { id: string; body: string; at?: number })[] }

/** Open first, then by file and line, as a reviewer reads them. */
export function diffCommentOrder(a: DiffComment, b: DiffComment): number {
  return Number(a.resolved !== undefined) - Number(b.resolved !== undefined) || a.path.localeCompare(b.path) || a.line - b.line || a.at - b.at
}

/** A receipt covers the open note the person sent. Never delete a reply added during delivery. */
export function afterDelivery(comments: readonly DiffComment[], notes: Extract<DiffCommentWrite, { op: "delivered" }>["notes"]): DiffComment[] {
  const sent = new Map(notes.map(note => [note.id, note]))
  return comments.filter(comment => {
    const note = sent.get(comment.id)
    return !note || comment.by.kind !== "person" || comment.resolved || comment.replies?.length ||
      comment.editId !== note.editId || comment.body !== note.body
  })
}
