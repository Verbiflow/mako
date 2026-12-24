/**
 * A write this computer's host is sending another device or cloud Thread, by what it is: an answer to the request
 * `requestId` (an approval's or a question's), on its way or held while that device can't be reached; or a message or
 * steer by its id, held after its answer was lost on its way. The person takes a held one back by this.
 */
export type WriteOf = { kind: "answer" | "message"; conversationId: string; requestId: string }

/**
 * A write on its way, as every window shows it, whichever gave it, until it ends. `waiting`: held for its device, with
 * no try on its way, so the person can take it back; a try out may still land.
 */
export type HeldWrite = WriteOf & { waiting?: true }

/**
 * How a held write ended: taken where it was sent; refused there (the approval ended or was answered differently, or
 * the message was refused before it was taken); taken back here before it went again (`cancelled`); let go here, its
 * Thread no longer listed, moved, or under another account (`dropped`); or still unknown, its owner unable to say it
 * never took the first (`unconfirmed`, a message alone), so its sender follows it by its receipt. `perhapsTaken`: one
 * taken back or let go after a try may have reached its device. A window that stopped waiting for its own call learns
 * from this what to do next.
 */
export type HeldWriteOutcome = { outcome: "taken" } | { outcome: "refused" | "unconfirmed"; reason: string } |
  { outcome: "cancelled" | "dropped"; reason: string; perhapsTaken?: true }

/** A held write and how it ended (`HeldWriteOutcome`). */
export type HeldWriteEnd = WriteOf & HeldWriteOutcome
