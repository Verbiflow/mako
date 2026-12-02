import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { hiddenValue, REDACT_MIN_CHARS, VARIABLE_NAME } from "@mako/protocol/variables"

/*
 * The values of the person's environment variables (`@mako/protocol/variables`) a host holds, in memory only, for two
 * uses: the processes it starts for a Thread get them in their environment (`ThreadEnvironment.variables`, applied by
 * `applyThreadEnvironment`), and everything it records or shows of a conversation has them hidden (`redactHeld`).
 *
 * On a cloud machine they're the files its agent placed (`/run/mako/secrets/borrow/vars`, one per name), which every
 * new shell exports; this host reads them only to hide them. On a Mac they're what the account gave this host for a
 * Thread of a project the person turned on here. Nothing here is ever written anywhere, answered or logged.
 */

export type HeldValue = { name: string; value: string }
type Held = HeldValue

/** The variables' folder on a cloud machine: the agent's (`shell.sh` reads the same). */
export const MACHINE_VARIABLES_DIR = join(process.env.MAKO_BORROW_DIR ?? "/run/mako/secrets/borrow", "vars")

/** Reads a machine's placed variables: each file a name, its content the value. */
export async function readPlacedVariables(dir = MACHINE_VARIABLES_DIR): Promise<Held[]> {
  const names: string[] = await readdir(dir).catch(() => [])
  const read = await Promise.all(names.filter((name) => VARIABLE_NAME.test(name)).map(async (name): Promise<Held> => ({ name, value: await readFile(join(dir, name), "utf8").catch(() => "") })))
  return read.filter((each) => each.value.length > 0)
}

/** Names only, for an agent's tool: the variables placed on this machine now. */
export async function placedVariableNames(dir = MACHINE_VARIABLES_DIR): Promise<string[]> {
  return (await readPlacedVariables(dir)).map((each) => each.name).sort()
}

/** What one host holds: each Thread's values on a Mac, and its machine's placed ones on a cloud machine. */
export class VariableValues {
  readonly #byThread = new Map<string, Record<string, string>>()
  #placed: Held[] = []

  /** Keeps the values a Thread's processes get, replacing what it held; none forgets them. */
  hold(thread: string, values: Record<string, string>): void {
    if (Object.keys(values).length) this.#byThread.set(thread, { ...values })
    else this.#byThread.delete(thread)
  }

  /** The values a Thread's processes get, as the account last gave them to this host. */
  of(thread: string | undefined): Record<string, string> {
    return thread ? { ...(this.#byThread.get(thread) ?? {}) } : {}
  }

  /** Every value this host holds now: what its Threads were given, and what its machine's agent placed. */
  held(): Held[] {
    const all = [...this.#placed]
    for (const values of this.#byThread.values()) for (const [name, value] of Object.entries(values)) all.push({ name, value })
    return all
  }

  /** Reads the machine's placed values again. */
  async readPlaced(dir = MACHINE_VARIABLES_DIR): Promise<void> {
    this.#placed = await readPlacedVariables(dir)
  }

  /**
   * Keeps the machine's placed values current while the host runs: read now and every `everyMs`, so a value changed in
   * Settings is hidden from the next update within that. Returns how to stop.
   */
  followPlaced(dir = MACHINE_VARIABLES_DIR, everyMs = 2_000): () => void {
    void this.readPlaced(dir)
    const timer = setInterval(() => void this.readPlaced(dir), everyMs)
    timer.unref()
    return () => clearInterval(timer)
  }
}

/**
 * `value` with every held value hidden behind its name (`[NAME hidden]`), in every string it holds, however deep: the
 * same object when nothing is held or hidden, so a conversation's updates cost nothing while no variable is set. Read as
 * the JSON a conversation keeps, which is what anything recorded or shown of it is: each value is found as it's written
 * inside a JSON string, escaped as JSON escapes it, and replaced by its hidden form written the same way.
 */
export function redactHeld<T>(value: T, held: readonly Held[]): T {
  const values = held.filter((each) => each.value.length >= REDACT_MIN_CHARS)
  if (!values.length) return value
  const text = JSON.stringify(value)
  if (text === undefined) return value
  const escaped = values.map(({ name, value: secret }) => ({ name: JSON.stringify(hiddenValue(name)).slice(1, -1), value: JSON.stringify(secret).slice(1, -1) }))
  if (!escaped.some((each) => text.includes(each.value))) return value
  let hidden = text
  for (const each of escaped.sort((left, right) => right.value.length - left.value.length)) hidden = hidden.split(each.value).join(each.name)
  // SAFETY: `hidden` is `value`'s own JSON with only the contents of strings changed, each string still JSON-escaped, so
  // it parses back to a value of the same shape as `value`.
  return JSON.parse(hidden) as T
}
