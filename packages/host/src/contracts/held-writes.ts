/**
 * A write this computer's host is sending another device or cloud Thread, by what it is: an answer to the request
 * `requestId` (an approval's or a question's), on its way or held while that device can't be reached; or a message or
 * steer by its id, held after its answer was lost on its way. Every window shows it as on its way, whichever gave it,
 * until it ends.
 */
export type HeldWrite = { kind: "answer" | "message"; conversationId: string; requestId: string }

/**
 * How a held write ended: taken where it was sent; refused there (the approval ended or was answered differently, or
 * the message was refused before it was taken); taken back here before it went again (`cancelled`); let go here, its
 * Thread no longer listed (`dropped`); or still unknown, its owner unable to say it never took the first
 * (`unconfirmed`, a message alone), so its sender follows it by its receipt. A window that stopped waiting for its own
 * call learns from this what to do next.
 */
export type HeldWriteEnd = (HeldWrite & { outcome: "taken" }) | (HeldWrite & { outcome: "refused" | "cancelled" | "dropped" | "unconfirmed"; reason: string })
