import { createContext, useContext, useEffect, useMemo } from "react"
import type { DiffCommentOwner } from "@mako/host/contracts/diff-comments"
import { activeLiveAcp, useAcp } from "@/state/acp-state"
import { useWorkspaceFocus } from "@/components/stage/workspace-focus-context"
import { draftView } from "@/state/review-drafts"
import { loadComments, useReview } from "@/state/review"
import { store, useSession } from "@/state/session"

/**
 * Where a comment written in a diff goes. The desk's own Changes puts it in
 * the composer on screen, its path relative to the window's folder. A
 * review of one Session's turn on another computer (the web app on a
 * laptop) names that Session: its composer alone takes the chip, and the
 * path is relative to that Session's folder.
 */
export interface CommentTarget {
  conversation: string
  cwd: string | undefined
}

export const CommentTargetContext = createContext<CommentTarget | null>(null)

/** Where a diff's comments go as its components read it: the conversation, if one, and the folder, read when asked. */
export interface CommentRoute {
  conversation: string | undefined
  cwd: () => string | undefined
}

/** The conversation a diff's comments are for, if one, and the folder their paths are relative to. */
export function useCommentTarget(): CommentRoute {
  const target = useContext(CommentTargetContext)
  return { conversation: target?.conversation, cwd: () => (target ? target.cwd : store.get().meta?.cwd) }
}

/**
 * Whose list a comment on `workspace`'s diff goes into, read from the host as this mounts and again as the
 * conversation's turn settles (its agent may have commented meanwhile, on a host whose events don't reach here): the
 * Session a review names; else the conversation on screen, when it works in that checkout; else the folder's own,
 * which stays on this device. The folder's notes show beside a conversation's on its own checkout.
 */
export function useReviewComments(workspace: string) {
  const target = useContext(CommentTargetContext)
  const live = useAcp((state) => {
    const session = activeLiveAcp(state)?.session
    return session ? { id: session.id, cwd: session.cwd, status: session.status } : undefined
  }, (a, b) => a?.id === b?.id && a?.cwd === b?.cwd && a?.status === b?.status)
  const elsewhere = useSession((state) => Boolean(state.elsewhere))
  const conversation = target?.conversation ?? (live && related(live.cwd, workspace) ? live.id : undefined)
  const folder = !target && !elsewhere && workspace ? workspace : undefined
  const settled = live?.status !== "running"
  useEffect(() => {
    if (conversation) void loadComments({ conversation })
  }, [conversation, settled])
  useEffect(() => {
    if (folder) void loadComments({ folder })
  }, [folder])
  const owner = useMemo<DiffCommentOwner>(() => conversation ? { conversation } : { folder: folder ?? workspace }, [conversation, folder, workspace])
  const held = useReview(state => state.comments)
  const comments = useMemo(() => held.filter(note => note.workspace === workspace &&
    ("folder" in note.owner ? note.owner.folder === folder : note.owner.conversation === conversation)),
    [held, workspace, folder, conversation])
  return { owner, comments }
}

/** One folder inside the other: a Session in a project folder of several repositories edits each of them. */
function related(cwd: string, workspace: string): boolean {
  const inside = (outer: string, inner: string) => inner === outer || inner.startsWith(outer.endsWith("/") ? outer : `${outer}/`)
  return Boolean(workspace) && (inside(workspace, cwd) || inside(cwd, workspace))
}

/** Two Threads viewing the same folder can share saved folder notes, but never an unfinished edit. */
export function useDraftView(owner: DiffCommentOwner, workspace: string, head: string | null | undefined, scope = "uncommitted", only = false): string {
  const focus = useWorkspaceFocus()
  return draftView(owner, workspace, head, scope, only, focus.identity)
}
