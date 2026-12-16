import { afterDelivery, type DiffComment, type DiffCommentOwner, type DiffCommentWrite } from "@mako/host/contracts/diff-comments"

/** The mock desk's diff comments, kept in memory as the host keeps them per owner. */
const held = new Map<string, DiffComment[]>()
const key = (owner: DiffCommentOwner) => ("conversation" in owner ? `c:${owner.conversation}` : `f:${owner.folder}`)

function list(owner: DiffCommentOwner): DiffComment[] {
  const found = held.get(key(owner))
  if (found) return found
  const fresh: DiffComment[] = []
  held.set(key(owner), fresh)
  return fresh
}

export const mockDiffComments = {
  diffComments: async (owner: DiffCommentOwner): Promise<DiffComment[]> => list(owner),
  diffCommentWrite: async (owner: DiffCommentOwner, change: DiffCommentWrite): Promise<DiffComment[]> => {
    const comments = list(owner)
    const at = Date.now()
    const next = changed(comments, change, at)
    held.set(key(owner), next)
    return next
  },
}

const PERSON = { kind: "person" as const }

/** A window's change, as the host makes it. */
function changed(comments: DiffComment[], change: DiffCommentWrite, at: number): DiffComment[] {
  const edit = (id: string, edit: (comment: DiffComment) => DiffComment) => comments.map((comment) => (comment.id === id ? edit(comment) : comment))
  switch (change.op) {
    case "add": return comments.some((comment) => comment.id === change.id) ? comments : [...comments, { ...change.anchor, id: change.id, body: change.body, by: PERSON, at }]
    case "edit": return edit(change.id, (comment) => ({ ...comment, body: change.body, editId: change.editId ?? crypto.randomUUID() }))
    case "delivered": return afterDelivery(comments, change.notes)
    case "remove": return comments.filter((comment) => !change.ids.includes(comment.id))
    case "resolve": return edit(change.id, (comment) => ({ ...comment, resolved: comment.resolved ?? { at, by: PERSON } }))
    case "reopen": return edit(change.id, (comment) => {
      const open = { ...comment }
      delete open.resolved
      return open
    })
    case "reply": return edit(change.id, (comment) => ({ ...comment, replies: [...(comment.replies ?? []), { ...change.reply, by: PERSON, at }] }))
    case "adopt": return [...comments, ...change.comments.filter((each) => !comments.some((comment) => comment.id === each.id)).map((each) => ({ ...each, by: PERSON, at: each.at ?? at }))]
  }
}
