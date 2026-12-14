import { memo, useMemo, type ReactNode } from "react"
import { DIFF_COMMENT_CHARS } from "@mako/host/contracts/diff-comments"
import { useDraftField } from "@/components/inspector/use-draft-field"
import { ownerKey, type ReviewDraft } from "@/state/review-drafts"
import { Action } from "@/components/ui/kit"
import {
  addReviewToMessage,
  noteToSend,
  review,
  useReview,
  type ReviewComment,
} from "@/state/review"
import { useCommentTarget } from "@/components/inspector/comment-target"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { harnessLabel } from "@/lib/harness-label"
import { cn } from "@/lib/utils"
import { CheckIcon, MessageSquarePlusIcon, PencilIcon, RotateCcwIcon, Trash2Icon } from "lucide-react"

/**
 * Comments on the diff.
 *
 * Rendered through the diff engine's own annotation slot rather than as an
 * overlay, so a comment sits between the lines and moves with them — an
 * absolutely-positioned bubble would need to track scroll, virtualization and
 * hunk expansion, and would be wrong the first time any of the three moved.
 */

/** The comment shown under a line, or the field for writing one, and picked lines ending on it. */
export function Annotation({
  line,
  side,
  comments,
  editing,
  selection,
}: {
  line: number
  side: "additions" | "deletions"
  comments: ReviewComment[]
  editing?: { view: string; revision: string; drafts: readonly ReviewDraft[] }
  /** Lines picked in the diff that end on this line, ready to add to the message. */
  selection?: ReactNode
}) {
  const drafts = editing?.drafts.filter(({ anchor }) => anchor.line === line && anchor.side === side)
  const edits = (draft: ReviewDraft, comment: ReviewComment) => draft.edit?.id === comment.id && ownerKey(draft.owner) === ownerKey(comment.owner)
  const mine = comments.filter(
    (comment) => comment.line === line && comment.side === side
  )

  return (
    <div className="bg-raised/60 px-3 py-1.5">
      {mine.map((comment) => drafts?.some((draft) => edits(draft, comment)) ? null : (
        <SavedComment key={`${ownerKey(comment.owner)}:${comment.id}`} comment={comment} onEdit={editing && (() => review.edit(comment, editing.view, editing.revision))} />
      ))}
      {drafts?.map((draft) => {
        // A note can be changed or removed in another window. Keep the person's unsaved words available to copy.
        const original = mine.find((comment) => edits(draft, comment))
        const stale = draft.edit !== undefined && (!original || original.body !== draft.edit.original || !noteToSend(original))
        return <Editor key={`${ownerKey(draft.owner)}:${draft.edit?.id ?? "new"}`} draft={draft} stale={stale} />
      })}
      {selection ? <div className="py-0.5">{selection}</div> : null}
    </div>
  )
}

const SavedComment = memo(function SavedComment({
  comment,
  onEdit,
}: {
  onEdit?: () => void
  comment: ReviewComment
}) {
  const target = useCommentTarget()
  const agent = comment.by.kind === "agent" ? comment.by.harness : undefined
  const resolved = comment.resolved !== undefined
  return (
    <div data-diff-comment={comment.id} data-resolved={resolved || undefined} className={cn("group py-0.5 font-sans", resolved && "opacity-55")}>
      <div className="flex items-start gap-2">
        {agent ? (
          <HarnessIcon harness={agent} className="mt-[2px] size-3 shrink-0 text-muted-foreground" />
        ) : (
          <span className={cn("mt-[3px] size-1.5 shrink-0 rounded-full", resolved ? "bg-faint" : "bg-caution")} />
        )}
        <div className="min-w-0 flex-1">
          {agent ? <p className="text-label text-faint">{harnessLabel(agent)}{resolved ? " · resolved" : ""}</p> : resolved ? <p className="text-label text-faint">Resolved{comment.resolved?.by.kind === "agent" ? ` by ${harnessLabel(comment.resolved.by.harness)}` : ""}</p> : null}
          <p className={cn("text-ui leading-relaxed whitespace-pre-wrap text-foreground/85", resolved && "line-clamp-2")}>
            {comment.body}
          </p>
          {comment.replies?.map((reply) => (
            <p key={reply.id} className="mt-0.5 text-ui leading-relaxed whitespace-pre-wrap text-muted-foreground">
              <span className="text-faint">{reply.by.kind === "agent" ? harnessLabel(reply.by.harness) : "You"} · </span>
              {reply.body}
            </p>
          ))}
        </div>
        {noteToSend(comment) ? (
          <>
            <Hover label="Add this note to the message" title="Add to message" onClick={() => addReviewToMessage([comment], target.cwd(), target.conversation)}>
              <MessageSquarePlusIcon className="size-3" />
            </Hover>
            {onEdit && <Hover label="Edit" onClick={onEdit}>
              <PencilIcon className="size-3" />
            </Hover>}
          </>
        ) : (
          <Hover label={resolved ? "Reopen" : "Resolve"} onClick={() => review.resolve(comment, !resolved)}>
            {resolved ? <RotateCcwIcon className="size-3" /> : <CheckIcon className="size-3" />}
          </Hover>
        )}
        <Hover label="Delete" danger onClick={() => review.remove(comment)}>
          <Trash2Icon className="size-3" />
        </Hover>
      </div>
    </div>
  )
})

/** An action on a comment, shown while its row is hovered or focused. */
function Hover({ label, title, danger, onClick, children }: { label: string; title?: string; danger?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title ?? label}
      onClick={onClick}
      className={cn(
        "pressable shrink-0 p-1 text-faint opacity-0 transition-opacity duration-100 group-hover:opacity-100 focus-visible:opacity-100",
        danger ? "hover:text-negative" : "hover:text-foreground"
      )}
    >
      {children}
    </button>
  )
}

function Editor({ draft, stale = false }: { draft: ReviewDraft; stale?: boolean }) {
  const field = useDraftField<HTMLTextAreaElement>(draft.field)
  const save = () => {
    if (!stale && field.ref.current?.isConnected) review.save(draft)
  }
  return (
    <div className="py-0.5">
      <textarea
        {...field}
        maxLength={DIFF_COMMENT_CHARS}
        rows={2}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          // ⌘↩ saves and ⎋ abandons, matching every other field in the app.
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            save()
          }
          if (event.key === "Escape") {
            event.preventDefault()
            review.cancel(draft)
          }
        }}
        placeholder="What is wrong with this line?"
        className="w-full resize-none bg-raised px-2 py-1.5 text-ui leading-relaxed placeholder:text-faint focus:outline-none focus-visible:ring-1 focus-visible:ring-border"
      />
      <div className="mt-1 flex items-center gap-2">
        <Action tone="tonal" disabled={stale} onClick={save}>
          Save
        </Action>
        <Action tone="ghost" onClick={() => review.cancel(draft)}>
          Cancel
        </Action>
        <span className="ml-auto text-label text-faint">{stale ? "Note changed. Copy your draft before cancelling." : "⌘↩ to save"}</span>
      </div>
    </div>
  )
}

/**
 * The control in the gutter of whichever line is hovered.
 *
 * A custom slot owns its own click: the renderer refuses `renderGutterUtility`
 * and `onGutterUtilityClick` together, so `getHoveredLine()` is how this knows
 * which line it is on.
 *
 * No wrapper. The renderer already puts this inside its own slot element
 * carrying `GutterUtilitySlotStyles` — absolutely positioned, pinned top and
 * bottom, with no width of its own. Adding a second div with the same styles
 * nested it inside a zero-width box, and the button measured 0×0: present in
 * the DOM, findable by label, and invisible. That is a worse failure than not
 * rendering at all, because everything about it looks correct.
 *
 * Its press stops at the button: the diff picks lines from a press in the
 * gutter, and a note's line would otherwise also become a picked range.
 */
export function GutterAdd({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Comment on this line"
      ref={stopPress}
      onClick={onClick}
      className={cn(
        "pressable absolute top-1/2 left-1/2 flex size-4 -translate-x-1/2 -translate-y-1/2",
        "items-center justify-center bg-raised text-faint",
        "transition-colors duration-100 hover:text-foreground"
      )}
    >
      <MessageSquarePlusIcon className="size-2.5" />
    </button>
  )
}

/**
 * The diff listens on its own element, inside its shadow root, which a
 * React handler only reaches after the event has passed it.
 */
function stopPress(button: HTMLButtonElement | null) {
  if (!button) return
  const stop = (event: PointerEvent) => event.stopPropagation()
  button.addEventListener("pointerdown", stop)
  return () => button.removeEventListener("pointerdown", stop)
}

/**
 * The bar that turns a page of notes into the message's chips.
 *
 * It adds to the composer rather than sending, so the last word is still
 * yours, and it adds beside what is already written: a review usually wants a
 * sentence of framing on top, and replacing the draft would throw away the
 * one already there.
 */
export function ReviewBar({ workspace }: { workspace: string }) {
  const target = useCommentTarget()
  const allComments = useReview((state) => state.comments)
  const comments = useMemo(
    () => allComments.filter((comment) => comment.workspace === workspace && noteToSend(comment)),
    [allComments, workspace]
  )
  const count = comments.length
  const files = useMemo(
    () => new Set(comments.map((comment) => comment.path)).size,
    [comments]
  )

  if (count === 0) return null

  return (
    <div className="flex shrink-0 items-center gap-2 bg-surface px-2.5 py-1.5">
      <span className="size-1.5 shrink-0 rounded-full bg-caution" />
      <span className="min-w-0 flex-1 truncate text-ui text-muted-foreground">
        {count} {count === 1 ? "note" : "notes"} on {files}{" "}
        {files === 1 ? "file" : "files"}
      </span>
      <button
        type="button"
        onClick={() => review.clear(workspace)}
        className="pressable px-1 text-label text-faint hover:text-foreground"
      >
        Discard
      </button>
      <Action
        tone="solid"
        onClick={() => addReviewToMessage(comments, target.cwd(), target.conversation)}
      >
        Add {count} {count === 1 ? "note" : "notes"} to message
      </Action>
    </div>
  )
}
