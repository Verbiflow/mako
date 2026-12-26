/**
 * An answer (an approval's or a question's) this computer's host is sending another device or cloud Thread, by what it
 * answers: on its way, or held while that device can't be reached (`waiting`), which the person can take back. Every
 * window shows it as on its way, whichever gave it, until it ends.
 */
export type HeldAnswer = AnswerOf & { waiting?: true }

/** What an answer answers: a request of a conversation. The person takes a held one back by this. */
export type AnswerOf = { conversationId: string; requestId: string }

/**
 * How a held answer ended: taken where it was asked; refused there (the approval ended, or was answered differently);
 * taken back here before it went (`cancelled`); or let go here, its Thread no longer listed, moved or under another
 * account (`dropped`). `unconfirmed`: a try may have reached the device before it stopped here, so it may have been
 * taken. A window that stopped waiting for its own call learns from this whether to ask again.
 */
export type HeldAnswerEnd = (AnswerOf & { outcome: "taken" }) | (AnswerOf & { outcome: "refused" | "cancelled" | "dropped"; reason: string; unconfirmed?: true })
