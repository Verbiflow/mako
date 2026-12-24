import { z } from "zod"

/**
 * The calls that go to the host running a conversation, wherever it runs: another host on this Mac, another device or a
 * cloud Thread's machine. Workspace state, app lifecycle, provider discovery and new conversations stay on the
 * receiving host. One list for every client that routes them: a Mac's host and a browser alike.
 */
const liveTarget = z.lazy(() => z.object({ kind: z.literal("live"), id: z.string() }))
/** A call's first argument that may name its conversation: a move hold's target, a diff comments owner's. */
const namedConversation = z.lazy(() => z.object({ conversation: z.string().optional() }))

/** A transcript names its live conversation inside the source, alongside the answer time. */
const referenceSource = z.lazy(() => z.object({ liveId: z.string().optional() }))

export const conversationCalls: ReadonlySet<string> = new Set([
  "mako:live-read",
  "mako:conversation-app-demand", "mako:conversation-app",
  "mako:live-continue", "mako:live-snapshot", "mako:live-state", "mako:live-prompt", "mako:live-permission",
  "mako:live-mode", "mako:live-cancel", "mako:live-cancel-request", "mako:live-stop-agent", "mako:live-goal", "mako:live-side-question", "mako:live-review", "mako:live-close", "mako:live-prewarm", "mako:live-edit-queued",
  "mako:live-clear-queue", "mako:live-hold-until", "mako:live-continue-with-history", "mako:live-sign-in-readiness", "mako:live-sign-in-resume", "mako:live-folder-remake", "mako:live-folder-choose", "mako:live-earlier", "mako:live-bind", "mako:read-live-file", "mako:live-turn-media", "mako:live-prompt-versions",
  "mako:live-files-folders", "mako:live-files-find", "mako:live-files-grep",
  "mako:live-merge-fork",
  "mako:live-rewind-preview", "mako:live-rewind", "mako:live-turn-changes", "mako:live-turn-diff", "mako:live-turn-hunks", "mako:live-turn-writers", "mako:live-turn-undo-preview", "mako:live-turn-undo", "mako:live-action", "mako:live-steer-queued",
  // A message or steer whose answer was lost, sent again to the host process the first went to (`live-resend.ts`).
  "mako:live-resend",
  "mako:live-action-acknowledge", "mako:live-fork", "mako:live-transfer",
  // A Thread's next-prompt suggestion is made where it runs, by the window that shows it.
  "mako:live-suggest",
  // An Apex's host holds its Fins: the person's messages to them go there.
  "mako:agents-redirect", "mako:agents-direct", "mako:agents-respond", "mako:agents-land-cancel",
  // A task handed to an Apex is sent back from the host that holds it.
  "mako:apex-send-back",
  // What its agent asked the person is its host's to answer.
  "mako:agent-ask-answer",
  "mako:agents-next-place", "mako:agents-continue-next", "mako:agents-wait-until", "mako:agents-back-place", "mako:agents-go-back",
  "mako:agents-limit-places", "mako:agents-continue-at", "mako:agents-switch-account",
  // What its Thread and its Fins spent is what the host holding them has in memory.
  "mako:agents-thread-spend",
  // A conversation's wait is kept where it runs.
  "mako:live-wait-stop",
  // Who watches a conversation is what its own host's Fins' results go by (`ThreadViewers`).
  "mako:thread-watched",
  // What its turns made is copied to the account by the host whose disk holds it, once the conversation is shared.
  "mako:live-keep-made",
])

/** The conversation a call is aimed at, when it's one that goes to the host running it. */
export function conversationCallId(channel: string, args: unknown[]): string | undefined {
  if (channel === "mako:resolve-file-references") return referenceSource.safeParse(args[0]).data?.liveId
  if (conversationCalls.has(channel)) return z.string().parse(args[0])
  if (channel === "mako:thread-controls" || channel === "mako:thread-stop" || channel === "mako:transcript-document") {
    const target = liveTarget.safeParse(args[0])
    return target.success ? target.data.id : undefined
  }
  // The host running the Session on screen is the one whose move it would be.
  if (channel === "mako:workspace-move-hold") return namedConversation.safeParse(args[0]).data?.conversation
  // A conversation's diff comments are kept where it runs; a folder's stay with the window's own host.
  if (channel === "mako:diff-comments" || channel === "mako:diff-comment-write") return namedConversation.safeParse(args[0]).data?.conversation
  return undefined
}
