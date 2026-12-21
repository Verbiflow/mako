import { z } from "zod"

/**
 * Identities of the Thread model (primitive P1). A Thread groups Sessions; a
 * Session is one logical conversation, which may own several journals and
 * native sessions over its life. Each ID is a random UUID minted by the
 * per-user Thread store, never derived from a directory, path, title, native
 * ID or conversation ID, so it survives reopen, restart, rename and handoff.
 * A Thread a split made takes one derived from the two IDs it came from
 * (`splitThreadId`), so every store that splits the same Thread names it alike.
 * The brands keep a journal's conversation ID from being passed as either.
 */
export const ThreadIdSchema = z.string().uuid().brand<"ThreadId">()
export type ThreadId = z.infer<typeof ThreadIdSchema>
export const SessionIdSchema = z.string().uuid().brand<"SessionId">()
export type SessionId = z.infer<typeof SessionIdSchema>
/** The environment variable naming the Session whose agent started a process (`applyThreadEnvironment`): discovery's key, and a command's caller. */
export const SESSION_VARIABLE = "MAKO_SESSION_ID"
export const PrincipalIdSchema = z.string().uuid().brand<"PrincipalId">()
export type PrincipalId = z.infer<typeof PrincipalIdSchema>

const SERVICE_ACTORS = [
  "migration",
  "catalog",
  "auto-continue",
  /** Mako's goal loop continuing a goal, and pausing a harness's own when the user stops a turn. */
  "goal",
  /** The removed Slack relay; older journals still name it. */
  "relay",
  /** The transport that carries a Thread's handoff between environments. */
  "handoff",
  /** Mako carrying a Session onto its Thread's own branch, which the agent asked for. */
  "workspace",
  /** Mako waking a Fin on the pull request its report said it waits on (`contracts/pull-waits.ts`). */
  "pull-watch",
  /** Mako waking a Thread whose agent's turn waited (`contracts/turn-waits.ts`). */
  "turn-wait",
  /** Mako telling a deliberate Apex who joined or left its Shiver (`contracts/apexes.ts`). */
  "apex",
] as const

/**
 * Mako's own notes of what happened, which go with the turn they wait for (`foldQueued`): a pull request's outcome, a
 * wait that fired. They tell a Thread news; they don't give it new work, so they don't end the Done that the same news
 * set (`doneEndsAtWork`).
 */
export function isMakoNote(actor: Actor | undefined): boolean {
  return actor?.kind === "service" && (actor.name === "pull-watch" || actor.name === "turn-wait")
}

/**
 * Who initiated an operation (primitive P8). The executing harness is already
 * named by the binding; this is the initiator: a person, a harness Session
 * acting through Mako's tools, or Mako itself. The host assigns it; it is
 * never read from a caller's input.
 */
export const ActorSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person"), principal: PrincipalIdSchema }),
  z.object({ kind: z.literal("agent"), session: SessionIdSchema }),
  z.object({ kind: z.literal("service"), name: z.enum(SERVICE_ACTORS) }),
]))
export type Actor = z.infer<typeof ActorSchema>

/** Where a journal or native session belongs. */
export interface ThreadPlacement {
  thread: ThreadId
  session: SessionId
}
