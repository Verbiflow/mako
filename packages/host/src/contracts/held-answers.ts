/**
 * An answer (an approval's or a question's) this computer's host is sending another device or cloud Thread, by what it
 * answers: on its way, or held while that device can't be reached. Every window shows it as on its way, whichever gave
 * it, until it ends.
 */
export type HeldAnswer = { conversationId: string; requestId: string }

/**
 * How a held answer ended: taken where it was asked; refused there (the approval ended, or was answered differently);
 * taken back here before it went (`cancelled`); or let go here, its Thread no longer listed (`dropped`). A window that
 * stopped waiting for its own call learns from this whether to ask again.
 */
export type HeldAnswerEnd = (HeldAnswer & { outcome: "taken" }) | (HeldAnswer & { outcome: "refused" | "cancelled" | "dropped"; reason: string })
