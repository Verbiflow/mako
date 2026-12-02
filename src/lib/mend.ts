/**
 * Something that went wrong where the person is looking, as they see it: a few plain words and the one action that
 * mends it (read again, open the thing, sign in). The cause itself goes to the log, never on screen: a raw error is a
 * dead end to read, and the window's warnings reach the host's log (`renderer-health.ts`).
 */
export interface Mend {
  line: string
  label: string
  run: () => void
}

/** Words for `line`, the cause written to the log, and the action that fixes it. */
export function mend(line: string, cause: unknown, label: string, run: () => void): Mend {
  console.warn(`${line} ${JSON.stringify({ error: causeText(cause) })}`)
  return { line, label, run }
}

export function causeText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** A host's own words for what it refused, without the window's wrapping of the call it answered. */
export function hostWords(cause: unknown): string {
  return causeText(cause).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")
}
