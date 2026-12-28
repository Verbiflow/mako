import type { SessionSettings } from "@mako/sessions/settings"
import type { ForkInput } from "../contracts/conversation-control.js"
import type { LiveRequest, LiveSnapshot, LiveSummary } from "../contracts/live-conversations.js"
import type { LiveSessionState, PromptAttachment } from "../contracts/providers-acp.js"
import type { Actor } from "../contracts/thread-identity.js"

/**
 * Whether a conversation can go on in another folder under its own native
 * session: `now`; `wait`, for something in it that ends by itself or by the
 * person; or `never`, so moving it means a fork. `reason` reads after its title.
 */
export type Relocation = { kind: "now" } | { kind: "wait" | "never"; reason: string }

/** What worktrees, moves and app tools read and ask of the conversations live on this host. */
export interface WorkspaceConversations {
  session(id: string): LiveSessionState | undefined
  summaries(): LiveSummary[]
  /** Whether the conversation is read in, so asking it costs nothing. */
  loaded(id: string): boolean
  snapshot(id: string): LiveSnapshot | null
  relocation(id: string): Relocation
  /** Whether its last turn was cut short and hasn't gone on, read without opening its transcript. */
  turnCut(id: string): boolean
  relocationWithin(id: string, ms: number): Promise<Relocation>
  /** Moves it to `cwd` under its own session; undefined when it couldn't. `making`: `cwd` isn't there until it sleeps. */
  relocate(id: string, cwd: string, options?: { making?: boolean }): Promise<string | undefined>
  /** Resumes its native session in the folder it moved to; when it doesn't, why, with it back in `from`. */
  resumeMoved(id: string, from: string): Promise<string | undefined>
  fork(id: string, input: ForkInput, cwd?: string): LiveSnapshot
  /** Once its history is read; `fork` needs it. */
  historyReady(id: string): Promise<void>
  submit(
    id: string,
    requestId: string,
    text: string,
    attachments?: PromptAttachment[],
    tuning?: SessionSettings,
    targetBindingId?: string,
    displayText?: string,
    actor?: Actor
  ): LiveRequest
}
