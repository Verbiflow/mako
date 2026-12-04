import type { DiffComment, DiffCommentOwner, DiffCommentWrite } from "@mako/host/contracts/diff-comments"
import { GIT } from "./mock-fixtures"

/**
 * The mock desk's diff comments, kept in memory as the host keeps them per owner. `?mock&comments=review` opens a
 * conversation's with an agent's open comment, and the person's question an agent resolved with a reply.
 */
const held = new Map<string, DiffComment[]>()
const key = (owner: DiffCommentOwner) => ("conversation" in owner ? `c:${owner.conversation}` : `f:${owner.folder}`)

function seeded(owner: DiffCommentOwner): DiffComment[] {
  if (!("conversation" in owner) || new URLSearchParams(globalThis.location?.search).get("comments") !== "review") return []
  const workspace = GIT.root ?? ""
  const at = Date.now() - 20 * 60_000
  const anchor = { workspace, path: "src/components/rail/session-rail.tsx", side: "additions" as const }
  return [
    { ...anchor, id: "agent-open", line: 1, code: "const sessions = useSession((state) => state.sessions)", body: "This re-renders the rail on every session change. Select the ids alone and read each row from its own slice.", by: { kind: "agent", harness: "codex" }, at },
    { ...anchor, id: "person-resolved", path: "src/state/store.ts", line: 1, code: "const sessions = useSession((state) => state.sessions)", body: "Is the subscriber list ever pruned?", by: { kind: "person" }, at, resolved: { at: at + 5 * 60_000, by: { kind: "agent", harness: "claude" } }, replies: [{ id: "reply-1", body: "Yes: unsubscribe now deletes the listener, and the test covers it.", by: { kind: "agent", harness: "claude" }, at: at + 5 * 60_000 }] },
  ]
}

function list(owner: DiffCommentOwner): DiffComment[] {
  const found = held.get(key(owner))
  if (found) return found
  const fresh = seeded(owner)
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
    case "edit": return edit(change.id, (comment) => ({ ...comment, body: change.body }))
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
