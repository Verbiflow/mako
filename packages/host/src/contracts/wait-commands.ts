/*
 * What a wait and an agent's ask to run one share (`turn-waits.ts`, `agent-asks.ts`): a module of its own, since the
 * two contracts reach each other through the Fins' and a cycle between them leaves one unread.
 */

/** The most things one wait names. */
export const WAIT_ITEMS_MAX = 16
/** The most characters of a wait's description the person reads; a longer one is cut to it (`TurnWaits.arm`). */
export const WAIT_DESCRIPTION_MAX = 120
/** The longest command or script one item runs. */
export const WAIT_COMMAND_MAX = 4_000

/** The longest a command reads in a line before it's cut. */
const COMMAND_WORDS_MAX = 100

/** A command as one line names it: its lines joined, cut to fit. */
export function commandWords(command: string): string {
  const line = command.trim().replace(/\s*\n\s*/g, "; ")
  return line.length > COMMAND_WORDS_MAX ? `${line.slice(0, COMMAND_WORDS_MAX - 1).trimEnd()}…` : line
}
