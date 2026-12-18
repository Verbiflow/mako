import type { DiffCommentAnchor, DiffCommentOwner } from "@mako/host/contracts/diff-comments"
import { createStore } from "@/state/store"

interface FieldState {
  text: string
  start: number
  end: number
  direction: "none" | "forward" | "backward"
  focus: "new" | "return" | "away"
}

let nextField = 0

/** A virtual row can disappear between keystrokes. Only its field subscribes to text changes. */
export function draftField(text = "") {
  return { ...createStore<FieldState>({ text, start: text.length, end: text.length, direction: "none", focus: "new" }), id: ++nextField }
}

export type DraftField = ReturnType<typeof draftField>

export interface ReviewDraft {
  owner: DiffCommentOwner
  anchor: DiffCommentAnchor
  /** The review on screen can be a Thread editing a folder note. Keep both identities. */
  view: string
  revision: string
  edit?: { id: string; original: string; editId?: string }
  field: DraftField
}

export function ownerKey(owner: DiffCommentOwner): string {
  return "conversation" in owner ? `conversation:${owner.conversation}` : `folder:${owner.folder}`
}

export function draftView(owner: DiffCommentOwner, workspace: string, head: string | null | undefined, scope = "uncommitted", only = false, thread?: string): string {
  return JSON.stringify([ownerKey(owner), workspace, head, scope, only, thread])
}

export function sameDraft(a: ReviewDraft, b: ReviewDraft): boolean {
  return a.view === b.view && a.revision === b.revision && ownerKey(a.owner) === ownerKey(b.owner) &&
    a.anchor.path === b.anchor.path && a.anchor.workspace === b.anchor.workspace && a.anchor.base === b.anchor.base &&
    a.anchor.line === b.anchor.line && a.anchor.side === b.anchor.side && a.edit?.id === b.edit?.id
}

export function matchingDrafts(drafts: readonly ReviewDraft[], view: string, path: string, revision: string): readonly ReviewDraft[] {
  return drafts.filter((draft) => draft.view === view && draft.anchor.path === path && draft.revision === revision)
}
